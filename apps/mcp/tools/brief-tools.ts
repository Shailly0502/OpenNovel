// get_guide and save_brief.
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { Brief, briefSummary } from '../../../packages/schema/brief.ts';
import { loadCatalog, namedThings } from '../../../packages/assets/search.ts';
import { db } from '../../../packages/storage/db.ts';
import { reply, fail, READ_ONLY, ownScene, worldUrl, SceneId } from './common.ts';
import type { Register } from './common.ts';

const GUIDES = resolve(import.meta.dirname, '..', '..', '..', 'guides');
export const TOPICS = ['workflow', 'brief', 'interior-layout', 'multi-room-layout', 'exterior-layout', 'style', 'fixing-tests'] as const;
const NEXT_AFTER_GUIDE: Record<(typeof TOPICS)[number], string> = {
  workflow: 'if the request is vague, ask the user 1–3 short questions; then get_guide("brief").',
  brief: 'write the brief and call save_brief.',
  'interior-layout': 'call list_assets with the brief\'s theme, write scene.json, then build_world.',
  'multi-room-layout': 'call list_assets with the brief\'s theme, write scene.json with a building, then build_world.',
  'exterior-layout': 'call list_assets with the brief\'s theme (category nature for trees and rocks), write scene.json with an exterior, then build_world.',
  style: 'pick finishes, light preset and accent tints in scene.json, then build_world.',
  'fixing-tests': 'edit scene.json as the failing checks say and call build_world again.',
};

export const getGuide: Register = server => server.registerTool('get_guide', {
  title: 'Get a handbook',
  description: 'The handbook for one step: "brief" before save_brief; "interior-layout" (one room) or "multi-room-layout" (connected rooms) before scene.json; "style" (finishes, light, tints) and "fixing-tests" when needed. "workflow" repeats the steps in more detail.',
  inputSchema: z.object({ topic: z.enum(TOPICS) }),
  annotations: READ_ONLY,
}, async ({ topic }) => reply(await readFile(join(GUIDES, `${topic}.md`), 'utf8'), NEXT_AFTER_GUIDE[topic]));

export const saveBrief: Register = (server, ctx) => server.registerTool('save_brief', {
  title: 'Save the brief',
  description: 'Validate and store the brief (format: get_guide("brief")). Returns sceneId and the live link (progress now, the world once published). Pass sceneId to save corrections to the same scene.',
  inputSchema: z.object({ brief: z.record(z.string(), z.unknown()), sceneId: SceneId.optional() }),
}, async ({ brief, sceneId }) => {
  const parsed = Brief.safeParse(brief);
  if (!parsed.success) {
    const errors = parsed.error.issues.slice(0, 15).map(i => `- ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
    return fail(`the brief doesn't validate:\n${errors}`, 'fix these fields and call save_brief again (get_guide("brief") has the format).');
  }
  const b = parsed.data;
  // A stand-in shows something in place of a missing model; it never leaves an asked-for thing out. And nothing
  // counts as missing while the catalogue has it.
  const catalog = loadCatalog();
  const dropped = b.items.filter(i => i.standIn && /\b(left out|leave (it|them) out|omit|omitted|skip|skipped|dropped|not shown|without)\b/i.test(i.standIn));
  if (dropped.length) return fail(`a stand-in can't leave something out: ${dropped.map(i => `"${i.id}" (${i.standIn})`).join('; ')}`,
    'search_assets for each thing (pen, spoon, mug rack…); if one is really missing, say what visible object stands in for it. Then save_brief again.');
  const checklist = b.items.filter(i => i.mustShow).map(i => ({ i, things: namedThings(catalog, i.what, b.theme) })).filter(x => x.things.length);
  const inCatalogue = b.items.filter(i => i.standIn).map(i => ({ i, hits: namedThings(catalog, i.what, b.theme).map(t => t.assets[0]) })).filter(x => x.hits.length);
  let id = sceneId;
  if (id) {
    const row = await ownScene(ctx, id);
    if (!row) return fail(`no scene ${id} on your key`, 'leave sceneId out to start a new scene.');
    if (row.published_at) return fail(`scene ${id} is already published`, 'leave sceneId out to start a new scene with this brief.');
    await db().query("UPDATE scenes SET brief = $2, status = 'brief', last_test_passed = false, updated_at = now() WHERE id = $1", [id, JSON.stringify(b)]);
    await db().query('DELETE FROM missing_assets WHERE scene_id = $1', [id]);
  } else {
    id = `scn_${randomBytes(4).toString('hex').slice(0, 5)}`;
    await db().query('INSERT INTO scenes (id, key_id, brief) VALUES ($1, $2, $3)', [id, ctx.keyId, JSON.stringify(b)]);
  }
  // every stand-in goes to the missing-assets log, so the catalogue grows where users ask
  for (const item of b.items.filter(i => i.standIn)) {
    await db().query('INSERT INTO missing_assets (scene_id, item, note) VALUES ($1, $2, $3)', [id, item.what, `stand-in: ${item.standIn}`]);
  }
  // an interaction a piece can't do, replaced by the nearest it can, is logged the same way
  for (const item of b.items.filter(i => i.interact?.instead)) {
    await db().query('INSERT INTO missing_assets (scene_id, item, note) VALUES ($1, $2, $3)', [id, item.what, `interaction stand-in (${item.interact!.type} asked): ${item.interact!.instead}`]);
  }
  // outdoor worlds are small sites for now: a village, town or other large area gets told so up front
  const tooLarge = b.space === 'exterior' && /(village|town|city|district|street|neighbou?rhood|island|campus|estate|hamlet)/i.test(`${b.place.type} ${b.title}`)
    ? `
Note: villages and larger areas aren't supported yet; outdoor worlds are small sites with at most one building (a temple and its grounds, a house and its garden, a churchyard, a courtyard). Tell the user, and offer the small site that fits; save_brief again with it (same sceneId).` : '';
  const inferred = b.items.filter(i => i.source === 'inferred').map(i => `${i.what} (${i.why})`);
  const checks = checklist.length ? `\nChecked for each item (every one needs an object with that briefRef): ${checklist.map(x => `${x.i.id}: ${x.things.map(t => t.assets[0]).join(', ')}`).join('; ')}` : '';
  const haveIt = inCatalogue.length ? `\nThe catalogue has these, so no stand-in is needed for them: ${inCatalogue.map(x => `${x.i.id}: ${x.hits.join(', ')}`).join('; ')}` : '';
  return reply(`Saved. sceneId: ${id}\nLive link: ${worldUrl(ctx, id)} (shows progress until the world is published, then the world itself).\nSummary: ${briefSummary(b)}\nYour additions: ${inferred.join('; ') || 'none'}${checks}${haveIt}${tooLarge}`,
    `show the user the one-line summary and the live link, apply any corrections with save_brief (same sceneId), then get_guide("${b.space === 'building' ? 'multi-room-layout' : b.space === 'exterior' ? 'exterior-layout' : 'interior-layout'}") and list_assets with theme "${b.theme}".`);
});
