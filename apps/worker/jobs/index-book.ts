// Index a Gutenberg book once (shared by every scene and user): EPUB -> paragraphs and chunks -> local
// embeddings -> Postgres. Also `npm run book:add -- <gutenbergId>` runs this directly.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getBook, downloadEpub } from '../../../packages/library/gutendex.ts';
import { readEpub } from '../../../packages/library/epub.ts';
import { toParagraphs, toChunks } from '../../../packages/library/normalize.ts';
import { embedPassages, toVector } from '../../../packages/library/embed.ts';
import { db, BOOKS_DIR } from '../../../packages/storage/db.ts';

export interface IndexResult { bookId: number; title: string; paragraphs: number; chunks: number; seconds: number }

export async function indexBook(gutenbergId: number, log: (m: string) => void = console.log): Promise<IndexResult> {
  const pool = db();
  const t0 = Date.now();
  const info = await getBook(gutenbergId);
  log(`${info.id} ${info.title} (${info.author})`);
  await pool.query(`INSERT INTO books (id, title, author, indexed_at) VALUES ($1, $2, $3, NULL)
                    ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, author = EXCLUDED.author`, [info.id, info.title, info.author]);

  const epub = await downloadEpub(info);
  await mkdir(BOOKS_DIR, { recursive: true });
  await writeFile(join(BOOKS_DIR, `${info.id}.epub`), epub);          // keep the original
  const { blocks } = await readEpub(epub);
  const paragraphs = toParagraphs(blocks);
  const chunks = toChunks(paragraphs);
  log(`  ${paragraphs.length} paragraphs, ${chunks.length} chunks; embedding…`);
  const vectors = await embedPassages(chunks.map(c => c.text), 16, (done, total) => { if (done % 160 === 0 || done === total) log(`  embedded ${done}/${total}`); });

  const client = await db().connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM chunks WHERE book_id = $1', [info.id]);
    await client.query('DELETE FROM paragraphs WHERE book_id = $1', [info.id]);
    for (let i = 0; i < paragraphs.length; i += 500) {
      const part = paragraphs.slice(i, i + 500);
      await client.query(`INSERT INTO paragraphs (book_id, id, chapter, position, text)
                          SELECT $1, * FROM unnest($2::text[], $3::text[], $4::real[], $5::text[])`,
        [info.id, part.map(p => p.id), part.map(p => p.chapter), part.map(p => p.position), part.map(p => p.text)]);
    }
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      await client.query(`INSERT INTO chunks (book_id, id, first_par, last_par, position, text, par_ids, embedding)
                          VALUES ($1, $2, $3, $4, $5, $6, $7, $8::vector)`,
        [info.id, c.id, c.firstPar, c.lastPar, c.position, c.text, c.parIds, toVector(vectors[i])]);
    }
    await client.query('UPDATE books SET indexed_at = now() WHERE id = $1', [info.id]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  const seconds = (Date.now() - t0) / 1000;
  log(`  indexed in ${seconds.toFixed(0)} s`);
  return { bookId: info.id, title: info.title, paragraphs: paragraphs.length, chunks: chunks.length, seconds };
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const ids = process.argv.slice(2).map(Number).filter(n => Number.isInteger(n) && n > 0);
  if (!ids.length) { console.error('usage: npm run book:add -- <gutenbergId> [...]'); process.exit(2); }
  for (const id of ids) await indexBook(id);
  await db().end();
}
