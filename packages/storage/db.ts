// What the MCP server and the worker share: the Postgres pool, the pg-boss job queue, and where files live.
// M2 runs both on one machine with local folders; M3 moves worlds and book files to R2.
import { join, resolve } from 'node:path';
import pg from 'pg';
import { PgBoss } from 'pg-boss';

export const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://opennovel:opennovel@localhost:5432/opennovel';
const REPO = resolve(import.meta.dirname, '..', '..');
export const STORAGE_DIR = resolve(process.env.STORAGE_DIR ?? join(REPO, 'out', 'storage'));
export const WORLDS_DIR = join(STORAGE_DIR, 'worlds');     // worlds/<sceneId>/, served at /worlds/<sceneId>/
export const BOOKS_DIR = join(STORAGE_DIR, 'books');       // the original EPUB of every indexed book

export const QUEUES = { indexBook: 'index-book', build: 'build-world', test: 'test-world' } as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

let pool: pg.Pool | null = null;
export const db = () => (pool ??= new pg.Pool({ connectionString: DATABASE_URL, max: 10 }));

let boss: Promise<PgBoss> | null = null;
export function queue(): Promise<PgBoss> {
  return (boss ??= (async () => {
    const b = new PgBoss(DATABASE_URL);
    b.on('error', err => console.error('pg-boss:', err.message));
    await b.start();
    for (const name of Object.values(QUEUES)) await b.createQueue(name).catch(() => {});
    return b;
  })());
}

// Put a job on the queue and wait up to `waitMs` for its result. Returns { done: false, jobId } if it's still
// running, so the tool can answer `running` and pick the result up on the next call.
export async function runJob<T>(name: QueueName, data: object, waitMs: number, opts: { singletonKey?: string; existingId?: string } = {}): Promise<{ done: true; output: T; jobId: string } | { done: false; jobId: string }> {
  const b = await queue();
  let id = opts.existingId ?? null;
  if (!id) id = await b.send(name, data, { singletonKey: opts.singletonKey, retryLimit: 1, expireInSeconds: 600 });
  if (!id) throw new Error(`could not queue ${name} (a job with the same key is already queued)`);
  return waitFor<T>(name, id, waitMs);
}

export async function waitFor<T>(name: QueueName, id: string, waitMs: number): Promise<{ done: true; output: T; jobId: string } | { done: false; jobId: string }> {
  const b = await queue();
  const until = Date.now() + waitMs;
  for (;;) {
    const job = await b.getJobById<object>(name, id);
    if (job?.state === 'completed') return { done: true, output: job.output as T, jobId: id };
    if (job?.state === 'failed' || job?.state === 'cancelled') {
      const out = job.output as { message?: string } | null;
      throw new Error(`${name} job failed: ${out?.message ?? 'unknown error'}`);
    }
    if (Date.now() >= until) return { done: false, jobId: id };
    await new Promise(r => setTimeout(r, 500));
  }
}
