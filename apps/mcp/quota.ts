// Each key has a daily build quota, since builds use our servers. A build_world call counts as one build.
import { db } from '../../packages/storage/db.ts';

export async function takeBuild(keyId: string): Promise<{ ok: true; used: number; limit: number } | { ok: false; used: number; limit: number }> {
  const r = await db().query(`
    WITH k AS (SELECT daily_builds FROM keys WHERE id = $1),
         u AS (INSERT INTO usage (key_id, day, builds) VALUES ($1, CURRENT_DATE, 0)
               ON CONFLICT (key_id, day) DO UPDATE SET builds = usage.builds RETURNING builds)
    SELECT (SELECT daily_builds FROM k) AS lim, (SELECT builds FROM u) AS used`, [keyId]);
  const { lim, used } = r.rows[0];
  if (used >= lim) return { ok: false, used, limit: lim };
  await db().query('UPDATE usage SET builds = builds + 1 WHERE key_id = $1 AND day = CURRENT_DATE', [keyId]);
  return { ok: true, used: used + 1, limit: lim };
}
