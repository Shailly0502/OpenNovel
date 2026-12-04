// What the MCP server and the worker share: the Postgres pool, the pg-boss job queue, and where files live.
// Locally both run on one machine with local folders; when hosted, worlds move to R2.
import { join, resolve } from 'node:path';
import pg from 'pg';
import { PgBoss } from 'pg-boss';

export const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://openworld3d:openworld3d@localhost:5432/openworld3d';
const REPO = resolve(import.meta.dirname, '..', '..');
export const STORAGE_DIR = resolve(process.env.STORAGE_DIR ?? join(REPO, 'out', 'storage'));
export const WORLDS_DIR = join(STORAGE_DIR, 'worlds');     // worlds/<sceneId>/, served at /worlds/<sceneId>/

export const QUEUES = { build: 'build-world', test: 'test-world' } as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

let pool: pg.Pool | null = null;
// Calls fail fast instead of hanging a tool request when Postgres is slow to answer.
export const db = () => (pool ??= new pg.Pool({ connectionString: DATABASE_URL, max: 10, connectionTimeoutMillis: 5_000, query_timeout: 15_000 }));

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
    // each look at the job is bounded too: a stalled connection means "still running", never a request held open
    const job = await Promise.race([
      b.getJobById<object>(name, id).catch(() => null),
      new Promise<null>(r => setTimeout(() => r(null), Math.max(500, Math.min(3_000, until - Date.now())))),
    ]);
    if (job?.state === 'completed') return { done: true, output: job.output as T, jobId: id };
    if (job?.state === 'failed' || job?.state === 'cancelled') {
      const out = job.output as { message?: string } | null;
      throw new Error(`${name} job failed: ${out?.message ?? 'unknown error'}`);
    }
    if (Date.now() >= until) return { done: false, jobId: id };
    await new Promise(r => setTimeout(r, 500));
  }
}
