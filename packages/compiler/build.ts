// build_world: scene.json (+ the saved brief) -> a self-contained world folder.
//   1. Validate scene.json (Zod). Unknown asset names fail with the closest catalogue matches.
//   2. floorplan.ts (buildings): place the rooms from the room graph, cut the doors. Exteriors: the walkable area
//      is laid out as a room without walls (its edge stands where the walls would be); a building stands in it,
//      its outside from a building kit (shell.ts: kit pieces along the outline, roof, plinth, steps up to each
//      door), and paths cross it.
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
import { buildParametric, checkParams, PARAMETRIC } from '../assets/generate.ts';
import { loadKits } from '../assets/kits.ts';
import type { KitDef, RoofKind } from '../assets/kits.ts';
import { planShell, buildShell, platformRect, roofFitSizes, shiftPart } from './shell.ts';
import type { ShellResult, ShellRoom } from './shell.ts';
import type { Part, Seat, ParamValues } from '../assets/generate.ts';
import { layoutScene, geometryChecks, resolveOpenings, LayoutError, EYE_HEIGHT, insideArea } from './layout.ts';
import type { GeometryCheck, RoomScene, LayoutResult, OutdoorLayout } from './layout.ts';
import { WALL_T } from './floorplan.ts';
import { solveFloorplan } from './floorplan.ts';
import type { PlannedStair } from './floorplan.ts';
import { SLAB } from './stairs.ts';
import type { Rect as StairRect } from './stairs.ts';
import { computeCameras } from './cameras.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const RUNTIME_DIR = join(HERE, '..', 'runtime');
// words in a brief item that let an animal's scale go past ±30% of its catalogue size (animalSize)
const SIZE_WORDS = /\b(huge|enormous|giant|immense|vast|large|big|great|massive|tiny|small|little|miniature)\b/i;
const YARD_H = 10;            // an exterior's "ceiling": only the orbit cameras use it (they look down from near it)
const GATE_W = 2.0;           // the gate in the edge the visitor comes in by
const SITE_MARGIN = 2.0;      // clear ground between a building's platform and the edge it stands against
const WALLS4: Wall[] = ['north', 'south', 'east', 'west'];
const OUTWARD: Record<Wall, [number, number]> = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };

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
  const parsed = Scene.safeParse(input.scene);
  if (!parsed.success) return fail(zodErrors(parsed.error));
  const scene = parsed.data;
  const ext = scene.exterior;
  if (brief.space === 'exterior' && !ext) return fail(['the brief says exterior, so scene.json needs an `exterior` (walkable area, ground, edge, vista); see get_guide("exterior-layout").']);
  if (ext && brief.space !== 'exterior') warnings0.push(`scene.json is an exterior but the brief says ${brief.space}; save the brief with space "exterior" so it matches.`);
  const bld = ext ? scene.building : undefined;   // the building standing in an exterior
  const buildingId = bld?.id;
  const inside = scene.building && !ext;          // an interior building of several rooms (no outside)
  const multi = !!(scene.building || ext);        // objects carry a room (a building's rooms; an exterior's yard)
  if (ext) {
    // outside things stand in the yard; `entrance` is the gate, which layout knows as the yard's door
    const gate = <T extends string | undefined>(v: T) => (v === 'entrance' ? 'door' : v) as T;
    for (const o of scene.objects) { o.room ??= 'yard'; o.at = gate(o.at); o.facing = gate(o.facing); }
    for (const a of scene.animals) { a.room ??= 'yard'; a.at = gate(a.at); a.facing = gate(a.facing); }
    scene.hero.from = gate(scene.hero.from); scene.hero.lookAt = gate(scene.hero.lookAt);
    for (const p of ext.paths) { p.from = gate(p.from); p.to = gate(p.to); }
    // `along` an edge side is a row against it
    for (const o of scene.objects) if (o.along && (WALLS4 as string[]).includes(o.along)) { o.row = o.along as Wall; o.along = undefined; }
  }
  if (brief.space === 'building' && !scene.building && !ext) warnings0.push('The brief says building but scene.json has one room; that works, but give it a `building` if the user asked for several rooms.');
  if (brief.space === 'interior' && inside) warnings0.push('The brief says interior but scene.json has a building; save the brief with space "building" so it matches.');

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
  interface RoomJob { id: string; type: string; size: [number, number, number]; x: number; z: number; y?: number; level?: number; walls: string; floor: string; openings: PlanOpening[]; capacity?: number }
  let jobs: RoomJob[];
  let planConnections: ReturnType<typeof solveFloorplan>['connections'] = [];
  let planStairs: PlannedStair[] = [];
  // exteriors: the building's kit and options; its outside is built once its openings are known
  let site: { kit: KitDef; R: number; veranda: number; roof: RoofKind; roofs: Record<string, RoofKind | undefined>; H: number; ids: string[]; walls: string } | null = null;
  const pieces = catalog.kitPieces ?? {};
  const palette = loadPalette(brief.theme);
  const fixes0: string[] = [];
  if (ext) {
    const [W, D] = ext.walkable.size;
    jobs = [{ id: 'yard', type: 'yard', size: [W, YARD_H, D], x: 0, z: 0, walls: 'plain', floor: ext.ground, openings: [{ wall: ext.edge.entrance, kind: 'door', count: 1, width: GATE_W, center: 0 }] }];
    if (bld) {
      const kits = loadKits(), kit = kits.get(bld.kit!);
      if (!kit) return fail([`building.kit: there's no kit "${bld.kit}". Kits: ${[...kits.values()].map(k => `${k.id} (${k.about})`).join('; ')}.`], warnings);
      if (kit.pack && !Object.keys(pieces).some(k => k.startsWith(`${kit.pack}/`))) warnings.push(`the ${kit.name} kit's pieces aren't in the catalogue yet (npm run assets:pull); its walls are left plain.`);
      const H = bld.height ?? kit.defaults.height ?? 3.0;
      const R = bld.plinth?.height ?? kit.defaults.plinth?.height ?? 0.15;
      const veranda = bld.plinth?.veranda ?? kit.defaults.plinth?.veranda ?? 0;
      const roof = bld.roof ?? kit.roof.default;
      const roofErrors = [roof, ...bld.rooms.map(r => r.roof)].filter((k): k is RoofKind => !!k && !kit.roof.kinds.includes(k));
      if (roofErrors.length) return fail([`building.roof: the ${kit.name} kit has ${kit.roof.kinds.join(', ')} roofs (not ${[...new Set(roofErrors)].join(', ')}).`], warnings);
      if (kit.roof.over === 'platform' && bld.rooms.some(r => (r.level ?? 0) > 0)) return fail([`building.rooms: the ${kit.name} kit builds one-storey halls under one roof; leave out level (or use another kit).`], warnings);
      const wallsF = bld.walls ?? kit.defaults.walls ?? 'plain', floorF = bld.floor ?? kit.defaults.floor ?? 'wood';
      // a kit whose roofs come in fixed sizes: rooms snap to a size those roofs fit, so the kit's own roof is the
      // rule and a stretched or generated one the exception. A size the user gave (the room's briefRef is a user
      // item) never comes out smaller inside: it snaps up to the next fit, or keeps its size under a generated roof
      // if that adds more than 1 m. Other sizes snap to the nearest fit either way (a given one within 1 m: the
      // sizes come in 2 m steps, so only a size past the kit's range keeps its own).
      const fits = roofFitSizes(kit, pieces);
      const userItems = new Set(brief.items.filter(i => i.source === 'user').map(i => i.id));
      const sized = bld.rooms.map(r => {
        let [w, d] = r.size ?? defaultRoomSize(r.type, r.capacity);
        let roofOf = r.roof;
        if (fits && (r.roof ?? roof) === 'kit') {
          const userSize = !!r.size && !!r.briefRef && userItems.has(r.briefRef);
          const options = fits.flatMap(([fw, fd]) => [[fw, fd], [fd, fw]] as [number, number][]);
          let best: { w: number; d: number; e: number } | null = null;
          for (const [x, y] of options) {
            if (userSize && (x < w - 1e-3 || y < d - 1e-3)) continue;
            const e = Math.max(Math.abs(x - w), Math.abs(y - d));
            if (!best || e < best.e) best = { w: x, d: y, e };
          }
          const limit = r.size ? 1.0 + 1e-6 : Infinity;
          if (best && best.e <= 1e-3) { /* already fits */ }
          else if (best && best.e <= limit) { fixes0.push(`${r.id}: ${w} × ${d} m -> ${best.w} × ${best.d} m inside, so the ${kit.name} kit's own roof fits it`); [w, d] = [best.w, best.d]; }
          else if (userSize) {
            // the size the user asked for stays; a generated roof in the kit's colours covers it
            roofOf = kit.roof.kinds.includes('gable') ? 'gable' : kit.roof.kinds.find(k => k !== 'kit') ?? r.roof;
            if (roofOf !== r.roof) fixes0.push(`${r.id}: kept at the ${w} × ${d} m the user asked for (no ${kit.name} roof fits within 1 m larger), under a generated ${roofOf} roof`);
          }
        }
        return { ...r, size: [w, d] as [number, number], ...(roofOf ? { roof: roofOf } : {}) };
      });
      let planned: RoomJob[];
      if (sized.length === 1) {
        const r = sized[0];
        planned = [{ id: r.id, type: r.type, size: [r.size[0], H, r.size[1]], x: 0, z: 0, walls: r.walls ?? wallsF, floor: r.floor ?? floorF, openings: r.openings.map(o => ({ ...o })), capacity: r.capacity }];
      } else {
        const plan = solveFloorplan({ ...bld, height: H, walls: wallsF, floor: floorF, rooms: sized } as Parameters<typeof solveFloorplan>[0]);
        if (plan.errors.length) return fail(plan.errors.map(e => `building: ${e}`), warnings);
        warnings.push(...plan.warnings);
        planned = plan.rooms.map(r => ({ ...r, capacity: sized.find(x => x.id === r.id)!.capacity }));
        planConnections = plan.connections;
        planStairs = plan.stairs;
      }
      // outside doors are open doorways onto the yard (steps lead up to them); a one-room building without one
      // gets it in the middle of the side facing the yard
      const OPP = { north: 'south', south: 'north', east: 'west', west: 'east' } as const;
      const faceYard = OPP[bld.at === 'center' ? OPP[ext.edge.entrance] : bld.at];
      if (planned.length === 1 && !planned[0].openings.some(o => o.kind === 'door' && !o.to)) planned[0].openings.push({ wall: faceYard, kind: 'door', count: 1 });
      const doorErrors: string[] = [];
      for (const j of planned) j.openings = j.openings.map(o => {
        if (o.kind !== 'door' || o.to) return o;
        if (o.interact || o.briefRef || o.open !== undefined) doorErrors.push(`building.rooms.${j.id}.openings: the outside doors of a building in an exterior are open doorways with steps up to them; leave out interact, briefRef and open.`);
        return { ...o, kind: 'opening' as const, to: 'yard', width: o.width ?? (kit.posts ? 1.8 : 1.2) };
      });
      if (doorErrors.length) return fail(doorErrors, warnings);
      // where it stands: its platform against the side it's `at`, 2 m in from the edge
      const P = platformRect(kit, pieces, planned.map(j => ({ id: j.id, x: j.x, z: j.z, w: j.size[0], d: j.size[2], h: H })), veranda);
      const at = bld.at;
      const cx = at === 'east' ? W / 2 - SITE_MARGIN - P.w / 2 : at === 'west' ? -W / 2 + SITE_MARGIN + P.w / 2 : 0;
      const cz = at === 'south' ? D / 2 - SITE_MARGIN - P.d / 2 : at === 'north' ? -D / 2 + SITE_MARGIN + P.d / 2 : 0;
      if (!insideArea({ x: cx, z: cz, w: P.w, d: P.d, rot: 0 }, W / 2 - 1.2, D / 2 - 1.2, ext.walkable.shape === 'round', 0)) {
        return fail([`the ${buildingId} stands on a ${P.w.toFixed(1)} × ${P.d.toFixed(1)} m platform (rooms, walls${veranda ? ' and veranda' : ''}), which doesn't fit ${at === 'center' ? 'in' : `at the ${at} of`} the ${W} × ${D} m walkable area with room to walk round; make exterior.walkable.size bigger, or the rooms${veranda ? ' or the veranda' : ''} smaller.`], warnings);
      }
      const dx = cx - P.x, dz = cz - P.z;
      jobs.push(...planned.map(j => ({ ...j, x: Math.round((j.x + dx) * 1000) / 1000, z: Math.round((j.z + dz) * 1000) / 1000, y: Math.round((R + (j.level ?? 0) * (H + SLAB)) * 1000) / 1000 })));
      planConnections = planConnections.map(c => ({ ...c, x: Math.round((c.x + dx) * 1000) / 1000, z: Math.round((c.z + dz) * 1000) / 1000 }));
      planStairs = planStairs.map(st => shiftStair(st, dx, dz, R));
      site = { kit, R, veranda, roof, roofs: Object.fromEntries(sized.map(r => [r.id, r.roof as RoofKind | undefined])), H, ids: planned.map(j => j.id), walls: wallsF };
    }
  } else if (scene.room) {
    const r = scene.room;
    const [w, d] = r.size ? [r.size[0], r.size[2]] : defaultRoomSize(r.type ?? 'room', r.capacity);
    jobs = [{ id: 'room', type: r.type ?? 'room', size: r.size ?? [w, r.height ?? 3.0, d], x: 0, z: 0, walls: r.walls, floor: r.floor, openings: r.openings, capacity: r.capacity }];
  } else {
    const b = scene.building!;
    const plan = solveFloorplan({ ...b, height: b.height ?? 3.0, walls: b.walls ?? 'plain', floor: b.floor ?? 'wood' } as Parameters<typeof solveFloorplan>[0]);
    if (plan.errors.length) return fail(plan.errors.map(e => `building: ${e}`), warnings);
    warnings.push(...plan.warnings);
    const Hb = b.height ?? 3.0;
    jobs = plan.rooms.map(r => ({ ...r, y: Math.round(r.level * (Hb + SLAB) * 1000) / 1000, capacity: scene.building!.rooms.find(x => x.id === r.id)!.capacity }));
    planConnections = plan.connections;
    planStairs = plan.stairs;
  }
  const roomOfObject = new Map<string, string>([...scene.objects, ...scene.animals].map(t => [t.id, t.room ?? 'room']));
  if (ext) {
    // lights: in the hall unless they stand on or in something outside
    for (const l of scene.lights.sources) l.room ??= (l.in ?? l.on) ? roomOfObject.get((l.in ?? l.on)!) : site?.ids[0] ?? 'yard';
    if (scene.lights.sources.some(l => l.room === 'yard' && (l.against || l.kind === 'ceiling-panels'))) errors.push('lights.sources: outdoors there are no walls or ceilings; wall lamps and ceiling panels go in the building (give them its room).');
  }
  if (multi) {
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
    if (ext) for (const p of ext.paths) for (const end of [p.from, p.to]) if (site?.ids.includes(roomOfObject.get(end) ?? '')) errors.push(`exterior.paths.${p.id}: "${end}" is inside the building; a path runs outside (to the building itself: "${buildingId}", or one of its rooms' doors).`);
  }
  if (errors.length) return fail(errors, warnings);

  // Window openings that open, or that are a brief item ("open windows"), or interactive, become `window` objects,
  // so they get a frame, opening leaves, and something the brief check can see. Outside doors that are a brief item
  // or interactive become `door` objects the same way (a hinged leaf).
  for (const job of jobs) {
    job.openings = job.openings.flatMap(op => {
      if (op.kind === 'door' && !op.to && (op.briefRef || op.interact || op.open !== undefined)) {
        const id = `${multi ? `${job.id}-` : ''}door-${op.wall}`;
        scene.objects.push({
          id, asset: 'door', against: op.wall, ...(multi ? { room: job.id } : {}),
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
        const id = `${multi ? `${job.id}-` : ''}window-${op.wall}-${k}`;
        scene.objects.push({
          id, asset: 'window', against: op.wall, ...(multi ? { room: job.id } : {}),
          ...(op.briefRef ? { briefRef: op.briefRef } : {}), ...(op.interact ? { interact: op.interact } : {}),
        } as SceneObject);
        named.set(id, { ...(op.open !== undefined ? { open: op.open } : {}), ...(op.width ? { width: op.width } : {}) });
        roomOfObject.set(id, job.id);
      }
      return [];
    });
  }
  // Doors between rooms: a connection with `door` (or briefRef / interact on it) gets a generated hinged door in the
  // doorway the floor plan cut, on the `from` room's side. Plain doorways stay as they are.
  const connectionDoors = new Set<string>();
  for (const c of scene.building?.connections ?? []) {
    const d = { ...(c.door ?? {}), ...(c.briefRef ? { briefRef: c.briefRef } : {}), ...(c.interact ? { interact: c.interact } : {}) };
    if (!c.door && !c.briefRef && !c.interact) continue;
    const job = jobs.find(j => j.id === c.from);
    const op = job?.openings.find(o => o.kind === 'door' && o.to === c.to);
    if (!job || !op) { warnings.push(`no doorway found from ${c.from} to ${c.to} for its door; left as a plain doorway.`); continue; }
    const id = `door-${c.from}-${c.to}`;
    op.piece = id;
    scene.objects.push({ id, asset: 'door', room: c.from, against: op.wall, ...(d.briefRef ? { briefRef: d.briefRef } : {}), ...(d.interact ? { interact: d.interact } : {}) } as SceneObject);
    named.set(id, { width: Math.min(1.2, op.width ?? 1.2), hall: 'no', ...(d.style ? { style: d.style } : {}), ...(d.open !== undefined ? { open: d.open } : {}) });
    roomOfObject.set(id, c.from);
    connectionDoors.add(id);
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
    if (o.around === undefined && o.row === undefined && o.grid === undefined && o.along === undefined && o.scatter === undefined) return [o];
    const parentSeats = o.around ? perObject.get(o.around)?.seatAnchors?.length : undefined;
    const capacity = jobs.find(j => j.id === (o.room ?? 'room'))?.capacity;
    if (o.grid && o.grid.count === undefined && capacity === undefined) errors.push(`objects.${o.id}: give grid.count, or the room a capacity.`);
    const n = o.grid ? o.grid.count ?? capacity ?? 1 : o.scatter ? o.scatter.count : o.count ?? parentSeats ?? 4;
    if (o.around && parentSeats !== undefined && n > parentSeats) {
      errors.push(`objects.${o.id}: ${n} around ${o.around}, but it seats ${parentSeats}; give ${o.around} seats: ${n}.`);
    }
    return Array.from({ length: n }, (_, i) => {
      const { count: _c, spacing: _s, ...rest } = o;
      const id = `${o.id}-${i + 1}`;
      copies.set(id, { index: i, of: n, spacing: o.spacing ?? (o.along ? -1 : 0.1) });   // along: -1 means spread over the path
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
  for (const o of scene.objects.filter(x => pieceOf(x) === 'opening' && !connectionDoors.has(x.id))) {   // (connection doors have their doorway)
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
  // Exteriors: the building's outside. Its doors and windows move into the kit's slots (so each hole in a room's
  // wall lines up with the piece's hole), then the pieces, roof, plinth and steps are built round the rooms.
  let shell: (ShellResult & { id: string; briefRef?: string; centre: [number, number] }) | null = null;
  if (site && bld && ext) {
    const [W, D] = ext.walkable.size;
    const roomJobs = jobs.filter(j => site!.ids.includes(j.id));
    const rooms: ShellRoom[] = roomJobs.map(j => ({ id: j.id, x: j.x, z: j.z, w: j.size[0], d: j.size[2], h: j.size[1], roof: site.roofs[j.id], ...(j.level ? { level: j.level } : {}) }));
    const map = new Map(roomJobs.map(j => [j.id, j.openings]));
    const plan = planShell(site.kit, pieces, rooms, map);
    for (const j of roomJobs) j.openings = map.get(j.id)!;
    const doors = roomJobs.flatMap(j => resolveOpenings({ room: { size: j.size, openings: j.openings } } as RoomScene).filter(o => o.to === 'yard').map(o => ({ room: j.id, wall: o.wall, center: o.center, width: o.width })));
    const res = buildShell({ kit: site.kit, pieces, rooms, plan, raised: site.R, veranda: site.veranda, roof: site.roof, doors, wallColour: palette.walls[site.walls as keyof Palette['walls']] ?? palette.walls.plain, seed: input.seed ?? brief.title });
    for (const w of [...plan.warnings, ...res.warnings]) if (w !== 'kit-missing') warnings.push(w.replace(/^kit-fit: /, 'kit fit: '));
    for (const d of res.doors) if (!insideArea({ x: d.foot[0], z: d.foot[1], w: 1.0, d: 1.0, rot: 0 }, W / 2, D / 2, ext.walkable.shape === 'round', 0.3)) {
      return fail([`the steps up to ${d.room}'s ${d.wall} door run into the edge of the walkable area; put the door on a side facing the yard, or move the building (building.at).`], warnings);
    }
    shell = { ...res, id: buildingId!, centre: [res.platform.x, res.platform.z], ...(bld.briefRef ? { briefRef: bld.briefRef } : {}) };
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
  const briefRooms: { id: string; briefRef?: string }[] = [...(scene.building?.rooms ?? []).filter(r => r.briefRef), ...(bld?.briefRef ? [{ id: buildingId!, briefRef: bld.briefRef }] : [])];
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

  // things standing on the building's roof are placed with it, not by the yard's layout
  const onRoof = bld ? scene.objects.filter(o => o.on && (o.on === buildingId || site?.ids.includes(o.on))) : [];
  scene.objects = scene.objects.filter(o => !onRoof.includes(o));

  // 3. layout, room by room in each room's own frame, then moved into place
  const subScene = (job: RoomJob): RoomScene => ({
    ...scene, building: undefined,
    room: { size: job.size, walls: job.walls as RoomScene['room']['walls'], floor: job.floor as RoomScene['room']['floor'], openings: job.openings },
    objects: scene.objects.filter(o => (o.room ?? 'room') === job.id),
    animals: scene.animals.filter(a => (a.room ?? 'room') === job.id),
    lights: { preset: scene.lights.preset, sources: scene.lights.sources.filter(l => (l.room ?? (l.kind === 'ceiling-panels' ? job.id : 'room')) === job.id) },
  });
  // Exteriors: what the yard's layout must respect. Paths run between their ends in straight lines; an end at an
  // object is only known once that object is placed, so those paths are added on a second layout pass.
  const outdoorFor = (placed?: LayoutResult): OutdoorLayout | undefined => {
    if (!ext) return undefined;
    const [W, D] = ext.walkable.size;
    const n = OUTWARD[ext.edge.entrance];
    const gateInside: [number, number] = [n[0] * (W / 2 - 1.2), n[1] * (D / 2 - 1.2)];
    const endOf = (e: string): [number, number] | null => {
      if (e === 'door') return gateInside;
      if (e === 'center') return [0, 0];
      if (e === buildingId) return shell?.doors[0]?.foot ?? null;
      if (site?.ids.includes(e)) return (shell?.doors.find(d => d.room === e) ?? shell?.doors[0])?.foot ?? null;
      const o = placed?.objects.find(x => x.id === e);
      return o ? [o.position[0], o.position[2]] : null;
    };
    const paths = ext.paths.flatMap(p => {
      const a = endOf(p.from), b = endOf(p.to);
      if (!a || !b) return [];
      // stop short of an object at either end (it stands at the path's end, not on it)
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
      const cut = (e: string) => (e === 'door' || e === 'center' || e === buildingId || site?.ids.includes(e) ? 0 : 1.0);
      const a2: [number, number] = [a[0] + ux * cut(p.from), a[1] + uz * cut(p.from)], b2: [number, number] = [b[0] - ux * cut(p.to), b[1] - uz * cut(p.to)];
      return [{ id: p.id, points: [a2, b2] as [number, number][], width: p.width, surface: p.surface }];
    });
    const clear = [
      ...paths.map(p => { const [a, b] = p.points; const len = Math.hypot(b[0] - a[0], b[1] - a[1]); return { id: `(path ${p.id})`, x: (a[0] + b[0]) / 2, z: (a[1] + b[1]) / 2, w: p.width + 0.2, d: len, rot: Math.atan2(b[0] - a[0], b[1] - a[1]) }; }),
      // the steps, and a landing in front of them
      ...(shell?.doors ?? []).map((dr, i) => { const st = shell!.steps[i], o = OUTWARD[dr.wall], along = Math.abs(o[0]) > 0; return { id: `(steps up to ${dr.room})`, x: st.x + o[0] * 0.6, z: st.z + o[1] * 0.6, w: st.w + (along ? 1.2 : 0.3), d: st.d + (along ? 0.3 : 1.2), rot: 0 }; }),
    ];
    return {
      round: ext.walkable.shape === 'round',
      blocks: shell ? [{ id: `${buildingId} (its platform)`, x: shell.platform.x, z: shell.platform.z, w: shell.platform.w, d: shell.platform.d }] : [],
      clear,
      // the forecourt inside the gate (8 × 6 m): no scattered trees or rocks in the visitor's first view
      open: [(() => { const o = OUTWARD[ext.edge.entrance], [W, D] = ext.walkable.size, along = Math.abs(o[0]) > 0; return { x: o[0] * (W / 2 - 3), z: o[1] * (D / 2 - 3), w: along ? 6 : 8, d: along ? 8 : 6 }; })()],
      reach: (shell?.doors ?? []).map(dr => ({ id: `the steps up to ${dr.room}`, x: dr.foot[0], z: dr.foot[1] })),
      paths,
      // the building and each of its rooms can be faced and stood at (from the yard, they face its first door)
      landmarks: shell ? [shell.platform, ...jobs.filter(j => site!.ids.includes(j.id)).map(j => ({ x: j.x, z: j.z, w: j.size[0], d: j.size[2] }))].map((r, i) => ({ id: i ? site!.ids[i - 1] : buildingId!, x: r.x, z: r.z, w: r.w, d: r.d, rot: shell!.doors[0] ? Math.atan2(OUTWARD[shell!.doors[0].wall][0], OUTWARD[shell!.doors[0].wall][1]) : 0 })) : [],
    };
  };
  const laid = new Map<string, LayoutResult>();
  const fixes: string[] = [...fixes0];
  const outdoor = new Map<string, OutdoorLayout>();
  for (const job of jobs) {
    try {
      // stairs: the flight and its foot in the lower room, the hole and the top in the upper one, kept free of furniture
      const toRoom = (r: StairRect, id: string) => ({ id, x: r.x - job.x, z: r.z - job.z, w: r.w, d: r.d });
      // each end also keeps a way to it clear: the end grown 1.5 m into the room on its open sides (not into the
      // stair, past the room's walls), so furniture just outside still leaves a 1.0 m path beside the stair
      const approach = (end: StairRect, st: PlannedStair, id: string) => {
        const hx = job.size[0] / 2, hz = job.size[2] / 2, e = toRoom(end, id), b = toRoom(st.box, id);
        let x0 = e.x - e.w / 2, x1 = e.x + e.w / 2, z0 = e.z - e.d / 2, z1 = e.z + e.d / 2;
        const touches = (side: 'w' | 'e' | 'n' | 's') => side === 'w' ? Math.abs(x0 - (b.x + b.w / 2)) < 1e-3 : side === 'e' ? Math.abs(x1 - (b.x - b.w / 2)) < 1e-3 : side === 'n' ? Math.abs(z0 - (b.z + b.d / 2)) < 1e-3 : Math.abs(z1 - (b.z - b.d / 2)) < 1e-3;
        const G = 1.5;
        if (!touches('w')) x0 = Math.max(-hx, x0 - G);
        if (!touches('e')) x1 = Math.min(hx, x1 + G);
        if (!touches('n')) z0 = Math.max(-hz, z0 - G);
        if (!touches('s')) z1 = Math.min(hz, z1 + G);
        return { id, x: (x0 + x1) / 2, z: (z0 + z1) / 2, w: x1 - x0, d: z1 - z0, approach: true };
      };
      const keepOut = planStairs.flatMap(st => st.lower === job.id ? [{ ...toRoom(st.box, `(the stairs up to ${st.upper})`), ceilingHole: true }, { ...toRoom(st.foot, `(the foot of the stairs)`), entry: true }, approach(st.foot, st, '(the way to the stairs)')]
        : st.upper === job.id ? [toRoom(st.box, `(the stairwell from ${st.lower})`), { ...toRoom(st.top, `(the top of the stairs)`), entry: true }, approach(st.top, st, '(the way from the stairs)')] : []);
      const run = (o?: OutdoorLayout) => layoutScene(subScene(job), catalog, { sizedFromBrief, perObject, copies, roomId: job.id, capacity: job.capacity, fixed: fixed.get(job.id), seed: input.seed ?? brief.title, outdoor: o, keepOut });
      let o = job.id === 'yard' ? outdoorFor() : undefined;
      let L = run(o);
      if (o && ext && o.paths.length < ext.paths.length) { o = outdoorFor(L); L = run(o); }
      if (o) {
        outdoor.set(job.id, o);
        for (const p of ext!.paths) if (!o.paths.some(x => x.id === p.id)) warnings.push(`exterior.paths.${p.id}: couldn't find where it runs (from ${p.from} to ${p.to}); left out.`);
      }
      laid.set(job.id, L);
      warnings.push(...L.warnings.map(w => (multi ? `${job.id}: ${w}` : w)));
      fixes.push(...L.fixes.map(w => (multi ? `${job.id}: ${w}` : w)));
    } catch (err) {
      if (err instanceof LayoutError) return fail([multi ? `${job.id}: ${err.message}` : err.message], warnings);
      throw err;
    }
  }
  // fast geometry checks per room (own frame), merged
  // (a stair's foot and top count as ways in: the 1.0 m path reaches them)
  const stairEnds = (id: string) => planStairs.flatMap(st => st.lower === id ? [st.foot] : st.upper === id ? [st.top] : []).map(r => { const j = jobs.find(x => x.id === id)!; return { x: r.x - j.x, z: r.z - j.z }; });
  const stairBoxes = (id: string) => planStairs.filter(st => st.lower === id || st.upper === id).map(st => { const j = jobs.find(x => x.id === id)!; return { x: st.box.x - j.x, z: st.box.z - j.z, w: st.box.w, d: st.box.d, rot: 0 }; });
  const perRoom = jobs.map(job => ({ job, checks: geometryChecks({ size: job.size, objects: laid.get(job.id)!.objects, animals: laid.get(job.id)!.animals, openings: laid.get(job.id)!.openings, outdoor: outdoor.get(job.id), entries: stairEnds(job.id), stairBlocks: stairBoxes(job.id) }) }));
  for (const name of ['floating', 'overlapping', 'blockedPath', 'floorSpace'] as GeometryCheck['name'][]) {
    const results = perRoom.map(r => ({ job: r.job, c: r.checks.find(c => c.name === name)! }));
    const bad = results.filter(r => !r.c.pass);
    const detail = multi
      ? (bad.length ? bad : results).map(r => `${r.job.id}: ${r.c.detail}`).join('; ')
      : results[0].c.detail;
    checks.push({ name, pass: bad.length === 0, detail });
  }

  const shift = (v: Vec3, job: RoomJob): Vec3 => [Math.round((v[0] + job.x) * 1e4) / 1e4, Math.round((v[1] + (job.y ?? 0)) * 1e4) / 1e4, Math.round((v[2] + job.z) * 1e4) / 1e4];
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
  // the building's outside: architecture drawn as one model (generated parts and kit pieces), standing in the yard
  // round its rooms, centred on its platform
  if (shell) {
    const [cx, cz] = shell.centre;
    objects.push({
      id: shell.id, asset: 'building', file: '', room: 'yard', position: [cx, 0, cz], rotationY: 0,
      model: { scale: [1, 1, 1], rotationY: 0, offset: [0, 0, 0] }, size: [shell.platform.w, shell.height, shell.platform.d], solid: false, surfaceY: null, parent: null,
      parts: shell.parts.map(p => shiftPart(p, -cx, -cz)), structure: true,
      pieces: shell.pieces.map(q => ({ ...q, position: [Math.round((q.position[0] - cx) * 1000) / 1000, q.position[1], Math.round((q.position[2] - cz) * 1000) / 1000] as Vec3 })),
      ...(shell.briefRef ? { briefRef: shell.briefRef } : {}),
    });
    // things standing on its roof (a spire on a tower): on top of that room's roof, or the highest
    for (const o of onRoof) {
      let a: CatalogAsset & { parts?: Part[] } = perObject.get(o.id) ?? assetsByName.get(o.asset)!;
      const roomId = site!.ids.includes(o.on!) ? o.on! : Object.entries(shell.roofTops).sort((p, q) => q[1][1] - p[1][1])[0][0];
      const top = shell.roofTops[roomId];
      // it must fit the roof clear of the neighbours' eaves: a model that takes a size is made narrower to fit
      const room = 2 * (shell.roofClear[roomId] ?? Infinity) - 0.1, foot = Math.max(a.size[0], a.size[2]);
      if (foot > room + 1e-3) {
        const def = a.generator ? PARAMETRIC[a.generator]?.params.size : undefined;
        const w = def ? (o.size ?? def.default)[0] * room / foot : 0;
        if (def && w >= def.min[0]) {
          const g = buildParametric(a.generator!, { size: [Math.round(w * 100) / 100, (o.size ?? def.default)[1]], named: named.get(o.id) });
          a = { ...a, size: g.size, parts: g.parts };
          fixes.push(`${o.id}: ${foot.toFixed(1)} m wide -> ${Math.max(g.size[0], g.size[2]).toFixed(1)} m, to fit ${roomId}'s roof clear of the roofs beside it`);
        } else warnings.push(`${o.id}: ${foot.toFixed(1)} m wide, but ${roomId}'s roof has ${Math.max(0, room).toFixed(1)} m clear of the roofs beside it; it pokes into them (make ${roomId} bigger, or put it on another roof).`);
      }
      objects.push({
        id: o.id, asset: a.name, file: a.file, room: 'yard', position: top, rotationY: 0, model: a.model, size: a.size, solid: false, surfaceY: null, parent: null,
        ...(a.parts ? { parts: a.parts } : {}), ...(o.tint ? { tint: o.tint } : {}), ...(o.briefRef ? { briefRef: o.briefRef } : {}),
      });
      roomOfObject.set(o.id, 'yard');
    }
  }
  const rooms: ResolvedRoom[] = jobs.map(job => ({
    id: job.id, type: job.type, position: [job.x, job.y ?? 0, job.z], size: job.size, ...(job.level ? { level: job.level } : {}),
    ...(job.type === 'yard' ? { outdoor: true, shape: ext!.walkable.shape } : {}),
    walls: job.walls as ResolvedRoom['walls'], floor: job.floor as ResolvedRoom['floor'], openings: laid.get(job.id)!.openings,
    ...(briefRooms.find(r => r.id === job.id) ? { briefRef: briefRooms.find(r => r.id === job.id)!.briefRef } : {}),
  }));

  // 4. cameras: the hero (and orbit-1) in the hero room, spawn and walk at the outside door
  const mustShow: Record<string, string[]> = {};
  for (const item of brief.items.filter(i => i.mustShow)) mustShow[item.id] = [...things.filter(t => t.briefRef === item.id).map(t => t.id), ...(shell?.briefRef === item.id ? [shell.id] : [])];
  if (shell) roomOfObject.set(shell.id, 'yard');
  // from the yard, a room of the building is seen as the building
  if (shell) for (const k of ['lookAt', 'from'] as const) if (site!.ids.includes(scene.hero[k] ?? '') && !scene.hero.room) scene.hero[k] = shell.id as never;
  const entrance = jobs.find(j => j.openings.some(o => o.kind === 'door' && !o.to)) ?? jobs[0];
  const heroRef = scene.hero.along ?? scene.hero.behind ?? (scene.hero.from && roomOfObject.has(scene.hero.from) ? scene.hero.from : undefined) ?? scene.hero.lookAt;
  const heroJob = jobs.find(j => j.id === (scene.hero.room ?? roomOfObject.get(heroRef) ?? entrance.id)) ?? entrance;
  const camsFor = (job: RoomJob, hero: RoomScene['hero']) => {
    const L = laid.get(job.id)!;
    const sub = { ...subScene(job), hero };
    const keyIds = Object.values(mustShow).flat().filter(id => roomOfObject.get(id) === job.id);
    // outdoors the building can be looked at, and its platform (with the building on it) blocks like furniture
    // (and what stands on its roof: a spire's top must fit the hero shot)
    const shellLocal = shell && job.id === 'yard' ? objects.filter(o => o.id === shell!.id || onRoof.some(r => r.id === o.id)) : [];
    const blocks = shell && job.id === 'yard' ? [{ id: buildingId!, x: shell.platform.x, z: shell.platform.z, w: shell.platform.w, d: shell.platform.d, h: shell.height }] : [];
    const c = computeCameras({ scene: sub, size: job.size, objects: [...L.objects, ...shellLocal], animals: L.animals, openings: L.openings, door: L.door, keyIds, blocks, round: job.type === 'yard' && ext!.walkable.shape === 'round' });
    const out = Object.fromEntries(Object.entries(c.cameras).map(([k, cam]) => [k, { ...cam, position: shift(cam.position, job), target: shift(cam.target, job) }])) as Record<keyof typeof c.cameras, ResolvedCamera>;
    return { cameras: out, warnings: c.warnings };
  };
  const heroCams = camsFor(heroJob, scene.hero);
  warnings.push(...heroCams.warnings.map(w => (multi ? `${heroJob.id}: ${w}` : w)));
  const cameras: ResolvedScene['cameras'] = { ...heroCams.cameras };
  if (entrance.id !== heroJob.id) {
    const entryCams = camsFor(entrance, { from: 'door', lookAt: 'center', fov: 60 });
    cameras.spawn = entryCams.cameras.spawn;
    cameras.walk = entryCams.cameras.walk;
  }
  if (ext) {
    // orbit-2 outdoors: a high view from behind the gate across the whole area (the edge, what's in it, the hall)
    const [W, D] = ext.walkable.size, n = OUTWARD[ext.edge.entrance], span = Math.max(W, D);
    const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
    // (no higher than 16.5 m: from higher up, views just under the horizon pass over the far hills)
    cameras['orbit-2'] = { position: [r4(n[0] * (W / 2 + 2)), r4(Math.min(span * 0.55, 16.5)), r4(n[1] * (D / 2 + 2))], target: [0, 0, r4(-n[1] * D * 0.05)], fov: 60 };
    // inside the hall: the brief check looks from here at what stands in it
    const hallJob = jobs.find(j => j.id === shell?.doors[0]?.room);
    if (hallJob) cameras.inside = camsFor(hallJob, { from: 'door', lookAt: 'center', fov: 60 }).cameras.hero;
  }
  const storeys = ext ? new Set(jobs.filter(j => j.type !== 'yard').map(j => j.level ?? 0)).size > 1 : false;
  if (inside || storeys) {
    // orbit-2 for a building: a cutaway overview from above, ceilings hidden, so the whole plan reads; with
    // storeys, orbit-2 is the ground floor (everything above its ceiling cut away) and floor-1, floor-2 the others
    // (outdoors orbit-2 stays the view over the area: only the upper storeys get a cutaway, roof and all cut off)
    const r4 = (n: number) => Math.round(n * 1e4) / 1e4;
    const indoor = jobs.filter(j => j.type !== 'yard');
    const levels = [...new Set(indoor.map(j => j.level ?? 0))].sort((a, b) => a - b);
    for (const lv of levels) {
      const js = indoor.filter(j => (j.level ?? 0) === lv);
      const x0 = Math.min(...js.map(j => j.x - j.size[0] / 2)), x1 = Math.max(...js.map(j => j.x + j.size[0] / 2));
      const z0 = Math.min(...js.map(j => j.z - j.size[2] / 2)), z1 = Math.max(...js.map(j => j.z + j.size[2] / 2));
      const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, span = Math.max(x1 - x0, z1 - z0);
      const y = js[0].y ?? 0, top = y + js[0].size[1];
      // nearly top-down (like a floor plan, north up), so walls don't hide what stands against them; tipped a
      // little to the south so walls and furniture still read in depth
      const cam: ResolvedCamera = { position: [r4(cx), r4(top + span * 1.3), r4(cz + (z1 - z0) * 0.12)], target: [r4(cx), r4(y), r4(cz)], fov: 55, cutaway: true, ...(levels.length > 1 ? { clipY: r4(top + 0.02) } : {}) };
      if (lv === levels[0]) { if (!ext) cameras['orbit-2'] = cam; }
      else (cameras as Record<string, ResolvedCamera>)[`floor-${lv}`] = cam;
    }
  }
  const entranceDoor = laid.get(entrance.id)!.door;

  const resolved: ResolvedScene = {
    version: 3,
    style: { theme: brief.theme, palette },
    outside: brief.outside ?? 'none',
    rooms,
    connections: planConnections.map(c => ({ from: c.from, to: c.to, via: c.via, position: [c.x, jobs.find(j => j.id === c.from)?.y ?? 0, c.z] as Vec3, width: c.width, axis: c.axis })),
    ...(planStairs.length ? { stairs: planStairs.map(st => ({ id: st.id, lower: st.lower, upper: st.upper, kind: st.kind, box: st.box, parts: st.parts, foot: st.foot, top: st.top, entry: st.entry, exit: st.exit, wall: st.wall, risers: st.risers, rise: st.rise, going: st.going, width: st.width, y0: st.parts[0].y0, y1: st.parts[st.parts.length - 1].y1 })) } : {}),
    objects, animals,
    lights: { preset: scene.lights.preset, sources: lights },
    cameras,
    mustShow,
    mustShowParts,
    door: { position: shift(entranceDoor.position, entrance), wall: entranceDoor.wall as Wall, room: entrance.id },
    eyeHeight: EYE_HEIGHT,
    ...(ext ? { exterior: {
      ground: ext.ground, shape: ext.walkable.shape, size: ext.walkable.size,
      edge: { kind: ext.edge.kind, entrance: ext.edge.entrance, gate: { center: 0, width: GATE_W } },
      vista: ext.vista,
      paths: (outdoor.get('yard')?.paths ?? []).map(p => ({ id: p.id, points: p.points.map(([x, z]) => [Math.round(x * 1e3) / 1e3, Math.round(z * 1e3) / 1e3] as [number, number]), width: p.width, surface: ext.paths.find(x => x.id === p.id)!.surface })),
      platforms: shell ? [{ x: shell.platform.x, z: shell.platform.z, w: shell.platform.w, d: shell.platform.d, y: shell.platform.y, room: buildingId!, walls: shell.walls }] : [],
      steps: shell?.steps ?? [],
      // each doorway through the walls: as wide as the opening, deep enough to cross the wall and the kit's pieces
      passages: shell?.passages ?? [],
    } } : {}),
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
  const models = new Set([...resolved.objects.flatMap(o => [o.file, ...(o.pieces ?? []).map(q => q.file)]), ...resolved.animals.map(c => c.file)]);
  models.delete('');                                    // parametric models have no file
  for (const file of models) await copyFile(join(ASSETS_DIR, file), join(outDir, 'models', basename(file)));

  // Short when all is well (what Claude reads every build): moves we made ourselves, notes, and only the failing
  // fast checks in full.
  const failed = checks.filter(c => !c.pass);
  const dc = estimateDrawCalls(resolved.objects, resolved.rooms.filter(r => !r.outdoor), resolved.style.palette, catalog, (resolved.lights.sources.length ? 2 : 0) + (ext ? 6 : 0));
  const budget = ext ? 200 : 100;
  const where = ext
    ? `a ${ext.walkable.size[0]} × ${ext.walkable.size[1]} m ${ext.walkable.shape === 'round' ? 'round ' : ''}outdoor area (${ext.ground}, ${ext.edge.kind} all round, gate on the ${ext.edge.entrance}, ${ext.vista} beyond${ext.paths.length ? `, ${ext.paths.length} path${ext.paths.length > 1 ? 's' : ''}` : ''})${shell ? ` with the ${buildingId} (${site!.kit.name} kit; ${jobs.filter(j => site!.ids.includes(j.id)).map(j => `${j.id} ${j.size[0]} × ${j.size[2]} m`).join(', ')}; floor ${site!.R} m up, steps at ${shell.doors.map(d => `${d.room}'s ${d.wall} door`).join(', ')})` : ''} and `
    : resolved.rooms.length > 1 ? `${resolved.rooms.length} rooms (${resolved.rooms.map(r => `${r.id} ${r.size[0]}×${r.size[2]} m`).join(', ')}) with ` : '';
  const lines = [
    `Built ${where}${resolved.objects.length - (shell ? 1 : 0)} objects${resolved.animals.length ? ` and ${resolved.animals.length} animal(s)` : ''} in the ${brief.theme} style.`,
    ...(fixes.length ? [`Fixed automatically (scene.json needs no change for these):\n- ${fixes.join('\n- ')}`] : []),
    ...(warnings.length ? [`Notes:\n- ${warnings.join('\n- ')}`] : []),
    failed.length
      ? `Fast checks: ${checks.length - failed.length} of ${checks.length} ok; these FAIL:\n${failed.map(c => `- ${c.name}: ${c.detail}`).join('\n')}`
      : `Fast checks: all ${checks.length} ok (${checks.map(c => c.name).join(', ')}).`,
    `Draw calls (main pass, estimated): ${dc.before} drawn one by one -> ${dc.after} after merging what doesn't move (phone budget ${budget}, shadows included; test_world measures it).`,
  ];
  return { ok: true, errors: [], warnings: [...fixes.map(f => `fixed: ${f}`), ...warnings], checks, outDir, text: lines.join('\n\n') };
}

// Draw calls for the main pass (shadows add a few), estimated: one per material per object when drawn one by one,
// against one per shared material once the browser merges everything that doesn't move (runtime/props.js), plus
// whatever opens and closes on its own, the room surfaces, light fittings, sky and backdrop. Colours snap to the
// palette the way runtime/style.js does (OKLab, lightness counting half), so it tracks the real count.
function estimateDrawCalls(objects: ResolvedObject[], rooms: ResolvedRoom[], palette: Palette, catalog: Catalog, lights: number) {
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const lab = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b), q = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * q, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * q, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * q];
  };
  const swatches = Object.entries(palette.swatches).map(([name, hex]) => ({ name, lab: lab(hex) }));
  const snap = (hex: string) => { const t = lab(hex); let best = swatches[0].name, d = Infinity; for (const sw of swatches) { const k = Math.hypot((t[0] - sw.lab[0]) * 0.5, t[1] - sw.lab[1], t[2] - sw.lab[2]); if (k < d) { d = k; best = sw.name; } } return best; };
  const assets = new Map(catalog.assets.map(a => [a.name, a]));
  const pieceColours = new Map(Object.values(catalog.kitPieces ?? {}).map(p => [p.file, p.colours]));
  const keysOf = (o: ResolvedObject): Set<string> => {
    if (o.parts) return new Set([...o.parts.map(p => (o.tint && p.tint ? `tint-${o.tint}` : p.flag ? p.flag : snap(p.color))), ...(o.pieces ?? []).flatMap(q => (pieceColours.get(q.file) ?? []).map(snap))]);
    const a = assets.get(o.asset);
    const keys = new Set((a?.colours ?? ['#888888']).map(snap));
    if (o.tint) keys.add(`tint-${o.tint}`);              // the dominant material takes the tint
    return keys;
  };
  const fixed = new Set(rooms.flatMap(r => [`wall-${r.walls}`, `floor-${r.floor}`])).size + 5 + lights + 4;   // + door, trim, frame, ceiling, glass; fittings; sky, backdrop, ground, contact shadows
  let before = fixed, moving = 0;
  const merged = new Set<string>();
  for (const o of objects) {
    const k = keysOf(o);
    before += k.size;
    if (o.interact && o.interact.type !== 'pickup') moving += k.size;
    else for (const key of k) merged.add(key);
  }
  return { before, after: fixed + merged.size + moving };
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

// A planned stair moved with its building (plan -> world) and raised by its floor height.
function shiftStair(st: PlannedStair, dx: number, dz: number, dy: number): PlannedStair {
  const m = <T extends StairRect>(r: T): T => ({ ...r, x: Math.round((r.x + dx) * 1000) / 1000, z: Math.round((r.z + dz) * 1000) / 1000 });
  return { ...st, box: m(st.box), foot: m(st.foot), top: m(st.top), parts: st.parts.map(p => ({ ...m(p), y0: Math.round((p.y0 + dy) * 1000) / 1000, y1: Math.round((p.y1 + dy) * 1000) / 1000 })) };
}
