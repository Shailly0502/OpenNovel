// build_world: scene.json (+ the saved brief) -> a self-contained world folder.
//   1. Validate scene.json (Zod). Unknown asset names fail with the closest catalogue matches.
//   2. floorplan.ts (buildings): place the rooms from the room graph, cut the doors.
//      layout.ts: resolve relations into positions, room by room in each room's own frame; nudge overlaps apart.
//   3. cameras.ts: spawn, hero (scored for showing the brief's mustShow items), two orbit views, one walk view.
//   4. Write the folder: runtime modules, scene.resolved.json (with the theme palette), brief.json, and only
//      the models the world uses.
//
// CLI: node packages/compiler/build.ts <dir with brief.json and scene.json> [--out out/<name>]
import { mkdir, readFile, writeFile, copyFile, readdir, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join, dirname, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { Scene, defaultRoomSize } from '../schema/scene.ts';
import type { ResolvedScene, ResolvedRoom, ResolvedObject, ResolvedAnimal, ResolvedLight, ResolvedCamera, Palette, Vec3, Wall, PlanOpening, SceneObject } from '../schema/scene.ts';
import { Brief } from '../schema/brief.ts';
import type { Theme } from '../schema/brief.ts';
import { loadCatalog, closestAssets, offered, namedThings, ASSETS_DIR } from '../assets/search.ts';
import type { Catalog, CatalogAsset } from '../assets/search.ts';
import { buildParametric, checkParams } from '../assets/generate.ts';
import type { Part, Seat, ParamValues } from '../assets/generate.ts';
import { layoutScene, geometryChecks, resolveOpenings, LayoutError, EYE_HEIGHT } from './layout.ts';
import type { GeometryCheck, RoomScene, LayoutResult } from './layout.ts';
import { solveFloorplan } from './floorplan.ts';
import { computeCameras } from './cameras.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNTIME_DIR = join(HERE, '..', 'runtime');
// words in a brief item that let an animal's scale go past ±30% of its catalogue size (animalSize)
const SIZE_WORDS = /\b(huge|enormous|giant|immense|vast|large|big|great|massive|tiny|small|little|miniature)\b/i;

export interface BuildCheck { name: GeometryCheck['name'] | 'briefItems' | 'briefCounts'; pass: boolean; detail: string }

export interface BuildResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  checks: BuildCheck[];
  outDir?: string;
  text: string;            // what build_world returns to Claude
}

function zodErrors(err: z.ZodError): string[] {
  return err.issues.map(i => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`);
}

export function loadPalette(theme: Theme): Palette {
  const raw = JSON.parse(readFileSync(join(ASSETS_DIR, 'palettes', `${theme}.json`), 'utf8')) as Palette & { _about?: string };
  delete raw._about;
  return raw;
}

// seed: random choices (scattered props, small turns) are seeded by it and each item's id, so a scene always
// builds the same; the worker passes the sceneId
export async function buildWorld(input: { scene: unknown; brief: unknown; outDir: string; catalog?: Catalog; seed?: string }): Promise<BuildResult> {
  const catalog = input.catalog ?? loadCatalog();
  const fail = (errors: string[], warnings: string[] = []): BuildResult => ({
    ok: false, errors, warnings, checks: [],
    text: `build_world failed. Fix these in scene.json and call build_world again:\n- ${errors.join('\n- ')}`,
  });

  // 1. validate
  const warnings0: string[] = [];
  const briefParsed = Brief.safeParse(input.brief);
  if (!briefParsed.success) return fail(zodErrors(briefParsed.error).map(e => `brief ${e}`));
  const brief = briefParsed.data;
  if (brief.space === 'exterior') return fail([`brief.space is "exterior"; outdoor worlds come in phase 3. Build an interior or a building for now (save_brief).`]);
  const parsed = Scene.safeParse(input.scene);
  if (!parsed.success) return fail(zodErrors(parsed.error));
  const scene = parsed.data;
  if (brief.space === 'building' && !scene.building) warnings0.push('The brief says building but scene.json has one room; that works, but give it a `building` if the user asked for several rooms.');
  if (brief.space === 'interior' && scene.building) warnings0.push('The brief says interior but scene.json has a building; save the brief with space "building" so it matches.');

  const errors: string[] = [];
  const warnings: string[] = [...warnings0];
  const assetsByName = new Map(catalog.assets.map(a => [a.name, a]));
  const named = new Map<string, ParamValues>();                 // checked `params` per object
  for (const o of scene.objects) {
    const a = assetsByName.get(o.asset);
    if (!a) { errors.push(`objects.${o.id}: unknown asset "${o.asset}". Closest: ${closestAssets(catalog, o.asset).join(', ')} (or call search_assets).`); continue; }
    if (!offered(a, brief.theme)) warnings.push(`${o.id}: "${a.name}" isn't in the ${brief.theme} theme's set; it may look out of place.`);
    if (typeof o.seats === 'number' && !a.params?.includes('seats')) errors.push(`objects.${o.id}: "${a.name}" doesn't take seats (conference-table does).`);
    if (o.size !== undefined && !a.params?.includes('size')) errors.push(`objects.${o.id}: "${a.name}" doesn't take a size.`);
    if (a.mount !== undefined && !o.against) errors.push(`objects.${o.id}: "${a.name}" hangs on a wall; place it with against: <wall>.`);
    if (o.count !== undefined && o.against && !o.row && a.wallPiece !== 'opening') errors.push(`objects.${o.id}: count with against is only for windows; use row: <wall> with count for a line of ${a.name}.`);
    if (o.params) {
      if (!a.generator) errors.push(`objects.${o.id}: "${a.name}" takes no params.`);
      else {
        const p = checkParams(a.generator, o.params);
        errors.push(...p.errors.map(e => `objects.${o.id}: ${e}.`));
        warnings.push(...p.notes.map(n => `${o.id}: ${n}.`));
        named.set(o.id, p.values);
      }
    }
  }
  if (errors.length) return fail(errors, warnings);

  // Parametric models: built with the scene's seats / size / params; layout uses their real size, the runtime
  // their parts. Windows, curtains and blinds are built later, once their windows are known.
  const perObject = new Map<string, CatalogAsset & { seatAnchors?: Seat[]; parts?: Part[]; named?: ParamValues }>();
  for (const o of scene.objects) {
    const a = assetsByName.get(o.asset)!;
    if (!a.generator || a.wallPiece) continue;
    const g = buildParametric(a.generator, { seats: typeof o.seats === 'number' ? o.seats : undefined, size: o.size, named: named.get(o.id) });
    perObject.set(o.id, { ...a, size: g.size, seatAnchors: g.seats, parts: g.parts, named: named.get(o.id) });
  }

  // 2. the rooms: one, or a building's floor plan
  interface RoomJob { id: string; type: string; size: [number, number, number]; x: number; z: number; walls: string; floor: string; openings: PlanOpening[]; capacity?: number }
  let jobs: RoomJob[];
  let planConnections: ReturnType<typeof solveFloorplan>['connections'] = [];
  if (scene.room) {
    const r = scene.room;
    const [w, d] = r.size ? [r.size[0], r.size[2]] : defaultRoomSize(r.type ?? 'room', r.capacity);
    jobs = [{ id: 'room', type: r.type ?? 'room', size: r.size ?? [w, r.height ?? 3.0, d], x: 0, z: 0, walls: r.walls, floor: r.floor, openings: r.openings, capacity: r.capacity }];
  } else {
    const plan = solveFloorplan(scene.building!);
    if (plan.errors.length) return fail(plan.errors.map(e => `building: ${e}`), warnings);
    warnings.push(...plan.warnings);
    jobs = plan.rooms.map(r => ({ ...r, capacity: scene.building!.rooms.find(x => x.id === r.id)!.capacity }));
    planConnections = plan.connections;
  }
  const roomOfObject = new Map<string, string>([...scene.objects, ...scene.animals].map(t => [t.id, t.room ?? 'room']));
  if (scene.building) {
    // relations stay inside a room
    const sameRoom = (t: { id: string; room?: string }, ref: string | undefined, what: string) => {
      if (!ref || !roomOfObject.has(ref) || roomOfObject.get(ref) === t.room) return;
      errors.push(`${t.id} (in ${t.room}) is ${what} ${ref}, which is in ${roomOfObject.get(ref)}; relations work within a room.`);
    };
    for (const o of scene.objects) for (const k of ['leftOf', 'rightOf', 'near', 'on', 'around', 'at', 'facing'] as const) sameRoom(o, o[k] as string | undefined, k);
    for (const a of scene.animals) for (const k of ['at', 'near', 'facing'] as const) sameRoom(a, a[k], k);
    for (const [i, l] of scene.lights.sources.entries()) {
      const host = l.in ?? l.on;
      if (host && !l.room) l.room = roomOfObject.get(host);
      if (l.against && !l.room) errors.push(`lights.sources.${i}: in a building a wall light needs \`room\`.`);
    }
  }
  if (errors.length) return fail(errors, warnings);

  // Window openings that open, or that are a brief item ("open windows"), or interactive, become `window` objects,
  // so they get a frame, opening leaves, and something the brief check can see. Outside doors that are a brief item
  // or interactive become `door` objects the same way (a hinged leaf).
  for (const job of jobs) {
    job.openings = job.openings.flatMap(op => {
      if (op.kind === 'door' && !op.to && (op.briefRef || op.interact || op.open !== undefined)) {
        const id = `${scene.building ? `${job.id}-` : ''}door-${op.wall}`;
        scene.objects.push({
          id, asset: 'door', against: op.wall, ...(scene.building ? { room: job.id } : {}),
          ...(op.briefRef ? { briefRef: op.briefRef } : {}), ...(op.interact ? { interact: op.interact } : {}),
        } as SceneObject);
        named.set(id, { ...(op.open !== undefined ? { open: op.open } : {}), ...(op.width ? { width: op.width } : {}) });
        roomOfObject.set(id, job.id);
        return [];
      }
      if (op.kind !== 'window' || (op.open === undefined && !op.briefRef && !op.interact)) return [op];
      if (op.full) {
        errors.push(`${scene.building ? `rooms.${job.id}` : 'room'}.openings: a full window wall can't open or be a brief item; use "count" windows instead (or the window asset).`);
        return [op];
      }
      const n = op.count ?? 1;
      for (let k = 1; k <= n; k++) {
        const id = `${scene.building ? `${job.id}-` : ''}window-${op.wall}-${k}`;
        scene.objects.push({
          id, asset: 'window', against: op.wall, ...(scene.building ? { room: job.id } : {}),
          ...(op.briefRef ? { briefRef: op.briefRef } : {}), ...(op.interact ? { interact: op.interact } : {}),
        } as SceneObject);
        named.set(id, { ...(op.open !== undefined ? { open: op.open } : {}), ...(op.width ? { width: op.width } : {}) });
        roomOfObject.set(id, job.id);
      }
      return [];
    });
  }
  if (errors.length) return fail(errors, warnings);

  // around / row / grid (and windows with against + count): expand into numbered copies (<id>-1 … <id>-n) before
  // anything counts them.
  const copies = new Map<string, { index: number; of: number; spacing: number }>();
  scene.objects = scene.objects.flatMap(o => {
    if (o.against && o.count !== undefined) {            // a row of windows
      const { count: _c, ...rest } = o;
      return Array.from({ length: o.count }, (_, i) => {
        const id = `${o.id}-${i + 1}`;
        if (named.has(o.id)) named.set(id, named.get(o.id)!);
        roomOfObject.set(id, o.room ?? 'room');
        return { ...rest, id };
      });
    }
    if (o.on && (o.count !== undefined || o.arrangement === 'atSeats')) {   // small things on a surface
      const chairs = scene.objects.filter(x => x.around === o.on).reduce((n, x) => n + (x.count ?? 4), 0);
      const seatsThere = perObject.get(o.on)?.seatAnchors?.length ?? (chairs || 4);
      const n = o.count ?? (Array.isArray(o.seats) ? o.seats.length : seatsThere);
      const { count: _c, ...rest } = o;
      return Array.from({ length: n }, (_, i) => {
        const id = `${o.id}-${i + 1}`;
        copies.set(id, { index: i, of: n, spacing: 0 });
        if (perObject.has(o.id)) perObject.set(id, perObject.get(o.id)!);
        if (named.has(o.id)) named.set(id, named.get(o.id)!);
        roomOfObject.set(id, o.room ?? 'room');
        return { ...rest, id };
      });
    }
    if (o.around === undefined && o.row === undefined && o.grid === undefined) return [o];
    const parentSeats = o.around ? perObject.get(o.around)?.seatAnchors?.length : undefined;
    const capacity = jobs.find(j => j.id === (o.room ?? 'room'))?.capacity;
    if (o.grid && o.grid.count === undefined && capacity === undefined) errors.push(`objects.${o.id}: give grid.count, or the room a capacity.`);
    const n = o.grid ? o.grid.count ?? capacity ?? 1 : o.count ?? parentSeats ?? 4;
    if (o.around && parentSeats !== undefined && n > parentSeats) {
      errors.push(`objects.${o.id}: ${n} around ${o.around}, but it seats ${parentSeats}; give ${o.around} seats: ${n}.`);
    }
    return Array.from({ length: n }, (_, i) => {
      const { count: _c, spacing: _s, ...rest } = o;
      const id = `${o.id}-${i + 1}`;
      copies.set(id, { index: i, of: n, spacing: o.spacing ?? 0.1 });
      if (perObject.has(o.id)) perObject.set(id, perObject.get(o.id)!);
      roomOfObject.set(id, o.room ?? 'room');
      return { ...rest, id };
    });
  });
  if (errors.length) return fail(errors, warnings);

  // Wall pieces. A `window` object is a window: its hole goes into the room's openings (spread along the wall
  // with the others) and the object draws its frame and leaves there. Curtains and blinds hang over the windows
  // of the wall they're against, one copy per window (<id>-1 … <id>-n when there are several), sized to it.
  const fixed = new Map<string, Map<string, { wall: Wall; center: number; y: number; covers?: boolean }>>();   // per room
  const pieceOf = (o: SceneObject) => assetsByName.get(o.asset)?.wallPiece;
  for (const o of scene.objects.filter(x => pieceOf(x) === 'opening')) {
    const job = jobs.find(j => j.id === (o.room ?? 'room'))!;
    const a = assetsByName.get(o.asset)!;
    const filled = buildParametric(a.generator!, { named: named.get(o.id) });
    if (a.openingKind === 'door') {
      const v = { width: 0.9, height: 2.1, ...named.get(o.id) } as Record<string, number>;
      job.openings.push({ wall: o.against!, kind: 'door', count: 1, width: v.width, height: v.height, piece: o.id });
    } else {
      const v = { width: 1.2, height: 1.5, sill: 0.9, ...named.get(o.id) } as Record<string, number>;
      job.openings.push({ wall: o.against!, kind: 'window', count: 1, width: Math.min(filled.size[0] - 0.1, v.width), sill: v.sill, height: v.height, piece: o.id });
    }
  }
  const windowsOf = new Map<string, ReturnType<typeof resolveOpenings>>();
  const piecesOf = new Map<string, ReturnType<typeof resolveOpenings>>();
  for (const job of jobs) {
    const all = resolveOpenings({ room: { size: job.size, openings: job.openings } } as RoomScene);
    windowsOf.set(job.id, all.filter(op => op.kind === 'window'));
    piecesOf.set(job.id, all.filter(op => op.piece));
  }
  const renamed = new Map<string, string>();
  scene.objects = scene.objects.flatMap(o => {
    const kind = pieceOf(o);
    if (!kind) return [o];
    const job = jobs.find(j => j.id === (o.room ?? 'room'))!;
    const H = job.size[1];
    const all = windowsOf.get(job.id)!;
    const roomFixed = fixed.get(job.id) ?? new Map();
    fixed.set(job.id, roomFixed);
    if (kind === 'opening') {
      const op = piecesOf.get(job.id)!.find(w => w.piece === o.id)!;
      const a = assetsByName.get(o.asset)!;
      const p = { ...named.get(o.id), width: op.width, height: op.height };
      const g = buildParametric(a.generator!, { named: p });
      perObject.set(o.id, { ...a, size: g.size, parts: g.parts, named: p });
      roomFixed.set(o.id, { wall: op.wall, center: op.center, y: op.bottom });
      return [o];
    }
    // curtains / blinds: the windows of their wall, else of the room's wall with the most windows
    let wall = o.against!;
    let list = all.filter(w => w.wall === wall).sort((a, b) => a.center - b.center);
    if (!list.length) {
      const best = (['north', 'south', 'east', 'west'] as Wall[]).map(w => ({ w, n: all.filter(x => x.wall === w).length })).sort((a, b) => b.n - a.n)[0];
      if (!best.n) { errors.push(`objects.${o.id}: ${o.asset} hang over windows, and ${scene.building ? `room ${job.id}` : 'the room'} has none; add windows (openings: [{ "wall": …, "kind": "window", "count": … }]).`); return [o]; }
      warnings.push(`${o.id}: the ${wall} wall has no windows, so the ${o.asset} hang on the ${best.w} wall's windows.`);
      wall = best.w;
      list = all.filter(w => w.wall === wall).sort((a, b) => a.center - b.center);
    }
    const ids = list.length > 1 ? list.map((_, i) => `${o.id}-${i + 1}`) : [o.id];
    if (list.length > 1) renamed.set(o.id, ids[0]);
    return list.map((w, i) => {
      const given = named.get(o.id) ?? {};
      const top = w.bottom + w.height;
      let p: ParamValues, y: number;
      if (o.asset === 'curtains') {
        // rod 15 cm above the window (under the ceiling); fabric to just above the floor unless a drop is given;
        // wide enough to clear the glass when open
        const rod = Math.min(H - 0.06, top + 0.15);
        const drop = typeof given.drop === 'number' ? Math.min(given.drop, rod - 0.05) : rod - 0.07;
        p = { ...given, width: typeof given.width === 'number' ? given.width : w.width + (w.width > 4 ? 0 : 0.5), drop };
        y = rod - 0.05 - drop;
      } else {
        // blinds: just above the window, covering it and a little more
        const head = Math.min(H - 0.03, top + 0.1);
        const drop = typeof given.drop === 'number' ? Math.min(given.drop, head - 0.05) : w.height + 0.12;
        p = { ...given, width: typeof given.width === 'number' ? given.width : w.width + 0.1, drop };
        y = head - drop;
      }
      const g = buildParametric(o.asset, { named: p });
      perObject.set(ids[i], { ...assetsByName.get(o.asset)!, size: g.size, parts: g.parts, named: p });
      roomFixed.set(ids[i], { wall, center: w.center, y: Math.max(0, y), covers: true });
      roomOfObject.set(ids[i], job.id);
      return { ...o, id: ids[i], against: wall };
    });
  });
  if (errors.length) return fail(errors, warnings);
  // anything that pointed at curtains or blinds that became copies points at the first copy
  if (renamed.size) {
    const fix = (v: unknown) => (typeof v === 'string' && renamed.has(v) ? renamed.get(v)! : v);
    for (const o of scene.objects) for (const k of ['leftOf', 'rightOf', 'near', 'on', 'at', 'facing'] as const) (o as Record<string, unknown>)[k] = fix(o[k]);
    for (const k of ['along', 'behind', 'from', 'lookAt'] as const) (scene.hero as Record<string, unknown>)[k] = fix(scene.hero[k]);
  }
  const sizedFromBrief = new Set<string>();
  const itemById = new Map(brief.items.map(i => [i.id, i]));
  for (const c of scene.animals) {
    const spec = catalog.animals.find(b => b.name === c.animal) ?? catalog.animals.find(b => b.aliases.some(a => a.toLowerCase() === c.animal.toLowerCase()));
    if (!spec) { errors.push(`animals.${c.id}: "${c.animal}" isn't in the catalogue. Animals: ${catalog.animals.map(b => b.name).join(', ')}.`); continue; }
    c.animal = spec.name;
    // clips may be given short ("Idle" finds "DogArmature|Idle"); none given means the idle pose
    const short = (n: string) => n.split('|').pop()!;
    const clip = c.clip
      ? spec.clips.find(n => n === c.clip) ?? spec.clips.find(n => short(n) === c.clip)
      : spec.clips.find(n => /idle/i.test(short(n))) ?? spec.clips[0];
    if (!clip) {
      const names = spec.clips.map(short);
      const near = names.filter(n => n.toLowerCase().includes(c.clip!.toLowerCase().split(/[_\s]/)[0])).slice(0, 6);
      errors.push(`animals.${c.id}: clip "${c.clip}" isn't on ${spec.name}. Try ${(near.length ? near : names.slice(0, 6)).join(', ')}.`);
    } else c.clip = clip;
    const item = c.briefRef ? itemById.get(c.briefRef) : undefined;
    const sized = !!item && SIZE_WORDS.test(item.what);
    if (sized) sizedFromBrief.add(c.id);
    if (!sized && Math.abs(c.scale - 1) > 0.3) {
      errors.push(`animals.${c.id}: scale ${c.scale} makes the ${spec.name} ${Math.round(c.scale * 100)}% of its real size; keep 0.7–1.3, or point briefRef at a brief item that says it's big or small.`);
    }
  }

  // briefRefs point at brief items or counts; every mustShow item and every count is covered
  const countKeys = new Set(Object.keys(brief.counts));
  const things = [...scene.objects, ...scene.animals];
  const briefRooms = (scene.building?.rooms ?? []).filter(r => r.briefRef);
  for (const r of briefRooms) if (!itemById.has(r.briefRef!)) errors.push(`rooms.${r.id}.briefRef: "${r.briefRef}" isn't a brief item (${[...itemById.keys()].join(', ')}).`);
  for (const t of things) {
    if (t.briefRef && !itemById.has(t.briefRef) && !countKeys.has(t.briefRef)) {
      errors.push(`${t.id}.briefRef: "${t.briefRef}" isn't a brief item or count (items: ${[...itemById.keys()].join(', ')}${countKeys.size ? `; counts: ${[...countKeys].join(', ')}` : ''}).`);
    }
  }
  // Interactivity only where the user asked for it (a brief item with interact), and only what the piece can do.
  for (const o of scene.objects.filter(x => x.interact)) {
    const item = o.briefRef ? itemById.get(o.briefRef) : undefined, a = assetsByName.get(o.asset)!;
    if (!item?.interact) errors.push(`${o.id}.interact: only things the user asked to be interactive get it; nothing is interactive by default (the brief item "${o.briefRef ?? '?'}" has no interact).`);
    else if (!a.interactions?.includes(o.interact!.type)) {
      errors.push(`${o.id}.interact: ${a.name} can't ${o.interact!.type}${a.interactions?.length ? ` (it can: ${a.interactions.join(', ')}); use the nearest one and say so in the brief item's interact.instead` : '; use a piece that can (list_assets shows interactions)'}.`);
    }
  }
  for (const item of brief.items.filter(i => i.interact)) {
    if (!scene.objects.some(o => o.briefRef === item.id && o.interact)) warnings.push(`the user asked for "${item.id}" to be interactive, but no object with that briefRef has interact.`);
  }
  if (errors.length) return fail(errors, warnings);

  const checks: BuildCheck[] = [];
  const missingItems = brief.items.filter(i => i.mustShow && !things.some(t => t.briefRef === i.id) && !briefRooms.some(r => r.briefRef === i.id));
  // every catalogue thing a mustShow item names must be there, not just something for the item: "laptops, notepads
  // and pens" needs a pen among the objects with that briefRef
  const mustShowParts: Record<string, { thing: string; ids: string[] }[]> = {};
  const partProblems: string[] = [];
  for (const item of brief.items.filter(i => i.mustShow)) {
    const mine = things.filter(t => t.briefRef === item.id);
    const parts = namedThings(catalog, item.what, brief.theme).map(n => ({ thing: n.thing, ids: mine.filter(t => 'asset' in t && n.assets.includes(t.asset)).map(t => t.id), assets: n.assets }));
    if (!mine.length) continue;
    mustShowParts[item.id] = parts.map(({ thing, ids }) => ({ thing, ids }));
    for (const p of parts.filter(x => !x.ids.length)) partProblems.push(`"${item.id}" asks for ${p.thing}, but nothing with briefRef "${item.id}" is one (use ${p.assets.slice(0, 3).join(' or ')})`);
  }
  checks.push({
    name: 'briefItems', pass: missingItems.length === 0 && partProblems.length === 0,
    detail: missingItems.length || partProblems.length ? [...missingItems.map(i => `nothing has briefRef "${i.id}" (${i.what})`), ...partProblems].join('; ') : 'every mustShow item and everything it names has an object',
  });
  const countProblems = Object.entries(brief.counts).map(([key, want]) => {
    const got = things.filter(t => t.briefRef === key).length;
    return got === want ? null : `${key}: ${got} in scene.json, the brief says ${want}`;
  }).filter(Boolean) as string[];
  if (countKeys.size) checks.push({ name: 'briefCounts', pass: countProblems.length === 0, detail: countProblems.join('; ') || 'every count matches the brief' });

  // 3. layout, room by room in each room's own frame, then moved into place
  const subScene = (job: RoomJob): RoomScene => ({
    ...scene, building: undefined,
    room: { size: job.size, walls: job.walls as RoomScene['room']['walls'], floor: job.floor as RoomScene['room']['floor'], openings: job.openings },
    objects: scene.objects.filter(o => (o.room ?? 'room') === job.id),
    animals: scene.animals.filter(a => (a.room ?? 'room') === job.id),
    lights: { preset: scene.lights.preset, sources: scene.lights.sources.filter(l => (l.room ?? (l.kind === 'ceiling-panels' ? job.id : 'room')) === job.id) },
  });
  const laid = new Map<string, LayoutResult>();
  const fixes: string[] = [];
  for (const job of jobs) {
    try {
      const L = layoutScene(subScene(job), catalog, { sizedFromBrief, perObject, copies, roomId: job.id, capacity: job.capacity, fixed: fixed.get(job.id), seed: input.seed ?? brief.title });
      laid.set(job.id, L);
      warnings.push(...L.warnings.map(w => (scene.building ? `${job.id}: ${w}` : w)));
      fixes.push(...L.fixes.map(w => (scene.building ? `${job.id}: ${w}` : w)));
    } catch (err) {
      if (err instanceof LayoutError) return fail([scene.building ? `${job.id}: ${err.message}` : err.message], warnings);
      throw err;
    }
  }
  // fast geometry checks per room (own frame), merged
  const perRoom = jobs.map(job => ({ job, checks: geometryChecks({ size: job.size, objects: laid.get(job.id)!.objects, animals: laid.get(job.id)!.animals, openings: laid.get(job.id)!.openings }) }));
  for (const name of ['floating', 'overlapping', 'blockedPath', 'floorSpace'] as GeometryCheck['name'][]) {
    const results = perRoom.map(r => ({ job: r.job, c: r.checks.find(c => c.name === name)! }));
    const bad = results.filter(r => !r.c.pass);
    const detail = scene.building
      ? (bad.length ? bad : results).map(r => `${r.job.id}: ${r.c.detail}`).join('; ')
      : results[0].c.detail;
    checks.push({ name, pass: bad.length === 0, detail });
  }

  const shift = (v: Vec3, job: RoomJob): Vec3 => [Math.round((v[0] + job.x) * 1e4) / 1e4, v[1], Math.round((v[2] + job.z) * 1e4) / 1e4];
  const objects: ResolvedObject[] = [], animals: ResolvedAnimal[] = [], lights: ResolvedLight[] = [];
  for (const job of jobs) {
    const L = laid.get(job.id)!;
    objects.push(...L.objects.map(o => ({ ...o, position: shift(o.position, job) })));
    animals.push(...L.animals.map(a => ({ ...a, position: shift(a.position, job) })));
    lights.push(...L.lights.map(l => ({ ...l, position: shift(l.position, job), ...(l.panels ? { panels: l.panels.map(p => shift(p, job)) } : {}) })));
  }
  // interactive things carry what the browser needs: the interaction, and for our parametric pieces the generator
  // and settings, so runtime/interact.js can rebuild them as they open and close
  const sceneObject = new Map(scene.objects.map(o => [o.id, o]));
  for (const ro of objects) {
    const so = sceneObject.get(ro.id);
    if (!so?.interact) continue;
    ro.interact = so.interact;
    const po = perObject.get(ro.id);
    if (po?.generator) { ro.generator = po.generator; ro.params = { ...(po.named ?? {}) }; }
  }
  const rooms: ResolvedRoom[] = jobs.map(job => ({
    id: job.id, type: job.type, position: [job.x, 0, job.z], size: job.size,
    walls: job.walls as ResolvedRoom['walls'], floor: job.floor as ResolvedRoom['floor'], openings: laid.get(job.id)!.openings,
    ...(briefRooms.find(r => r.id === job.id) ? { briefRef: briefRooms.find(r => r.id === job.id)!.briefRef } : {}),
  }));

  // 4. cameras: the hero (and orbit-1) in the hero room, spawn and walk at the outside door
  const mustShow: Record<string, string[]> = {};
  for (const item of brief.items.filter(i => i.mustShow)) mustShow[item.id] = things.filter(t => t.briefRef === item.id).map(t => t.id);
  const entrance = jobs.find(j => j.openings.some(o => o.kind === 'door' && !o.to)) ?? jobs[0];
  const heroRef = scene.hero.along ?? scene.hero.behind ?? (scene.hero.from && roomOfObject.has(scene.hero.from) ? scene.hero.from : undefined) ?? scene.hero.lookAt;
  const heroJob = jobs.find(j => j.id === (scene.hero.room ?? roomOfObject.get(heroRef) ?? entrance.id)) ?? entrance;
  const camsFor = (job: RoomJob, hero: RoomScene['hero']) => {
    const L = laid.get(job.id)!;
    const sub = { ...subScene(job), hero };
    const keyIds = Object.values(mustShow).flat().filter(id => roomOfObject.get(id) === job.id);
    const c = computeCameras({ scene: sub, size: job.size, objects: L.objects, animals: L.animals, openings: L.openings, door: L.door, keyIds });
    const out = Object.fromEntries(Object.entries(c.cameras).map(([k, cam]) => [k, { ...cam, position: shift(cam.position, job), target: shift(cam.target, job) }])) as Record<keyof typeof c.cameras, ResolvedCamera>;
    return { cameras: out, warnings: c.warnings };
  };
  const heroCams = camsFor(heroJob, scene.hero);
  warnings.push(...heroCams.warnings.map(w => (scene.building ? `${heroJob.id}: ${w}` : w)));
  const cameras = { ...heroCams.cameras };
  if (entrance.id !== heroJob.id) {
    const entryCams = camsFor(entrance, { from: 'door', lookAt: 'center', fov: 60 });
    cameras.spawn = entryCams.cameras.spawn;
    cameras.walk = entryCams.cameras.walk;
  }
  if (scene.building) {
    // orbit-2 for a building: a cutaway overview from above, ceilings hidden, so the whole plan reads
    const x0 = Math.min(...jobs.map(j => j.x - j.size[0] / 2)), x1 = Math.max(...jobs.map(j => j.x + j.size[0] / 2));
    const z0 = Math.min(...jobs.map(j => j.z - j.size[2] / 2)), z1 = Math.max(...jobs.map(j => j.z + j.size[2] / 2));
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, span = Math.max(x1 - x0, z1 - z0);
    const r4 = (n: number) => Math.round(n * 1e4) / 1e4;
    // nearly top-down (like a floor plan, north up), so walls don't hide what stands against them; tipped a
    // little to the south so walls and furniture still read in depth
    cameras['orbit-2'] = { position: [r4(cx), r4(scene.building.height + span * 1.3), r4(cz + (z1 - z0) * 0.12)], target: [r4(cx), 0, r4(cz)], fov: 55, cutaway: true };
  }
  const entranceDoor = laid.get(entrance.id)!.door;

  const resolved: ResolvedScene = {
    version: 3,
    style: { theme: brief.theme, palette: loadPalette(brief.theme) },
    outside: brief.outside ?? 'none',
    rooms,
    connections: planConnections.map(c => ({ from: c.from, to: c.to, via: c.via, position: [c.x, 0, c.z] as Vec3, width: c.width, axis: c.axis })),
    objects, animals,
    lights: { preset: scene.lights.preset, sources: lights },
    cameras,
    mustShow,
    mustShowParts,
    door: { position: shift(entranceDoor.position, entrance), wall: entranceDoor.wall as Wall, room: entrance.id },
    eyeHeight: EYE_HEIGHT,
  };

  // 4. write the world folder
  const outDir = resolve(input.outDir);
  await rm(outDir, { recursive: true, force: true });
  await mkdir(join(outDir, 'models'), { recursive: true });
  await copyDir(RUNTIME_DIR, outDir);
  // interactive pieces are rebuilt in the browser from the same generator code (types stripped, no bundler)
  if (objects.some(o => o.interact && o.generator)) {
    const src = await readFile(join(HERE, '..', 'assets', 'generate.ts'), 'utf8');
    // (node:module's stripper is marked experimental; its one-line warning would only clutter the worker's log)
    const warn = process.emitWarning;
    process.emitWarning = () => {};
    try { await writeFile(join(outDir, 'runtime', 'generate.js'), stripTypeScriptTypes(src)); } finally { process.emitWarning = warn; }
  }
  await writeFile(join(outDir, 'scene.resolved.json'), JSON.stringify(resolved, null, 2) + '\n');
  await writeFile(join(outDir, 'brief.json'), JSON.stringify(brief, null, 2) + '\n');
  const models = new Set([...resolved.objects.map(o => o.file), ...resolved.animals.map(c => c.file)]);
  models.delete('');                                    // parametric models have no file
  for (const file of models) await copyFile(join(ASSETS_DIR, file), join(outDir, 'models', basename(file)));

  // Short when all is well (what Claude reads every build): moves we made ourselves, notes, and only the failing
  // fast checks in full.
  const failed = checks.filter(c => !c.pass);
  const lines = [
    `Built ${resolved.rooms.length > 1 ? `${resolved.rooms.length} rooms (${resolved.rooms.map(r => `${r.id} ${r.size[0]}×${r.size[2]} m`).join(', ')}) with ` : ''}${resolved.objects.length} objects${resolved.animals.length ? ` and ${resolved.animals.length} animal(s)` : ''} in the ${brief.theme} style.`,
    ...(fixes.length ? [`Fixed automatically (scene.json needs no change for these):\n- ${fixes.join('\n- ')}`] : []),
    ...(warnings.length ? [`Notes:\n- ${warnings.join('\n- ')}`] : []),
    failed.length
      ? `Fast checks: ${checks.length - failed.length} of ${checks.length} ok; these FAIL:\n${failed.map(c => `- ${c.name}: ${c.detail}`).join('\n')}`
      : `Fast checks: all ${checks.length} ok (${checks.map(c => c.name).join(', ')}).`,
  ];
  return { ok: true, errors: [], warnings: [...fixes.map(f => `fixed: ${f}`), ...warnings], checks, outDir, text: lines.join('\n\n') };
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
    console.error('usage: node packages/compiler/build.ts <dir with brief.json and scene.json> [--out <dir>]');
    process.exit(2);
  }
  const outIdx = args.indexOf('--out');
  const outDir = outIdx >= 0 ? args[outIdx + 1] : join('out', basename(resolve(dir)));
  const scene = JSON.parse(await readFile(join(dir, 'scene.json'), 'utf8'));
  const brief = JSON.parse(await readFile(join(dir, 'brief.json'), 'utf8'));
  const result = await buildWorld({ scene, brief, outDir, seed: basename(resolve(dir)) });
  console.log(result.text);
  if (result.ok) console.log(`\nWorld folder: ${result.outDir}`);
  process.exit(result.ok ? 0 : 1);
}
