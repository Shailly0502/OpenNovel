// get_guide, find_book, open_book, find_passage, search_book, research_scene.
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { searchBooks } from '../../../packages/library/gutendex.ts';
import { searchBook, findPassage, researchScene } from '../../../packages/library/search.ts';
import { db, queue, QUEUES } from '../../../packages/storage/db.ts';
import { reply, fail, READ_ONLY, bookStatus, notReady } from './common.ts';
import type { Register } from './common.ts';

const GUIDES = resolve(import.meta.dirname, '..', '..', '..', 'guides');
const TOPICS = ['workflow', 'canon', 'room-layout', 'fixing-tests'] as const;
const NEXT_AFTER_GUIDE: Record<(typeof TOPICS)[number], string> = {
  workflow: 'find the book with find_book.',
  canon: 'call research_scene with the span the user picked.',
  'room-layout': 'call list_assets, write scene.json, then build_world.',
  'fixing-tests': 'edit scene.json as the failing checks say and call build_world again.',
};
const paragraphOrPosition = z.union([z.string().regex(/^ch\d+\.p\d+$/), z.number().min(0).max(1)]);

export const getGuide: Register = server => server.registerTool('get_guide', {
  title: 'Get a handbook',
  description: 'The full handbook for one step of a build. Read "workflow" first, "canon" before research_scene and save_canon, "room-layout" before writing scene.json, "fixing-tests" when test_world fails.',
  inputSchema: z.object({ topic: z.enum(TOPICS) }),
  annotations: READ_ONLY,
}, async ({ topic }) => reply(await readFile(join(GUIDES, `${topic}.md`), 'utf8'), NEXT_AFTER_GUIDE[topic]));

export const findBook: Register = server => server.registerTool('find_book', {
  title: 'Find a book',
  description: 'Search Project Gutenberg (public-domain books only) by title or author. Returns gutenbergId, title and author for each match, and whether it is already indexed.',
  inputSchema: z.object({ query: z.string().min(2).describe('a title, author, or both, e.g. "Adventures of Sherlock Holmes"') }),
  annotations: READ_ONLY,
}, async ({ query }) => {
  const books = await searchBooks(query, 8);
  if (!books.length) return reply(`No public-domain Gutenberg book matches "${query}".`, 'try another spelling, or ask the user for the exact title. Copyrighted books are not available.');
  const indexed = new Set((await db().query('SELECT id FROM books WHERE indexed_at IS NOT NULL AND id = ANY($1)', [books.map(b => b.id)])).rows.map(r => Number(r.id)));
  const lines = books.map(b => `- ${b.id}: ${b.title} — ${b.author}${indexed.has(b.id) ? ' (indexed)' : ''}`);
  return reply(`Gutenberg matches for "${query}":\n${lines.join('\n')}`, 'pick the book the user means (ask if unsure) and call open_book with its gutenbergId.');
});

export const openBook: Register = server => server.registerTool('open_book', {
  title: 'Open a book',
  description: 'Make a Gutenberg book searchable. Returns "ready", or "indexing" with retryAfterSeconds the first time a book is requested (indexing runs in the background, a few minutes); call again after that many seconds.',
  inputSchema: z.object({ gutenbergId: z.number().int().positive() }),
  annotations: READ_ONLY,
}, async ({ gutenbergId }) => {
  const status = await bookStatus(gutenbergId);
  if (status === 'ready') {
    const r = (await db().query('SELECT b.title, b.author, (SELECT count(*) FROM paragraphs p WHERE p.book_id = b.id) AS n FROM books b WHERE b.id = $1', [gutenbergId])).rows[0];
    return reply(`ready: ${r.title} by ${r.author}, ${r.n} paragraphs indexed. bookId is ${gutenbergId}.`, `ask the user which moment they want, then call find_passage with bookId ${gutenbergId} and their description.`);
  }
  const boss = await queue();
  await boss.send(QUEUES.indexBook, { gutenbergId }, { singletonKey: `book-${gutenbergId}`, retryLimit: 1, expireInSeconds: 1800 });
  return reply(`indexing: book ${gutenbergId} is being indexed for the first time. retryAfterSeconds: 60`, `wait about 60 seconds, then call open_book with gutenbergId ${gutenbergId} again. Meanwhile you can ask the user which moment they want.`);
});

export const findPassageTool: Register = server => server.registerTool('find_passage', {
  title: 'Find the passage',
  description: 'Find where a moment happens in an indexed book. Returns up to 5 candidate passages (paragraph span, story position 0–1, short excerpt). Show them to the user and let the user pick; never pick for them.',
  inputSchema: z.object({ bookId: z.number().int().positive(), description: z.string().min(3).describe('the moment in plain words, e.g. "the King of Bohemia arrives at Baker Street in a mask"') }),
  annotations: READ_ONLY,
}, async ({ bookId, description }) => {
  const status = await bookStatus(bookId);
  if (status !== 'ready') return notReady(bookId, status);
  const passages = await findPassage(db(), { bookId, description });
  if (!passages.length) return reply('No passage matches.', 'describe the moment differently (names, objects, what happens) and call find_passage again.');
  const text = passages.map((p, i) => `${i + 1}. span ${p.span[0]}–${p.span[1]} (position ${p.position})\n   "${p.excerpt}"`).join('\n');
  return reply(`Candidate passages:\n${text}`, 'show these to the user and let them pick one. Then call get_guide("canon") and research_scene with the picked span.');
});

export const searchBookTool: Register = server => server.registerTool('search_book', {
  title: 'Search the book',
  description: 'Hybrid search (keywords and meaning) in an indexed book. Returns up to 5 snippets with paragraph IDs. Use only to fill gaps research_scene left. before/after limit results to before or after a paragraph ID or story position.',
  inputSchema: z.object({
    bookId: z.number().int().positive(),
    query: z.string().min(2),
    before: paragraphOrPosition.optional(),
    after: paragraphOrPosition.optional(),
    limit: z.number().int().min(1).max(5).optional(),
  }),
  annotations: READ_ONLY,
}, async ({ bookId, query, before, after, limit }) => {
  const status = await bookStatus(bookId);
  if (status !== 'ready') return notReady(bookId, status);
  const snippets = await searchBook(db(), { bookId, query, before, after, limit });
  if (!snippets.length) return reply(`Nothing found for "${query}".`, 'try other words, or record the fact as inferred with a reason.');
  return reply(snippets.map((s, i) => `${i + 1}. ${s.paragraphs} (position ${s.position})\n${s.text}`).join('\n\n'),
    'cite paragraph IDs as sources in the canon. Remember: facts after the scene only for things that do not change (mark fromLater).');
});

export const researchSceneTool: Register = server => server.registerTool('research_scene', {
  title: 'Research the scene',
  description: 'One compact fact sheet for the picked passage: the room, lights, time of day, props, and each character\'s appearance and clothing, already filtered by the story-position rules and deduplicated, with paragraph IDs (at most 2,500 tokens). Replaces 8–10 separate searches.',
  inputSchema: z.object({
    bookId: z.number().int().positive(),
    span: z.tuple([z.string().regex(/^ch\d+\.p\d+$/), z.string().regex(/^ch\d+\.p\d+$/)]),
    characters: z.array(z.string().min(2)).max(8).optional().describe('names as the book uses them; found automatically if left out'),
    mode: z.enum(['quick', 'full']).optional().describe('quick: inside the passage only; full (default): also before it, and after it for things that do not change'),
  }),
  annotations: READ_ONLY,
}, async ({ bookId, span, characters, mode }) => {
  const status = await bookStatus(bookId);
  if (status !== 'ready') return notReady(bookId, status);
  try {
    const sheet = await researchScene(db(), { bookId, span, characters, mode });
    return reply(sheet, 'write the canon from these facts (search_book only for gaps; infer the rest with a reason), call save_canon, and show the user a short summary of what is from the book and what is inferred.');
  } catch (err) {
    return fail((err as Error).message, 'check the span: use the paragraph IDs find_passage returned.');
  }
});
