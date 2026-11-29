// build_world: scene.json (+ canon.json) -> a self-contained world folder.
//   1. Validate scene.json (Zod). Unknown asset names fail with the closest catalogue matches.
//   2. layout.ts: resolve relations into positions; nudge overlaps apart.
//   3. cameras.ts: spawn, hero, two orbit views, one walk view.
//   4. Write the folder: runtime modules, scene.resolved.json, canon.json, copies of the models it uses.
//
// CLI (M1): node packages/compiler/build.ts examples/221b-masked-visitor [--out out/221b-masked-visitor]
import { mkdir, readFile, writeFile, copyFile, readdir, rm } from 'node:fs/promises';
import { join, dirname, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { Scene, ACCESSORIES, AGE_LIMITS } from '../schema/scene.ts';
import type { ResolvedScene } from '../schema/scene.ts';
import { Canon, canonChecks } from '../schema/canon.ts';
import { loadCatalog, closestAssets, ASSETS_DIR } from '../assets/search.ts';
import type { Catalog } from '../assets/search.ts';
import { layoutScene, geometryChecks, LayoutError, EYE_HEIGHT } from './layout.ts';
import type { GeometryCheck } from './layout.ts';
import { computeCameras } from './cameras.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNTIME_DIR = join(HERE, '..', 'runtime');
const BODY_PARTS = ['body', 'head', 'arms', 'legs'];
// canon words -> the accessory that shows them
const CLOTHING: [(typeof ACCESSORIES)[number], RegExp][] = [
  ['coat', /\b(frock[- ]?coat|coat|overcoat|greatcoat|jacket|ulster)\b/i],
  ['cloak', /\b(cloak|cape|mantle)\b/i],
  ['mask', /\b(mask|vizard|visor)\b/i],
  ['hat', /\b(hat|top hat|bonnet|cap|deerstalker)\b/i],
  ['glasses', /\b(glasses|spectacles|pince-nez|monocle)\b/i],
  ['cane', /\b(cane|walking[- ]stick)\b/i],
];
const CARRIED = /\b(carr(y|ies|ying)|hold(s|ing)?|in (his|her) hand)\b/i;
// a canon fact with one of these lets an animal's scale go past ±30% of its catalogue size (animalSize)
const SIZE_WORDS = /\b(huge|enormous|giant|immense|vast|large|big|great|massive|tiny|small|little|miniature)\b/i;

export interface BuildResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  checks: GeometryCheck[];
  outDir?: string;
  text: string;            // what build_world returns to Claude
}

function zodErrors(err: z.ZodError): string[] {
  return err.issues.map(i => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`);
}

export async function buildWorld(input: { scene: unknown; canon: unknown; outDir: string; catalog?: Catalog }): Promise<BuildResult> {
  const catalog = input.catalog ?? loadCatalog();
  const fail = (errors: string[], warnings: string[] = []): BuildResult => ({
    ok: false, errors, warnings, checks: [],
    text: `build_world failed. Fix these in scene.json and call build_world again:\n- ${errors.join('\n- ')}`,
  });

  // 1. validate
  const canonParsed = Canon.safeParse(input.canon);
  if (!canonParsed.success) return fail(zodErrors(canonParsed.error).map(e => `canon ${e}`));
  const canon = canonParsed.data;
  const parsed = Scene.safeParse(input.scene);
  if (!parsed.success) return fail(zodErrors(parsed.error));
  const scene = parsed.data;

  const errors: string[] = [];
  const warnings: string[] = [];
  const assetNames = new Set(catalog.assets.map(a => a.name));
  for (const o of scene.objects) {
    if (!assetNames.has(o.asset)) errors.push(`objects.${o.id}: unknown asset "${o.asset}". Closest: ${closestAssets(catalog, o.asset).join(', ')} (or call search_assets).`);
  }
  const bodyNames = catalog.bodies.map(b => b.name);
  const sizedFromCanon = new Set<string>();
  for (const c of scene.characters) {
    const body = catalog.bodies.find(b => b.name === c.body)
      ?? catalog.bodies.find(b => b.aliases?.some(a => a.toLowerCase() === c.body.toLowerCase()));
    if (!body) { errors.push(`characters.${c.id}: body "${c.body}" isn't in the catalogue. Bodies: ${bodyNames.join(', ')}.`); continue; }
    c.body = body.name;
    // clips may be given short: "Idle" finds "DogArmature|Idle"
    const clip = body.clips.find(n => n === c.clip) ?? body.clips.find(n => n.split('|').pop() === c.clip);
    if (!clip) {
      const short = body.clips.map(n => n.split('|').pop()!);
      const near = short.filter(n => n.toLowerCase().includes(c.clip.toLowerCase().split(/[_\s]/)[0])).slice(0, 6);
      errors.push(`characters.${c.id}: clip "${c.clip}" isn't on ${c.body}. Try ${(near.length ? near : short.slice(0, 6)).join(', ')}.`);
    } else c.clip = clip;
    if (body.species === 'animal') {
      if (c.accessories.length) errors.push(`characters.${c.id}: animals take no accessories.`);
      if (c.ageGroup) errors.push(`characters.${c.id}: ageGroup is for people, not animals.`);
      for (const key of Object.keys(c.tints)) if (key !== 'body') errors.push(`characters.${c.id}.tints.${key}: an animal has one tint key, "body".`);
      const canonChar = canon.characters.find(x => `characters.${x.id}` === c.canonRef);
      const sized = !!canonChar?.facts.some(f => SIZE_WORDS.test(f.fact));
      if (sized) sizedFromCanon.add(c.id);
      if (!sized && Math.abs(c.scale - 1) > 0.3) {
        errors.push(`characters.${c.id}: scale ${c.scale} makes the ${body.name} ${Math.round(c.scale * 100)}% of its real size; keep 0.7–1.3, or cite a canon fact that says it's big or small.`);
      }
      continue;
    }
    // people: the age group's height times scale must stay inside the group's range
    const ag = c.ageGroup ?? 'adult';
    const base = body.ageGroups?.[ag]?.height ?? body.height;
    const [lo, hi] = AGE_LIMITS[ag].height;
    if (base * c.scale < lo - 1e-6 || base * c.scale > hi + 1e-6) {
      errors.push(`characters.${c.id}: ${ag} at scale ${c.scale} is ${(base * c.scale).toFixed(2)} m; ${ag}s are ${lo}–${hi} m, so use scale ${(lo / base).toFixed(2)}–${(hi / base).toFixed(2)}.`);
    }
    const canonChar = canon.characters.find(x => `characters.${x.id}` === c.canonRef);
    if (canonChar && canonChar.ageGroup !== ag) warnings.push(`${c.id}: the canon says ${canonChar.ageGroup}, scene.json says ${ag}.`);
    for (const key of Object.keys(c.tints)) {
      if (!BODY_PARTS.includes(key) && !c.accessories.includes(key as (typeof ACCESSORIES)[number])) {
        errors.push(`characters.${c.id}.tints.${key}: tint keys are body parts (${BODY_PARTS.join(', ')}) or this character's accessories (${c.accessories.join(', ') || 'none'}).`);
      }
    }
  }
  // canonRefs must point at the canon; canon's key props and mustShow items should be in the scene
  const canonIds = { props: new Set(canon.props.map(p => p.id)), characters: new Set(canon.characters.map(c => c.id)) };
  for (const item of [...scene.objects, ...scene.characters]) {
    if (!item.canonRef) continue;
    const [kind, id] = item.canonRef.split('.') as ['props' | 'characters', string];
    if (!canonIds[kind].has(id)) errors.push(`${item.id}.canonRef: "${item.canonRef}" isn't in the saved canon (${kind}: ${[...canonIds[kind]].join(', ') || 'none'}).`);
  }
  // clothing the canon puts on a character should be on the figure too, or the card and the figure disagree
  for (const ch of canon.characters) {
    const sc = scene.characters.find(c => c.canonRef === `characters.${ch.id}`);
    if (!sc) continue;
    for (const f of ch.facts) {
      if (CARRIED.test(f.fact)) continue;                       // "carries a hat in his hand" is not worn
      for (const [acc, re] of CLOTHING) {
        if (re.test(f.fact) && !sc.accessories.includes(acc)) {
          warnings.push(`${ch.name}: the canon says "${f.fact}" but ${sc.id} has no "${acc}" accessory; add it (and a tints.${acc} colour) so the figure matches the card.`);
        }
      }
    }
  }
  for (const check of canonChecks(canon)) {
    if (check.item === undefined) {
      if (!scene.objects.some(o => o.canonRef === check.canonRef)) warnings.push(`The canon's key prop "${check.label}" has no object with canonRef "${check.canonRef}"; test_world will fail ${check.check}.`);
    } else {
      const ch = scene.characters.find(c => c.canonRef === check.canonRef);
      if (!ch) warnings.push(`No character has canonRef "${check.canonRef}"; test_world will fail ${check.check}.`);
      else if (!ch.accessories.includes(check.item as (typeof ACCESSORIES)[number])) warnings.push(`${ch.id} must show "${check.item}" but it isn't in accessories (${ACCESSORIES.join(', ')}); test_world will fail ${check.check}.`);
    }
  }
  if (errors.length) return fail(errors, warnings);

  // 2-3. layout and cameras
  let layout: ReturnType<typeof layoutScene>;
  try {
    layout = layoutScene(scene, catalog, { sizedFromCanon });
  } catch (err) {
    if (err instanceof LayoutError) return fail([err.message], warnings);
    throw err;
  }
  warnings.push(...layout.warnings);
  const size = scene.room.size as [number, number, number];
  // what the canon needs in the hero shot: objects for key props, and its characters
  const keyIds = [
    ...scene.objects.filter(o => o.canonRef && canon.props.some(p => p.key && `props.${p.id}` === o.canonRef)).map(o => o.id),
    // every character the canon names is a key character: they belong in the hero shot
    ...scene.characters.filter(c => c.canonRef && canon.characters.some(x => `characters.${x.id}` === c.canonRef)).map(c => c.id),
  ];
  const cams = computeCameras({ scene, size, objects: layout.objects, characters: layout.characters, openings: layout.openings, door: layout.door, keyIds });
  warnings.push(...cams.warnings);

  const resolved: ResolvedScene = {
    version: 1,
    room: { size, walls: scene.room.walls, floor: scene.room.floor, openings: layout.openings },
    objects: layout.objects,
    characters: layout.characters,
    lights: { preset: scene.lights.preset, sources: layout.lights },
    cameras: cams.cameras,
    door: layout.door,
    eyeHeight: EYE_HEIGHT,
  };
  const checks = geometryChecks(resolved);

  // 4. write the world folder
  const outDir = resolve(input.outDir);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(join(outDir, 'models'), { recursive: true });
  await copyDir(RUNTIME_DIR, outDir);
  await writeFile(join(outDir, 'scene.resolved.json'), JSON.stringify(resolved, null, 2) + '\n');
  await writeFile(join(outDir, 'canon.json'), JSON.stringify(canon, null, 2) + '\n');
  const models = new Set([...resolved.objects.map(o => o.file), ...resolved.characters.map(c => c.file)]);
  for (const file of models) await copyFile(join(ASSETS_DIR, file), join(outDir, 'models', basename(file)));

  const failed = checks.filter(c => !c.pass);
  const lines = [
    `Built ${resolved.objects.length} objects and ${resolved.characters.length} character(s) into the world.`,
    warnings.length ? `Layout warnings:\n- ${warnings.join('\n- ')}` : 'Layout warnings: none.',
    `Geometry checks:\n${checks.map(c => `- ${c.name}: ${c.pass ? 'ok' : 'FAIL'} (${c.detail})`).join('\n')}`,
    failed.length
      ? `Next: fix ${failed.map(c => c.name).join(', ')} in scene.json and call build_world again before testing.`
      : 'Next: call test_world.',
  ];
  return { ok: true, errors: [], warnings, checks, outDir, text: lines.join('\n\n') };
}

async function copyDir(from: string, to: string) {
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const src = join(from, entry.name), dst = join(to, entry.name);
    if (entry.isDirectory()) {
      await mkdir(dst, { recursive: true });
      await copyDir(src, dst);
    } else {
      await copyFile(src, dst);
    }
  }
}

// ---- CLI ----
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dir = args.find(a => !a.startsWith('--'));
  if (!dir) {
    console.error('usage: node packages/compiler/build.ts <example-dir with scene.json and canon.json> [--out <dir>]');
    process.exit(2);
  }
  const outIdx = args.indexOf('--out');
  const outDir = outIdx >= 0 ? args[outIdx + 1] : join('out', basename(resolve(dir)));
  const scene = JSON.parse(await readFile(join(dir, 'scene.json'), 'utf8'));
  const canon = JSON.parse(await readFile(join(dir, 'canon.json'), 'utf8'));
  const result = await buildWorld({ scene, canon, outDir });
  console.log(result.text);
  if (result.ok) console.log(`\nWorld folder: ${result.outDir}`);
  process.exit(result.ok ? 0 : 1);
}
