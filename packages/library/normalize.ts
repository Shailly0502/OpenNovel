// Blocks -> paragraphs with IDs and story position, and ~400-token chunks of whole paragraphs.
//   ch03.p0127: chapter 3 (a new chapter starts at each heading), paragraph 127 of that chapter.
//   position: 0.0 for the first paragraph of the book, 1.0 for the last.
// Gutenberg's header and footer (licence, credits) are dropped.
import type { Block } from './epub.ts';

export interface Paragraph { id: string; chapter: string; position: number; text: string }
export interface Chunk { id: string; firstPar: string; lastPar: string; position: number; text: string; parIds: string[] }

export const estimateTokens = (text: string) => Math.ceil(text.split(/\s+/).filter(Boolean).length * 1.33);

const START = /\*\*\*\s*START OF (THE|THIS) PROJECT GUTENBERG/i;
const END = /\*\*\*\s*END OF (THE|THIS) PROJECT GUTENBERG/i;

export function toParagraphs(blocks: Block[]): Paragraph[] {
  let body = blocks.filter(b => b.section !== 'pg-header' && b.section !== 'pg-footer');
  const s = body.findIndex(b => START.test(b.text));
  if (s >= 0) body = body.slice(s + 1);
  const e = body.findIndex(b => END.test(b.text));
  if (e >= 0) body = body.slice(0, e);

  const raw: { chapter: number; n: number; text: string }[] = [];
  let chapter = 0, n = 0;
  for (const b of body) {
    if (b.kind === 'heading') {
      // a heading only opens a chapter if text follows it (skips tables of contents of bare headings)
      chapter++; n = 0;
      continue;
    }
    if (b.text.length < 2) continue;
    n++;
    raw.push({ chapter, n, text: b.text });
  }
  // renumber chapters so empty ones (runs of headings) don't leave gaps
  const used = [...new Set(raw.map(r => r.chapter))];
  const last = Math.max(1, raw.length - 1);
  return raw.map((r, i) => {
    const ch = `ch${String(used.indexOf(r.chapter)).padStart(2, '0')}`;
    return { id: `${ch}.p${String(r.n).padStart(4, '0')}`, chapter: ch, position: +(i / last).toFixed(6), text: r.text };
  });
}

// Whole paragraphs packed up to ~400 tokens; a paragraph longer than that is a chunk on its own.
// Chunks never cross a chapter boundary.
export function toChunks(paragraphs: Paragraph[], target = 400): Chunk[] {
  const chunks: Chunk[] = [];
  let cur: Paragraph[] = [], tokens = 0;
  const flush = () => {
    if (!cur.length) return;
    chunks.push({
      id: `c${String(chunks.length + 1).padStart(5, '0')}`,
      firstPar: cur[0].id, lastPar: cur[cur.length - 1].id, position: cur[0].position,
      text: cur.map(p => p.text).join('\n\n'), parIds: cur.map(p => p.id),
    });
    cur = []; tokens = 0;
  };
  for (const p of paragraphs) {
    const t = estimateTokens(p.text);
    if (cur.length && (tokens + t > target || cur[0].chapter !== p.chapter)) flush();
    cur.push(p); tokens += t;
  }
  flush();
  return chunks;
}
