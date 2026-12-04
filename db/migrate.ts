// npm run db:migrate: applies db/migrations/*.sql in name order, each once, recorded in schema_migrations.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';

const DIR = join(import.meta.dirname, 'migrations');
export const DATABASE_URL = process.env.DATABASE_URL ?? 'postgres://openworld3d:openworld3d@localhost:5432/openworld3d';

export async function migrate(url = DATABASE_URL) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map(r => r.name));
    for (const name of (await readdir(DIR)).filter(f => f.endsWith('.sql')).sort()) {
      if (done.has(name)) continue;
      await client.query('BEGIN');
      try {
        await client.query(await readFile(join(DIR, name), 'utf8'));
        await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
        await client.query('COMMIT');
        console.log(`applied ${name}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`${name} failed: ${(err as Error).message}`);
      }
    }
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  await migrate();
  console.log('database is up to date');
}
