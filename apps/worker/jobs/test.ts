// test_world on the worker: the headless playtest over worlds/<sceneId>/, stored on the scene.
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { playtest, reportText } from '../../../packages/qa/playtest.ts';
import { db, WORLDS_DIR } from '../../../packages/storage/db.ts';

export interface TestJob { sceneId: string }
export interface TestOutput { pass: boolean; text: string; checks: Record<string, { pass: boolean; detail: string }>; durationMs: number; round: number }

export async function runTest({ sceneId }: TestJob): Promise<TestOutput> {
  const dir = join(WORLDS_DIR, sceneId);
  if (!existsSync(join(dir, 'index.html'))) throw new Error(`scene ${sceneId} has no built world; call build_world first`);
  await db().query("UPDATE scenes SET status = 'testing', updated_at = now() WHERE id = $1", [sceneId]);
  const report = await playtest(dir);
  const r = (await db().query(`UPDATE scenes SET status = 'tested', rounds = rounds + 1, last_report = $2, last_test_passed = $3, updated_at = now()
                               WHERE id = $1 RETURNING rounds`, [sceneId, JSON.stringify(report), report.pass])).rows[0];
  return { pass: report.pass, text: reportText(report), checks: report.checks, durationMs: report.durationMs, round: r.rounds };
}
