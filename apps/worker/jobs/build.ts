// build_world on the worker: scene.json + the saved brief -> worlds/<sceneId>/.
import { join } from 'node:path';
import { buildWorld } from '../../../packages/compiler/build.ts';
import type { BuildResult } from '../../../packages/compiler/build.ts';
import { db, WORLDS_DIR } from '../../../packages/storage/db.ts';

export interface BuildJob { sceneId: string; scene: unknown }

export async function runBuild({ sceneId, scene }: BuildJob): Promise<BuildResult> {
  const row = (await db().query('SELECT brief FROM scenes WHERE id = $1', [sceneId])).rows[0];
  if (!row) throw new Error(`no scene ${sceneId}`);
  await db().query("UPDATE scenes SET status = 'building', scene = $2, updated_at = now() WHERE id = $1", [sceneId, JSON.stringify(scene)]);
  const result = await buildWorld({ scene, brief: row.brief, outDir: join(WORLDS_DIR, sceneId), seed: sceneId });
  await db().query(`UPDATE scenes SET status = $2, last_build = $3, last_test_passed = false, updated_at = now() WHERE id = $1`,
    [sceneId, result.ok ? 'built' : 'brief', JSON.stringify({ ok: result.ok, errors: result.errors, warnings: result.warnings, checks: result.checks, text: result.text })]);
  return { ...result, outDir: undefined };
}
