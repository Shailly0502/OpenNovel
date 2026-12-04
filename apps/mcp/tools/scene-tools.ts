// list_assets, search_assets, build_world, test_world, publish_world, get_scene.
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { THEMES } from '../../../packages/schema/brief.ts';
import { loadCatalog, listAssets, searchAssets } from '../../../packages/assets/search.ts';
import type { Category } from '../../../packages/assets/search.ts';
import { db, runJob, waitFor, QUEUES, WORLDS_DIR } from '../../../packages/storage/db.ts';
import type { BuildResult } from '../../../packages/compiler/build.ts';
import type { TestOutput } from '../../worker/jobs/test.ts';
import { takeBuild } from '../quota.ts';
import { reply, fail, READ_ONLY, ownScene, worldUrl, SceneId, WAIT_MS, MAX_ROUNDS } from './common.ts';
import type { Register } from './common.ts';

const CATEGORIES = ['seating', 'table', 'storage', 'bed', 'lighting', 'decor', 'rug', 'fireplace', 'fixture', 'nature', 'animal'] as const;

export const listAssetsTool: Register = server => server.registerTool('list_assets', {
  title: 'List the asset catalogue',
  description: 'The catalogue for a theme, one line per model: name, real size in metres (w×h×d), aliases, and in brackets what it takes (seats, size, params). Plan the whole world from it in one call. animals: true adds the animals.',
  inputSchema: z.object({ theme: z.enum(THEMES).optional().describe('the brief\'s theme'), category: z.enum(CATEGORIES).optional(), animals: z.boolean().optional() }),
  annotations: READ_ONLY,
}, async ({ theme, category, animals }) => reply(listAssets(loadCatalog(), { theme, category: category as Category | undefined, animals }),
  'write scene.json with these names, then build_world. Missing something? search_assets first; else a stand-in, recorded in the brief (standIn).'));

export const searchAssetsTool: Register = server => server.registerTool('search_assets', {
  title: 'Search the asset catalogue',
  description: 'Find models by name, alias or tag (typo-tolerant), e.g. "curtains", "coffee machine", "koi".',
  inputSchema: z.object({ query: z.string().min(2), theme: z.enum(THEMES).optional() }),
  annotations: READ_ONLY,
}, async ({ query, theme }) => {
  const catalog = loadCatalog();
  const hits = searchAssets(catalog, query, { theme });
  const info = new Map(catalog.assets.map(a => [a.name, a]));
  const text = hits.length ? hits.map(h => {
    const a = info.get(h.name);
    const takes = [...(a?.params?.includes('seats') ? ['seats'] : []), ...(a?.params?.includes('size') ? ['size'] : []), ...(a?.paramInfo ?? []), ...(a?.interactions?.length ? [`interactions: ${a.interactions.join(', ')}`] : [])];
    return `- ${h.name} (${h.category}, ${h.size.map(v => +v.toFixed(2)).join('×')} m): ${h.aliases.slice(0, 3).join(', ')}${takes.length ? ` [${takes.join('; ')}]` : ''}`;
  }).join('\n') : `Nothing matches "${query}"${theme ? ` in the ${theme} theme` : ''}.`;
  return reply(text, hits.length ? 'use the name in scene.json.' : 'try another word, or use a stand-in and record it in the brief (standIn).');
});

export const buildWorldTool: Register = (server, ctx) => server.registerTool('build_world', {
  title: 'Build the world',
  description: 'Build scene.json into the world. Clears overlaps and blocked paths among free-standing furniture itself (and says what it moved); returns notes and fast checks. One build from the daily quota.',
  inputSchema: z.object({ sceneId: SceneId, scene: z.record(z.string(), z.unknown()).describe('scene.json (get_guide("interior-layout") / ("multi-room-layout") / ("exterior-layout"))') }),
}, async ({ sceneId, scene }) => {
  const row = await ownScene(ctx, sceneId);
  if (!row) return fail(`no scene ${sceneId} on your key`, 'call save_brief first, or get_scene with the right sceneId.');
  if (row.published_at) return fail(`scene ${sceneId} is already published`, 'start a new scene with save_brief to make changes.');
  const quota = await takeBuild(ctx.keyId);
  if (!quota.ok) return fail(`you have used all ${quota.limit} builds for today`, 'tell the user the daily build quota is used up; they can continue this scene tomorrow with get_scene.');
  const r = await runJob<BuildResult>(QUEUES.build, { sceneId, scene }, WAIT_MS);
  if (!r.done) return reply('status: running. The build is taking longer than usual. retryAfterSeconds: 15', `call get_scene for ${sceneId} in 15 seconds to see the result.`);
  const out = r.output;
  if (!out.ok) return reply(out.text, 'fix scene.json as the errors say and call build_world again.');
  const failed = out.checks.filter(c => !c.pass).map(c => c.name);
  return reply(`${out.text}\n\nBuilds today: ${quota.used} of ${quota.limit}.`, failed.length ? `fix ${failed.join(', ')} in scene.json and call build_world again before testing.` : `call test_world with sceneId ${sceneId}.`);
});

export const testWorldTool: Register = (server, ctx) => server.registerTool('test_world', {
  title: 'Test the world',
  description: 'Playtest the built world: pass/fail for every self-test and the hero screenshot to check against the brief. May answer status running; call again for the result. views: ["orbit"] adds two orbit shots, ["walk"] the walk view.',
  inputSchema: z.object({ sceneId: SceneId, views: z.array(z.enum(['orbit', 'walk'])).optional() }),
}, async ({ sceneId, views }) => {
  const row = await ownScene(ctx, sceneId);
  if (!row) return fail(`no scene ${sceneId} on your key`, 'check the sceneId (get_scene).');
  if (!existsSync(join(WORLDS_DIR, sceneId, 'index.html'))) return fail('this scene has no built world yet', `call build_world with sceneId ${sceneId}.`);
  // A test of the current build already exists (running, or finished since the last call): wait on it or return
  // its result instead of starting another. build_world sets status 'built', so only a rebuild starts a new test.
  let res;
  if ((row.status === 'testing' || row.status === 'tested') && row.test_job_id) res = await waitFor<TestOutput>(QUEUES.test, row.test_job_id, WAIT_MS);
  else {
    res = await runJob<TestOutput>(QUEUES.test, { sceneId }, 0);
    await db().query("UPDATE scenes SET test_job_id = $2, status = 'testing' WHERE id = $1", [sceneId, res.jobId]);
    if (!res.done) res = await waitFor<TestOutput>(QUEUES.test, res.jobId, WAIT_MS);
  }
  if (!res.done) return reply('status: running. retryAfterSeconds: 20', `call test_world with sceneId ${sceneId} again in 20 seconds for the result.`);
  const out = res.output;
  const qa = join(WORLDS_DIR, sceneId, 'qa');
  const images: { type: 'image'; data: string; mimeType: string }[] = [];
  const add = async (file: string) => { if (existsSync(join(qa, file))) images.push({ type: 'image', data: (await readFile(join(qa, file))).toString('base64'), mimeType: 'image/png' }); };
  await add('hero-768.png');
  if (views?.includes('orbit')) { await add('orbit-1.png'); await add('orbit-2.png'); }
  if (views?.includes('walk')) await add('walk.png');
  const next = out.pass
    ? `look at the hero screenshot against the brief (right place, right mood, not empty, every asked-for item visible). If it looks right, call publish_world with sceneId ${sceneId}; otherwise improve scene.json and build again.`
    : out.round >= MAX_ROUNDS
      ? `that was round ${out.round} of ${MAX_ROUNDS}: stop fixing and tell the user plainly which checks still fail and why.`
      : `round ${out.round} of ${MAX_ROUNDS}: fix scene.json as each failing check says (get_guide("fixing-tests") if unsure) and call build_world again.`;
  return reply(`${out.text}\n(test round ${out.round}, ${(out.durationMs / 1000).toFixed(0)} s)`, next, images);
});

export const publishWorldTool: Register = (server, ctx) => server.registerTool('publish_world', {
  title: 'Publish the world',
  description: 'Publish a scene whose last test passed. Returns worldUrl (the same live link, now the walkable world) and heroImageUrl. Refused unless the last test_world passed.',
  inputSchema: z.object({ sceneId: SceneId }),
}, async ({ sceneId }) => {
  const row = await ownScene(ctx, sceneId);
  if (!row) return fail(`no scene ${sceneId} on your key`, 'check the sceneId (get_scene).');
  if (!row.last_test_passed) return fail('the last test did not pass (or the world was rebuilt since)', `call test_world with sceneId ${sceneId} and fix what fails first.`);
  await db().query("UPDATE scenes SET status = 'published', published_at = COALESCE(published_at, now()), updated_at = now() WHERE id = $1", [sceneId]);
  const url = worldUrl(ctx, sceneId);
  return reply(`Published.\nworldUrl: ${url}\nheroImageUrl: ${url}hero.png`, 'reply to the user with the world link and the hero image link; anyone can open it, on a phone too.');
});

export const getSceneTool: Register = (server, ctx) => server.registerTool('get_scene', {
  title: 'Where a scene stands',
  description: 'Everything about a scene, so a user can resume in a new chat: the brief, the last scene.json, the last build and test results, and the next step.',
  inputSchema: z.object({ sceneId: SceneId }),
  annotations: READ_ONLY,
}, async ({ sceneId }) => {
  const row = await ownScene(ctx, sceneId);
  if (!row) return fail(`no scene ${sceneId} on your key`, 'ask the user for the right scene id (it starts with scn_).');
  const failed = row.last_report ? Object.entries(row.last_report.checks).filter(([, c]) => !c.pass).map(([k, c]) => `${k}: ${c.detail}`) : [];
  const text = [
    `Scene ${sceneId} "${row.brief.title}": status ${row.status}, test rounds ${row.rounds}${row.published_at ? ', published' : ''}.`,
    `Live link: ${worldUrl(ctx, sceneId)}`,
    `Brief:\n${JSON.stringify(row.brief)}`,
    row.scene ? `Last scene.json:\n${JSON.stringify(row.scene)}` : 'No scene.json yet.',
    row.last_build ? `Last build: ${row.last_build.ok ? 'ok' : 'failed'}.\n${row.last_build.text}` : '',
    row.last_report ? `Last test: ${row.last_report.pass ? 'passed' : `failed (${failed.join('; ')})`}.` : 'Not tested yet.',
  ].filter(Boolean).join('\n\n');
  const next = row.published_at ? 'the world is published; share the live link.'
    : row.last_test_passed ? `call publish_world with sceneId ${sceneId}.`
    : row.status === 'testing' ? `call test_world with sceneId ${sceneId} for the running test's result.`
    : row.status === 'building' ? `the build is still running; call get_scene for ${sceneId} again in 15 seconds.`
    : row.last_report ? (row.rounds >= MAX_ROUNDS ? 'three rounds are done: tell the user what still fails.' : 'fix scene.json for the failing checks and call build_world again.')
    : row.last_build?.ok ? `call test_world with sceneId ${sceneId}.`
    : row.scene ? 'fix scene.json as the last build said and call build_world again.'
    : `call get_guide("${row.brief.space === 'exterior' ? 'exterior-layout' : row.brief.space === 'building' ? 'multi-room-layout' : 'interior-layout'}") and list_assets with theme "${String(row.brief.theme)}", write scene.json, then build_world.`;
  return reply(text, next);
});
