// Invite-only keys (v1): each user gets a personal key, sent as `Authorization: Bearer <key>`.
// Keys are stored as sha256 hashes; the key sets the daily build quota.
//   npm run key:add -- "Name" [dailyBuilds]   prints a new key once
import { createHash, randomBytes } from 'node:crypto';
import { db } from '../../packages/storage/db.ts';

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

export async function keyFor(authorization: string | undefined): Promise<{ id: string; name: string } | null> {
  const m = /^Bearer\s+(\S+)$/i.exec(authorization ?? '');
  if (!m) return null;
  const r = await db().query('SELECT id, name FROM keys WHERE key_hash = $1', [hash(m[1])]);
  return r.rows[0] ?? null;
}

export async function createKey(name: string, dailyBuilds = 20): Promise<{ id: string; token: string }> {
  const id = `key_${randomBytes(4).toString('hex')}`;
  const token = `on_${randomBytes(24).toString('base64url')}`;
  await db().query('INSERT INTO keys (id, name, key_hash, daily_builds) VALUES ($1, $2, $3, $4)', [id, name, hash(token), dailyBuilds]);
  return { id, token };
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const [name, builds] = process.argv.slice(2);
  if (!name) { console.error('usage: npm run key:add -- "Name" [dailyBuilds]'); process.exit(2); }
  const { id, token } = await createKey(name, builds ? Number(builds) : undefined);
  console.log(`Key ${id} for ${name}. Send it as a request header (shown once):\n\n  Authorization: Bearer ${token}\n`);
  await db().end();
}
