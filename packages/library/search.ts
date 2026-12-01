// Hybrid search over an indexed book (docs/ARCHITECTURE.md, "Book brain"):
//   1. embed the query locally; 2. full-text (websearch_to_tsquery + ts_rank_cd) and vector similarity in
//   parallel; 3. reciprocal rank fusion, story-position filters, no overlapping chunks.
// Hard size limits are enforced here, not by prompts: search_book ≤ 5 snippets of ~400 tokens;
// find_passage ≤ 5 candidates with excerpts ≤ 120 words; research_scene ≤ 2,500 tokens.
import type pg from 'pg';
import { embedQuery, toVector } from './embed.ts';
import { estimateTokens } from './normalize.ts';

export type Db = Pick<pg.Pool, 'query'>;

export const LIMITS = { searchSnippets: 5, snippetTokens: 400, passages: 5, excerptWords: 120, researchTokens: 2500 } as const;

interface ChunkRow { id: string; first_par: string; last_par: string; position: number; text: string; par_ids: string[] }
export interface Hit extends ChunkRow { score: number; keywordRank: number | null; vectorRank: number | null }
interface Window { from?: number; to?: number }

const RRF_K = 60;

// A paragraph id or a 0–1 story position -> a story position.
export async function positionOf(db: Db, bookId: number, at: string | number): Promise<number> {
  if (typeof at === 'number') return at;
  const r = await db.query('SELECT position FROM paragraphs WHERE book_id = $1 AND id = $2', [bookId, at]);
  if (!r.rows.length) throw new Error(`No paragraph ${at} in book ${bookId}`);
  return r.rows[0].position;
}

export async function hybridSearch(db: Db, bookId: number, query: string, win: Window = {}, limit = 10): Promise<Hit[]> {
  const from = win.from ?? 0, to = win.to ?? 1;
  const vec = toVector(await embedQuery(query));
  const [kw, vs] = await Promise.all([
    db.query(`SELECT id, first_par, last_par, position, text, par_ids, ts_rank_cd(tsv, q) AS rank
              FROM chunks, websearch_to_tsquery('english', $2) q
              WHERE book_id = $1 AND tsv @@ q AND position BETWEEN $3 AND $4
              ORDER BY rank DESC LIMIT 40`, [bookId, query, from, to]),
    db.query(`SELECT id, first_par, last_par, position, text, par_ids
              FROM chunks WHERE book_id = $1 AND position BETWEEN $3 AND $4
              ORDER BY embedding <=> $2::vector LIMIT 40`, [bookId, vec, from, to]),
  ]);
  const hits = new Map<string, Hit>();
  kw.rows.forEach((r: ChunkRow, i: number) => hits.set(r.id, { ...r, score: 1 / (RRF_K + i + 1), keywordRank: i + 1, vectorRank: null }));
  vs.rows.forEach((r: ChunkRow, i: number) => {
    const h = hits.get(r.id);
    if (h) { h.score += 1 / (RRF_K + i + 1); h.vectorRank = i + 1; }
    else hits.set(r.id, { ...r, score: 1 / (RRF_K + i + 1), keywordRank: null, vectorRank: i + 1 });
  });
  return [...hits.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

// Keyword-only search, for the retrieval test's comparison.
export async function keywordSearch(db: Db, bookId: number, query: string, limit = 10): Promise<ChunkRow[]> {
  const r = await db.query(`SELECT id, first_par, last_par, position, text, par_ids, ts_rank_cd(tsv, q) AS rank
            FROM chunks, websearch_to_tsquery('english', $2) q WHERE book_id = $1 AND tsv @@ q ORDER BY rank DESC LIMIT $3`, [bookId, query, limit]);
  return r.rows;
}

async function paragraphsOf(db: Db, bookId: number, ids: string[]): Promise<{ id: string; position: number; text: string }[]> {
  if (!ids.length) return [];
  const r = await db.query('SELECT id, position, text FROM paragraphs WHERE book_id = $1 AND id = ANY($2) ORDER BY position', [bookId, ids]);
  return r.rows;
}

const truncateWords = (text: string, words: number) => {
  const w = text.split(/\s+/);
  return w.length <= words ? text : w.slice(0, words).join(' ') + ' …';
};
const truncateTokens = (text: string, tokens: number) => truncateWords(text, Math.floor(tokens / 1.33));

// ---------------- search_book ----------------

export interface Snippet { paragraphs: string; firstPar: string; lastPar: string; position: number; text: string }

// before/after: a paragraph id or a 0–1 position; results must lie before / after it.
export async function searchBook(db: Db, args: { bookId: number; query: string; before?: string | number; after?: string | number; limit?: number }): Promise<Snippet[]> {
  const limit = Math.min(args.limit ?? LIMITS.searchSnippets, LIMITS.searchSnippets);
  const to = args.before !== undefined ? await positionOf(db, args.bookId, args.before) : 1;
  const from = args.after !== undefined ? await positionOf(db, args.bookId, args.after) : 0;
  const hits = await hybridSearch(db, args.bookId, args.query, { from, to }, limit);
  const out: Snippet[] = [];
  for (const h of hits) {
    const pars = await paragraphsOf(db, args.bookId, h.par_ids);
    const text = truncateTokens(pars.map(p => `[${p.id}] ${p.text}`).join('\n'), LIMITS.snippetTokens);
    out.push({ paragraphs: `${h.first_par}–${h.last_par}`, firstPar: h.first_par, lastPar: h.last_par, position: +h.position.toFixed(4), text });
  }
  return out;
}

// ---------------- find_passage ----------------

export interface Passage { span: [string, string]; position: number; excerpt: string }

const wordsOf = (t: string) => new Set(t.toLowerCase().match(/[a-z']{3,}/g) ?? []);

export async function findPassage(db: Db, args: { bookId: number; description: string }): Promise<Passage[]> {
  const hits = await hybridSearch(db, args.bookId, args.description, {}, 12);
  const q = wordsOf(args.description);
  const out: Passage[] = [];
  const taken: [number, number][] = [];
  for (const h of hits) {
    if (out.length >= LIMITS.passages) break;
    // skip a candidate that sits inside one already chosen (adjacent chunks of the same moment)
    if (taken.some(([a, b]) => Math.abs(h.position - a) < 0.004 || (h.position >= a && h.position <= b))) continue;
    const pars = await paragraphsOf(db, args.bookId, h.par_ids);
    // the excerpt starts at the paragraph sharing the most words with the description
    const best = pars.map(p => ({ p, n: [...wordsOf(p.text)].filter(w => q.has(w)).length })).sort((a, b) => b.n - a.n)[0]?.p ?? pars[0];
    const from = pars.indexOf(best);
    const excerpt = truncateWords(pars.slice(from).map(p => p.text).join(' '), LIMITS.excerptWords);
    out.push({ span: [h.first_par, h.last_par], position: +h.position.toFixed(4), excerpt });
    taken.push([h.position, pars.at(-1)?.position ?? h.position]);
  }
  return out;
}

// ---------------- research_scene ----------------

const SENTENCE = /(?<=[.!?…]["”’]?)\s+(?=["“‘]?[A-Z])/;
const CUES = {
  room: /\b(room|chamber|parlou?r|study|hall|walls?|floor|ceiling|windows?|door|carpet|rug|furniture|fire-?place|mantel(piece)?|hearth|grate|curtains?|stair)/i,
  lights: /\b(lamps?|gas(light)?|candles?|fire(light)?|lit|light(s|ed)?|dark(ness)?|daylight|sun(light)?|moon(light)?|glow)/i,
  props: /\b(tables?|chairs?|sofa|settee|desk|bed|shel(f|ves)|books?|letters?|note|papers?|box|bottle|glass|cup|clock|picture|mirror|looking-glass|pipe|cigars?|trunks?|cake|gruel|basin)\b/i,
  time: /\b(night|evening|morning|afternoon|dawn|dusk|noon|midnight|o'clock|winter|summer|march|december)\b/i,
  look: /\b(wore|wearing|dressed|clad|coat|cloak|hat|mask|vizard|dress|gown|robe|boots|shoes|veil|face|eyes|hair|beard|moustache|whiskers|tall|short|stout|thin|lean|old|young|pale|height|figure)\b/i,
  // things that don't change, so a later mention may be used (fromLater)
  fixed: /\b(tall|short|eyes|height|walls?|windows?|fire-?place|ceiling|stair|floor)\b/i,
};

interface Fact { text: string; par: string; rank: number; fromLater?: boolean }

function sentencesOf(pars: { id: string; text: string }[], cue: RegExp, also?: RegExp): Fact[] {
  const out: Fact[] = [];
  pars.forEach((p, i) => {
    for (const s of p.text.split(SENTENCE)) {
      if (cue.test(s) && (!also || also.test(s)) && s.length > 15) out.push({ text: s.trim(), par: p.id, rank: i });
    }
  });
  return out;
}

// Names in the span: honorific + name, or capitalised words that aren't sentence starts, most frequent first.
function detectCharacters(text: string, limit = 5): string[] {
  const counts = new Map<string, number>();
  const add = (n: string) => counts.set(n, (counts.get(n) ?? 0) + 1);
  for (const m of text.matchAll(/\b(Mr|Mrs|Miss|Dr|Sir|Lady|Lord|Count|Captain|Madame)\.? [A-Z][a-z]+/g)) add(m[0].replace(/\.(?= )/, ''));
  for (const m of text.matchAll(/(?<![.!?]\s|^|["“‘])\b([A-Z][a-z]{2,})\b/g)) add(m[1]);
  const stop = /^(The|And|But|What|When|Then|There|This|That|With|For|You|Your|His|Her|She|They|Our|Not|Yes|Well|Now|Very|Some|Here|Have|Had|Was|Were|Which|Who|From|Into|Upon|God|Sir|Madam|Doctor|Street|London|March|January|February|April|May|June|July|August|September|October|November|December|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/;
  return [...counts.entries()].filter(([n, c]) => c >= 2 && !stop.test(n)).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([n]) => n);
}

export async function researchScene(db: Db, args: { bookId: number; span: [string, string]; characters?: string[]; mode?: 'quick' | 'full' }): Promise<string> {
  const p0 = await positionOf(db, args.bookId, args.span[0]);
  const p1 = await positionOf(db, args.bookId, args.span[1]);
  const spanPars = (await db.query('SELECT id, position, text FROM paragraphs WHERE book_id = $1 AND position BETWEEN $2 AND $3 ORDER BY position LIMIT 150', [args.bookId, p0, p1])).rows as { id: string; position: number; text: string }[];
  const characters = args.characters?.length ? args.characters : detectCharacters(spanPars.map(p => p.text).join(' '));
  const full = (args.mode ?? 'full') === 'full';

  // inside the scene first
  const sections: Record<string, Fact[]> = {
    Room: sentencesOf(spanPars, CUES.room),
    Lights: sentencesOf(spanPars, CUES.lights),
    'Time of day': sentencesOf(spanPars, CUES.time),
    Props: sentencesOf(spanPars, CUES.props),
  };
  for (const name of characters) {
    const nameRe = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').split(' ').pop()}\\b`, 'i');
    sections[`Character: ${name}`] = sentencesOf(spanPars, CUES.look, nameRe);
  }

  if (full) {
    // then before the scene for appearance and the room; after it only for things that don't change
    const look = async (query: string, win: Window, cue: RegExp, also?: RegExp, fromLater = false, max = 3) => {
      const hits = await hybridSearch(db, args.bookId, query, win, 3);
      const pars = await paragraphsOf(db, args.bookId, hits.flatMap(h => h.par_ids));
      return sentencesOf(pars, cue, also).slice(0, max).map(f => ({ ...f, rank: f.rank + 100, ...(fromLater ? { fromLater: true } : {}) }));
    };
    const before = { from: 0, to: Math.max(0, p0 - 1e-6) }, after = { from: Math.min(1, p1 + 1e-6), to: 1 };
    if (p0 > 0) sections.Room.push(...await look('the room furniture fireplace window', before, CUES.room));
    for (const name of characters) {
      const last = name.split(' ').pop()!;
      const nameRe = new RegExp(`\\b${last.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      const key = `Character: ${name}`;
      if (p0 > 0) sections[key].push(...await look(`${name} appearance dressed face`, before, CUES.look, nameRe));
      if (p1 < 1) sections[key].push(...await look(`${name} tall eyes height`, after, CUES.fixed, nameRe, true, 2));
    }
    if (p1 < 1) sections.Room.push(...await look('the room walls windows fireplace', after, CUES.fixed, CUES.room, true, 2));
  }

  // dedupe, then render facts first, trimming the lowest-ranked lines to fit the token limit
  const seen = new Set<string>();
  const lines: { section: string; line: string; rank: number }[] = [];
  for (const [section, facts] of Object.entries(sections)) {
    for (const f of facts.sort((a, b) => a.rank - b.rank)) {
      const key = f.text.toLowerCase().slice(0, 80);
      if (seen.has(key)) continue;
      seen.add(key);
      lines.push({ section, line: `- ${truncateWords(f.text, 60)} [${f.par}${f.fromLater ? ', fromLater' : ''}]`, rank: f.rank });
    }
  }
  const header = `Fact sheet for ${args.span[0]}–${args.span[1]} (book ${args.bookId}). Characters found: ${characters.join(', ') || 'none'}. ` +
    `Lines marked fromLater come after the scene: use them only for things that don't change.`;
  let kept = lines.slice();
  const render = (ls: typeof lines) => {
    const by = new Map<string, string[]>();
    for (const l of ls) by.set(l.section, [...(by.get(l.section) ?? []), l.line]);
    return [header, ...[...by.entries()].map(([s, ls2]) => `\n${s}:\n${ls2.join('\n')}`)].join('\n');
  };
  while (kept.length && estimateTokens(render(kept)) > LIMITS.researchTokens) {
    // drop the lowest-ranked line (furthest from the scene)
    let worst = 0;
    kept.forEach((l, i) => { if (l.rank > kept[worst].rank) worst = i; });
    kept = kept.filter((_, i) => i !== worst);
  }
  return render(kept);
}
