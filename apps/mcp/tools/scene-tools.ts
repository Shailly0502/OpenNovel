// save_canon, list_assets, search_assets, build_world, test_world, publish_world, get_scene.
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Canon } from '../../../packages/schema/canon.ts';
import { loadCatalog, listAssets, searchAssets } from '../../../packages/assets/search.ts';
import type { Category } from '../../../packages/assets/search.ts';
import { db, runJob, waitFor, QUEUES, WORLDS_DIR } from '../../../packages/storage/db.ts';
import type { BuildResult } from '../../../packages/compiler/build.ts';
import type { TestOutput } from '../../worker/jobs/test.ts';
import { takeBuild } from '../quota.ts';
import { reply, fail, READ_ONLY, ownScene, bookStatus, notReady, worldUrl } from './common.ts';
import type { Register } from './common.ts';

const SceneId = z.string().regex(/^scn_[a-z0-9]{5,}$/);
const WAIT_MS = 45_000;           // no tool call blocks longer than this
const MAX_ROUNDS = 3;
const MISSING = /\b(shown with|shown as|stand-in|placeholder|not shown|left out|omitted)\b/i;

export const saveCanon: Register = (server, ctx) => server.registerTool('save_canon', {
  title: 'Save the canon',
  description: 'Validate and store the scene canon: everything the room must contain, each fact with sources (paragraph IDs), inferred: true with a why, or source: "reader". Returns sceneId and the live link (progress now, the world once published). Pass sceneId to save corrections to the same scene.',
  inputSchema: z.object({ bookId: z.number().int().positive(), canon: z.record(z.string(), z.unknown()), sceneId: SceneId.optional() }),
}, async ({ bookId, canon, sceneId }) => {
  const status = await bookStatus(bookId);
  if (status !== 'ready') return notReady(bookId, status);
  const parsed = Canon.safeParse(canon);
  if (!parsed.success) {
    const errors = parsed.error.issues.slice(0, 15).map(i => `- ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
    return fail(`the canon doesn't validate:\n${errors}`, 'fix these fields and call save_canon again (get_guide("canon") has the schema).');
  }
  const c = parsed.data;
  if (c.scene.book !== `gutenberg-${bookId}`) return fail(`canon.scene.book is "${c.scene.book}" but bookId is ${bookId}`, `set canon.scene.book to "gutenberg-${bookId}" and call save_canon again.`);
  let id = sceneId;
  if (id) {
    if (!await ownScene(ctx, id)) return fail(`no scene ${id} on your key`, 'leave sceneId out to start a new scene.');
    await db().query("UPDATE scenes SET canon = $2, status = 'canon', last_test_passed = false, updated_at = now() WHERE id = $1", [id, JSON.stringify(c)]);
    await db().query('DELETE FROM missing_assets WHERE scene_id = $1', [id]);
  } else {
    id = `scn_${randomBytes(4).toString('hex').slice(0, 5)}`;
    await db().query('INSERT INTO scenes (id, key_id, book_id, canon) VALUES ($1, $2, $3, $4)', [id, ctx.keyId, bookId, JSON.stringify(c)]);
  }
  // stand-ins, placeholders and omissions the canon records go to the missing-assets log
  const facts = [...c.room.facts.map(f => ({ item: f.fact, why: f.why })), ...c.characters.flatMap(ch => ch.facts.map(f => ({ item: `${ch.name}: ${f.fact}`, why: f.why }))), ...c.props.map(p => ({ item: p.name, why: p.why }))];
  for (const f of facts.filter(f => MISSING.test(`${f.item} ${f.why ?? ''}`))) await db().query('INSERT INTO missing_assets (scene_id, item, note) VALUES ($1, $2, $3)', [id, f.item, f.why ?? null]);
  const fromBook = c.characters.flatMap(ch => ch.facts.filter(f => f.sources).map(f => f.fact)).slice(0, 5);
  const inferred = [...c.room.facts, ...c.characters.flatMap(ch => ch.facts)].filter(f => f.inferred).map(f => f.fact).slice(0, 5);
  return reply(`Saved. sceneId: ${id}\nLive link: ${worldUrl(ctx, id)} (shows progress until the world is published, then the world itself).\nFrom the book (sample): ${fromBook.join('; ') || '—'}\nInferred (sample): ${inferred.join('; ') || '—'}`,
    `show the user a short summary (from the book vs inferred) and the live link, apply any corrections with save_canon (same sceneId), then get_guide("room-layout") and list_assets.`);
});

export const listAssetsTool: Register = server => server.registerTool('list_assets', {
  title: 'List the asset catalogue',
  description: 'The whole catalogue, one compact line per model: name, category, real size in metres (w×h×d), main aliases; plus the bodies for people and animals. No images. Plan the room from this menu in one call.',
  inputSchema: z.object({ category: z.enum(['seating', 'table', 'storage', 'bed', 'lighting', 'decor', 'rug', 'fireplace', 'character', 'animal']).optional() }),
  annotations: READ_ONLY,
}, async ({ category }) => reply(listAssets(loadCatalog(), category as Category | undefined),
  'pick assets by name for scene.json (use a stand-in from the same category for anything missing and record it in the canon as inferred), then call build_world.'));

export const searchAssetsTool: Register = server => server.registerTool('search_assets', {
  title: 'Search the asset catalogue',
  description: 'Find models by name, alias or tag (typo-tolerant), e.g. "bureau", "settee", "hearthrug".',
  inputSchema: z.object({ query: z.string().min(2), preview: z.boolean().optional().describe('ask for a preview image (not available yet)') }),
  annotations: READ_ONLY,
}, async ({ query, preview }) => {
  const hits = searchAssets(loadCatalog(), query);
  const text = hits.length ? hits.map(h => `- ${h.name} (${h.category}, ${h.size.map(v => v.toFixed(2)).join('×')} m): ${h.aliases.slice(0, 4).join(', ')}`).join('\n') : `Nothing matches "${query}".`;
  return reply(text + (preview ? '\n(Preview images are not available yet.)' : ''), hits.length ? 'use the name in scene.json.' : 'try another word, list_assets with a category, or use a stand-in and record it as inferred.');
});

export const buildWorldTool: Register = (server, ctx) => server.registerTool('build_world', {
  title: 'Build the world',
  description: 'Turn scene.json into the 3D world for a saved scene. Returns layout warnings and fast geometry checks (floating, overlapping, blocked paths, floor space) as text, so most problems get fixed before test_world. Each call uses one build from the daily quota.',
  inputSchema: z.object({ sceneId: SceneId, scene: z.record(z.string(), z.unknown()).describe('scene.json: room, objects, characters, lights, hero (get_guide("room-layout"))') }),
}, async ({ sceneId, scene }) => {
  const row = await ownScene(ctx, sceneId);
  if (!row) return fail(`no scene ${sceneId} on your key`, 'call save_canon first, or get_scene with the right sceneId.');
  if (row.published_at) return fail(`scene ${sceneId} is already published`, 'start a new scene with save_canon to make changes.');
  const quota = await takeBuild(ctx.keyId);
  if (!quota.ok) return fail(`you have used all ${quota.limit} builds for today`, 'tell the user the daily build quota is used up; they can continue this scene tomorrow with get_scene.');
  const r = await runJob<BuildResult>(QUEUES.build, { sceneId, scene }, WAIT_MS);
  if (!r.done) return reply(`status: running. The build is taking longer than usual. retryAfterSeconds: 15`, `call get_scene for ${sceneId} in 15 seconds to see the result.`);
  const out = r.output;
  if (!out.ok) return reply(out.text, 'fix scene.json as the errors say and call build_world again.');
  const failed = out.checks.filter(c => !c.pass).map(c => c.name);
  return reply(`${out.text}\n\nBuilds today: ${quota.used} of ${quota.limit}.`, failed.length ? `fix ${failed.join(', ')} in scene.json and call build_world again before testing.` : `call test_world with sceneId ${sceneId}.`);
});

export const testWorldTool: Register = (server, ctx) => server.registerTool('test_world', {
  title: 'Test the world',
  description: 'Headless playtest of the built world: a pass/fail report of every self-test plus one hero screenshot (768 px wide) to look at against the canon. Waits up to 45 s; if still running it returns status running with retryAfterSeconds, and calling again with the same sceneId returns the finished result. views: ["orbit"] adds the two orbit screenshots.',
  inputSchema: z.object({ sceneId: SceneId, views: z.array(z.enum(['orbit', 'walk'])).optional() }),
}, async ({ sceneId, views }) => {
  const row = await ownScene(ctx, sceneId);
  if (!row) return fail(`no scene ${sceneId} on your key`, 'check the sceneId (get_scene).');
  if (!existsSync(join(WORLDS_DIR, sceneId, 'index.html'))) return fail('this scene has no built world yet', `call build_world with sceneId ${sceneId}.`);
  // a test already running for this scene: wait on it instead of starting another
  let res;
  if (row.status === 'testing' && row.test_job_id) res = await waitFor<TestOutput>(QUEUES.test, row.test_job_id, WAIT_MS);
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
    ? `look at the hero screenshot against the canon (right room, not too empty, right light). If it looks right, call publish_world with sceneId ${sceneId}; otherwise improve scene.json and build again.`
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
  return reply(`Published.\nworldUrl: ${url}\nheroImageUrl: ${url}hero.png`, 'reply to the user with the world link and the hero image link; they can open it on a phone and share it.');
});

export const getSceneTool: Register = (server, ctx) => server.registerTool('get_scene', {
  title: 'Where a scene stands',
  description: 'Everything about a scene, so a user can resume in a new chat: the canon, the last scene.json, the last build and test results, and the next step.',
  inputSchema: z.object({ sceneId: SceneId }),
  annotations: READ_ONLY,
}, async ({ sceneId }) => {
  const row = await ownScene(ctx, sceneId);
  if (!row) return fail(`no scene ${sceneId} on your key`, 'ask the user for the right scene id (it starts with scn_).');
  const failed = row.last_report ? Object.entries(row.last_report.checks).filter(([, c]) => !c.pass).map(([k, c]) => `${k}: ${c.detail}`) : [];
  const text = [
    `Scene ${sceneId} (book ${row.book_id}): status ${row.status}, test rounds ${row.rounds}${row.published_at ? ', published' : ''}.`,
    `Live link: ${worldUrl(ctx, sceneId)}`,
    `Canon:\n${JSON.stringify(row.canon)}`,
    row.scene ? `Last scene.json:\n${JSON.stringify(row.scene)}` : 'No scene.json yet.',
    row.last_build ? `Last build: ${row.last_build.ok ? 'ok' : 'failed'}.` : '',
    row.last_report ? `Last test: ${row.last_report.pass ? 'passed' : `failed (${failed.join('; ')})`}.` : 'Not tested yet.',
  ].filter(Boolean).join('\n\n');
  const next = row.published_at ? 'the world is published; share the live link.'
    : row.last_test_passed ? `call publish_world with sceneId ${sceneId}.`
    : row.status === 'testing' ? `call test_world with sceneId ${sceneId} for the running test's result.`
    : row.last_report ? (row.rounds >= MAX_ROUNDS ? 'three rounds are done: tell the user what still fails.' : 'fix scene.json for the failing checks and call build_world again.')
    : row.last_build?.ok ? `call test_world with sceneId ${sceneId}.`
    : row.scene ? 'fix scene.json as the last build said and call build_world again.'
    : 'call get_guide("room-layout") and list_assets, write scene.json, then build_world.';
  return reply(text, next);
});
