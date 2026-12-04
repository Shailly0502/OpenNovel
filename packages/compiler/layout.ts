// Resolves scene.json's relations (against, leftOf/rightOf, near, on, at, facing) into positions using each
// asset's normalised bounding box, nudges overlaps apart, and runs the fast geometry checks build_world reports.
// Deterministic: no randomness, fixed iteration order, so the same input always gives the same room.
//
// An exterior's walkable area is laid out the same way, as a room without walls (its edge stands where the walls
// would): `opts.outdoor` adds what's fixed there (a hall's platform), zones kept clear (steps, paths), points that
// must be reachable, and the anchors along / under / scatter.
//
// Coordinates: room centred on the origin, floor at y = 0, metres.
// north = -z, south = +z, east = +x, west = -x. An object's front is its local +z; rotationY turns it.
import type { Scene, SceneObject, Wall, ResolvedObject, ResolvedAnimal, ResolvedOpening, ResolvedLight, Vec3, PlanOpening } from '../schema/scene.ts';
import { deskGrid } from '../schema/scene.ts';
import type { Catalog, CatalogAsset } from '../assets/search.ts';
import type { Part, Seat } from '../assets/generate.ts';

type V2 = { x: number; z: number };

const GAP = 0.6;                  // clear floor between solid furniture pieces
const WALL_GAP = 0.02;            // space left between a back and its wall
const DOOR_W = 1.0, DOOR_H = 2.2;
const WIN_W = 1.0, WIN_H = 1.6, WIN_BOTTOM = 0.85;
const DOOR_CLEAR_DEPTH = 1.3;     // kept free in front of the door so the visitor can walk in
export const PLAYER_RADIUS = 0.25;
export const PATH_CLEARANCE = 0.5;     // half of the 1.0 m clear walking path from the door to every animal
export const MAX_FLOOR_COVER = 0.35;   // furniture footprints may cover at most this share of the floor

export const EYE_HEIGHT = 1.6;

const r4 = (n: number) => Math.round(n * 1e4) / 1e4;

export interface WallFrame { n: V2; t: V2; centre: V2; length: number }

export function wallFrame(wall: Wall, size: Vec3): WallFrame {
  const hx = size[0] / 2, hz = size[2] / 2;
  // n points into the room; t runs to the right of someone facing the wall.
  switch (wall) {
    case 'north': return { n: { x: 0, z: 1 }, t: { x: 1, z: 0 }, centre: { x: 0, z: -hz }, length: size[0] };
    case 'south': return { n: { x: 0, z: -1 }, t: { x: -1, z: 0 }, centre: { x: 0, z: hz }, length: size[0] };
    case 'east': return { n: { x: -1, z: 0 }, t: { x: 0, z: 1 }, centre: { x: hx, z: 0 }, length: size[2] };
    case 'west': return { n: { x: 1, z: 0 }, t: { x: 0, z: -1 }, centre: { x: -hx, z: 0 }, length: size[2] };
  }
}

const WALLS: Wall[] = ['north', 'south', 'east', 'west'];
const isWall = (s: string): s is Wall => (WALLS as string[]).includes(s);
export const angleOf = (d: V2) => Math.atan2(d.x, d.z);
export const frontOf = (rot: number): V2 => ({ x: Math.sin(rot), z: Math.cos(rot) });
const sideOf = (rot: number): V2 => ({ x: Math.cos(rot), z: -Math.sin(rot) }); // local +x; the viewer's right when looking at the front

interface Body {
  id: string;
  kind: 'object' | 'animal';
  x: number; z: number; y: number; rot: number;
  w: number; d: number; h: number;       // local width (x), depth (z), height
  solid: boolean;
  against?: Wall;
  parent: string | null;
  mounted?: boolean;                      // hangs on the wall (y is its bottom edge)
  top?: number;                           // where things on it rest, above its base, when lower than h
}

function halfExtents(b: Pick<Body, 'w' | 'd' | 'rot'>): V2 {
  const c = Math.abs(Math.cos(b.rot)), s = Math.abs(Math.sin(b.rot));
  return { x: c * b.w / 2 + s * b.d / 2, z: s * b.w / 2 + c * b.d / 2 };
}

// Separating-axis test on the two rotated footprints (grown by `margin`); same test as runtime/selftests.js.
// Returns the axis-aligned overlap (used to pick a push direction) when they really overlap, else null.
function overlapXZ(a: Body, b: Body, margin = 0): V2 | null {
  const corners = (o: Body) => {
    const s = sideOf(o.rot), f = frontOf(o.rot), hw = o.w / 2 + margin / 2, hd = o.d / 2 + margin / 2;
    return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([i, j]) => ({ x: o.x + s.x * hw * i + f.x * hd * j, z: o.z + s.z * hw * i + f.z * hd * j }));
  };
  const ca = corners(a), cb = corners(b);
  for (const o of [a, b]) for (const axis of [sideOf(o.rot), frontOf(o.rot)]) {
    const pa = ca.map(p => p.x * axis.x + p.z * axis.z), pb = cb.map(p => p.x * axis.x + p.z * axis.z);
    if (Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb)) <= 0) return null;
  }
  const ha = halfExtents(a), hb = halfExtents(b);
  return { x: Math.max(0.001, ha.x + hb.x + margin - Math.abs(a.x - b.x)), z: Math.max(0.001, ha.z + hb.z + margin - Math.abs(a.z - b.z)) };
}

// Penetration depth of two rotated footprints (0 when apart), for the overlapping check's report.
function penetrationXZ(a: Body, b: Body): number {
  const corners = (o: Body) => {
    const s = sideOf(o.rot), f = frontOf(o.rot);
    return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([i, j]) => ({ x: o.x + s.x * o.w / 2 * i + f.x * o.d / 2 * j, z: o.z + s.z * o.w / 2 * i + f.z * o.d / 2 * j }));
  };
  const ca = corners(a), cb = corners(b);
  let min = Infinity;
  for (const o of [a, b]) for (const axis of [sideOf(o.rot), frontOf(o.rot)]) {
    const pa = ca.map(p => p.x * axis.x + p.z * axis.z), pb = cb.map(p => p.x * axis.x + p.z * axis.z);
    const ov = Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb));
    if (ov <= 0) return 0;
    min = Math.min(min, ov);
  }
  return min;
}

export interface LayoutResult {
  objects: ResolvedObject[];
  animals: ResolvedAnimal[];
  openings: ResolvedOpening[];
  lights: ResolvedLight[];
  door: { position: Vec3; wall: Wall };    // the room's main door: its outside door, else its first doorway
  warnings: string[];
  fixes: string[];                         // what the layout moved by itself to clear overlaps and blocked paths
}

// One room as layout sees it: its size is known (the floor plan or the room's type sized it).
export type RoomScene = Scene & { room: NonNullable<Scene['room']> & { size: [number, number, number] } };

// Openings in the room's own frame. Doors and openings with an explicit centre (the floor plan's connections)
// keep it; the rest are spread evenly along their wall, sliding aside where they'd overlap an explicit one.
export function resolveOpenings(scene: RoomScene): ResolvedOpening[] {
  const size = scene.room.size;
  const out: ResolvedOpening[] = [];
  // windows drawn by a `window` object carry its own size (sill, height); plain windows use the defaults
  const dims = (o: PlanOpening) => {
    if (o.kind !== 'window') return { width: o.width ?? DOOR_W, bottom: 0, height: Math.min(o.kind === 'opening' ? o.height ?? 2.4 : o.height ?? DOOR_H, size[1] - 0.3) };
    const bottom = Math.min(o.sill ?? WIN_BOTTOM, size[1] - 0.8);
    return { width: o.width ?? WIN_W, bottom, height: r4(o.height !== undefined ? Math.min(o.height, size[1] - bottom - 0.15) : Math.min(WIN_H, size[1] - bottom - 0.3)) };
  };
  const extra = (o: PlanOpening) => ({ ...(o.to ? { to: o.to } : {}), ...(o.piece ? { piece: o.piece } : {}) });
  const openingsIn = scene.room.openings as PlanOpening[];
  for (const wall of WALLS) {
    const L = wallFrame(wall, size).length;
    const full = openingsIn.find(o => o.wall === wall && o.full);
    if (full) {
      // a glass wall: corner to corner (25 cm returns), 10 cm sill, 15 cm below the ceiling
      out.push({ wall, kind: 'window', center: 0, width: r4(L - 0.5), bottom: 0.1, height: r4(size[1] - 0.25) });
      continue;
    }
    const fixed = openingsIn.filter(o => o.wall === wall && o.center !== undefined);
    for (const o of fixed) out.push({ wall, kind: o.kind, center: r4(o.center!), ...dims(o), ...extra(o) });
    const items = openingsIn.filter(o => o.wall === wall && o.center === undefined)
      .flatMap(o => Array.from({ length: o.count }, () => o));
    const taken = (c: number, w: number) => out.some(x => x.wall === wall && Math.abs(x.center - c) < (x.width + w) / 2 + 0.3);
    items.forEach((o, i) => {
      const d = dims(o);
      let c = -L / 2 + (L * (i + 0.5)) / items.length;
      for (let k = 1; taken(c, d.width) && k < 200; k++) {
        const step = Math.ceil(k / 2) * 0.1 * (k % 2 ? 1 : -1);
        const t = -L / 2 + (L * (i + 0.5)) / items.length + step;
        if (Math.abs(t) + d.width / 2 <= L / 2 - 0.1) c = t;
      }
      out.push({ wall, kind: o.kind, center: r4(c), ...d, ...extra(o) });
    });
  }
  return out;
}

export interface LayoutOptions {
  sizedFromBrief?: Set<string>;
  perObject?: Map<string, CatalogAsset & { seatAnchors?: Seat[]; parts?: Part[] }>;   // parametric models, resolved per object
  copies?: Map<string, { index: number; of: number; spacing: number }>;               // copies made by around / row / grid
  roomId?: string;                                                                     // stamped on everything placed
  capacity?: number;                                                                   // the room's capacity (default grid count)
  // wall pieces the compiler placed at a window: a `window` object at its opening, curtains and blinds over theirs
  // (`center` along the wall, `y` its bottom edge); `covers` marks curtains and blinds, which keep furniture out
  fixed?: Map<string, { wall: Wall; center: number; y: number; covers?: boolean }>;
  seed?: string;                                                                       // seeds scattered props and small turns (sceneId)
  outdoor?: OutdoorLayout;
  // floor kept free of solid things (stairs, a stairwell), room frame; ceilingHole: the stairwell above it too (no
  // ceiling lights there); entry: a way in like a doorway (the foot or the top of a stair: the 1.0 m path reaches it)
  // approach: the way to a stair's end (kept free of furniture, walked through)
  keepOut?: { id: string; x: number; z: number; w: number; d: number; ceilingHole?: boolean; entry?: boolean; approach?: boolean }[];
}

// An exterior's walkable area: rectangle or round (the ellipse inside the size); blocks are fixed solids (a hall's
// platform), clear zones are kept free of solid things (the steps up to it, paths), reach points must be reachable
// on the 1.0 m path from the gate; paths are polylines in this frame for `along`.
export interface OutdoorLayout {
  round: boolean;
  blocks: { id: string; x: number; z: number; w: number; d: number }[];
  clear: { id: string; x: number; z: number; w: number; d: number; rot: number }[];
  // kept free of scattered things only (the forecourt inside the gate, where the visitor arrives and the hero stands)
  open?: { x: number; z: number; w: number; d: number }[];
  reach: { id: string; x: number; z: number }[];
  paths: { id: string; points: [number, number][]; width: number }[];
  landmarks: { id: string; x: number; z: number; w: number; d: number; rot: number }[];   // the hall: something to stand at, face or look at
}

// Is the rotated footprint inside the walkable area (rectangle, or the ellipse inside it), `m` metres in?
export function insideArea(b: { x: number; z: number; w: number; d: number; rot: number }, hx: number, hz: number, round: boolean, m = 0.005): boolean {
  const he = halfExtents(b);
  if (b.x - he.x < -hx + m || b.x + he.x > hx - m || b.z - he.z < -hz + m || b.z + he.z > hz - m) return false;
  if (!round) return true;
  const s = sideOf(b.rot), f = frontOf(b.rot);
  return [[1, 1], [1, -1], [-1, -1], [-1, 1]].every(([i, j]) => {
    const x = b.x + s.x * b.w / 2 * i + f.x * b.d / 2 * j, z = b.z + s.z * b.w / 2 * i + f.z * b.d / 2 * j;
    return (x / (hx - m)) ** 2 + (z / (hz - m)) ** 2 <= 1;
  });
}

export function layoutScene(scene: RoomScene, catalog: Catalog, opts: LayoutOptions = {}): LayoutResult {
  const roomId = opts.roomId ?? 'room';
  const size = scene.room.size as Vec3;
  const hx = size[0] / 2, hz = size[2] / 2;
  const warnings: string[] = [];
  const assets = new Map(catalog.assets.map(a => [a.name, a]));
  const openings = resolveOpenings(scene);

  // every doorway keeps the floor in front of it clear; the main door is the outside one if the room has it
  const doorways = openings.filter(o => o.kind !== 'window');
  const entries: V2[] = (opts.keepOut ?? []).filter(k => k.entry).map(k => ({ x: k.x, z: k.z }));
  // the stair itself (and the hole upstairs): the 1.0 m path goes round it, onto it only at the foot
  const stairBlocks = (opts.keepOut ?? []).filter(k => !k.entry && !k.approach).map(k => ({ x: k.x, z: k.z, w: k.w, d: k.d, rot: 0 }));
  if (!doorways.length && !entries.length) throw new LayoutError(`room ${roomId} has no door or opening`);
  // a room reached only by stairs: its way in is the stair's end (and its "door" wall the one nearest it)
  const doorOpening = doorways.find(o => o.kind === 'door' && !o.to) ?? doorways[0] ?? null;
  const nearestWall = (p: V2): Wall => ([['west', p.x + hx], ['east', hx - p.x], ['north', p.z + hz], ['south', hz - p.z]] as [Wall, number][]).sort((a, b) => a[1] - b[1])[0][0];
  const doorFrame = doorOpening ? wallFrame(doorOpening.wall, size) : null;
  const doorPoint: V2 = doorOpening && doorFrame ? { x: doorFrame.centre.x + doorFrame.t.x * doorOpening.center, z: doorFrame.centre.z + doorFrame.t.z * doorOpening.center } : entries[0];
  const doorInside: V2 = doorFrame ? { x: doorPoint.x + doorFrame.n.x * 0.9, z: doorPoint.z + doorFrame.n.z * 0.9 } : entries[0];
  const doorWall: Wall = doorOpening ? doorOpening.wall : nearestWall(entries[0]);
  const doorZones: Body[] = doorways.map((o, k) => {
    const f = wallFrame(o.wall, size);
    const px = f.centre.x + f.t.x * o.center, pz = f.centre.z + f.t.z * o.center;
    return { id: `(door ${k})`, kind: 'object', solid: true, parent: null, y: 0, h: DOOR_H, x: px + f.n.x * DOOR_CLEAR_DEPTH / 2, z: pz + f.n.z * DOOR_CLEAR_DEPTH / 2, rot: angleOf(f.n), w: o.width + 0.3, d: DOOR_CLEAR_DEPTH };
  });
  // outdoors: the hall's platform and the zones kept clear (steps, paths) keep solid things out like a doorway does
  const out = opts.outdoor;
  for (const b of out?.blocks ?? []) doorZones.push({ id: b.id, kind: 'object', solid: true, parent: null, y: 0, h: 3, x: b.x, z: b.z, rot: 0, w: b.w + 0.2, d: b.d + 0.2 });
  for (const c of out?.clear ?? []) doorZones.push({ id: c.id, kind: 'object', solid: true, parent: null, y: 0, h: 3, x: c.x, z: c.z, rot: c.rot, w: c.w, d: c.d });
  for (const k of opts.keepOut ?? []) doorZones.push({ id: k.id, kind: 'object', solid: true, parent: null, y: 0, h: 3, x: k.x, z: k.z, rot: 0, w: k.w, d: k.d });
  const firstWindow = openings.find(o => o.kind === 'window');
  const windowInside = (): V2 => {
    if (!firstWindow) return { x: 0, z: 0 };
    const f = wallFrame(firstWindow.wall, size);
    return { x: f.centre.x + f.t.x * firstWindow.center + f.n.x * 0.7, z: f.centre.z + f.t.z * firstWindow.center + f.n.z * 0.7 };
  };

  const bodies = new Map<string, Body>();
  // outdoors, the hall can be faced and stood at like an object (it isn't one: never output, never solid here)
  for (const m of opts.outdoor?.landmarks ?? []) bodies.set(m.id, { id: m.id, kind: 'object', x: m.x, z: m.z, y: 0, rot: m.rot, w: m.w, d: m.d, h: 3, solid: false, parent: null });
  // chairs `around` a table travel with it: the table is placed (and kept clear) as if it were as big as its ring
  // of chairs, so nothing lands where the chairs will go, and the nudge moves table and chairs as one
  const aroundOf = new Map<string, string>();                       // chair id -> table id
  const pad = new Map<string, number>();                            // table id -> ring depth
  for (const o of scene.objects) if (o.around) {
    aroundOf.set(o.id, o.around);
    pad.set(o.around, Math.max(pad.get(o.around) ?? 0, (opts.perObject?.get(o.id) ?? assets.get(o.asset))!.size[2] + 0.1));
  }
  const grow = (b: Body): Body => { const p = pad.get(b.id); return p ? { ...b, w: b.w + 2 * p, d: b.d + 2 * p } : b; };
  const placedSolids = () => [...bodies.values()].filter(b => b.solid && b.parent === null);

  const insideRoom = (b: Body) => insideArea(b, hx, hz, !!out?.round);
  const clampToRoom = (b: Body) => {
    const he = halfExtents(grow(b));
    const cx = he.x * 2 < size[0] ? Math.min(Math.max(b.x, -hx + he.x + 0.01), hx - he.x - 0.01) : 0;
    const cz = he.z * 2 < size[2] ? Math.min(Math.max(b.z, -hz + he.z + 0.01), hz - he.z - 0.01) : 0;
    if (Math.abs(cx - b.x) > 0.05 || Math.abs(cz - b.z) > 0.05) warnings.push(`${b.id} didn't fit where asked and was pulled back inside the ${out ? 'walkable area' : 'room'}.`);
    b.x = cx; b.z = cz;
    // round areas: pull in along the line to the centre until the footprint is inside
    for (let k = 0; out?.round && k < 200 && !insideArea(grow(b), hx, hz, true); k++) { b.x *= 0.98; b.z *= 0.98; }
  };
  // `tight`: copies of the same row may stand close (their own spacing) but never overlap
  const blocked = (b: Body, tight: string[] = []) => {
    const B = grow(b);
    if (!insideRoom(B)) return true;
    if (!b.solid) return false;      // rugs and other flat things may sit under furniture
    if (doorZones.some(z => overlapXZ(B, z))) return true;
    // chairs don't block on their own: their table's grown footprint stands for them
    return placedSolids().some(o => o.id !== b.id && !aroundOf.has(o.id) && overlapXZ(B, grow(o), tight.includes(o.id) ? 0.01 : GAP - 0.001));
  };
  // Things on a wall that floor furniture against it must keep clear of: doorways, windows (above their sill),
  // and curtains or blinds (above their bottom edge).
  const wallBlocks = (): { wall: Wall; center: number; width: number; bottom: number; door: boolean }[] => [
    ...openings.map(o => ({ wall: o.wall, center: o.center, width: o.width, bottom: o.kind === 'window' ? o.bottom : 0, door: o.kind !== 'window' })),
    ...[...(opts.fixed ?? new Map()).entries()].filter(([, f]) => f.covers).map(([id, f]) => {
      const a = opts.perObject?.get(id);
      return { wall: f.wall, center: f.center, width: a?.size[0] ?? 1, bottom: f.y, door: false };
    }),
  ];
  const blocksOpening = (b: Body) => {
    if (!b.against) return false;
    const f = wallFrame(b.against, size);
    const along = (b.x - f.centre.x) * f.t.x + (b.z - f.centre.z) * f.t.z;
    const half = halfExtents(b);
    const halfAlong = Math.abs(f.t.x) * half.x + Math.abs(f.t.z) * half.z;
    return wallBlocks().some(o => o.wall === b.against && (o.door || b.h > o.bottom + 0.05) &&
      Math.abs(along - o.center) < o.width / 2 + halfAlong + (o.door ? 0.25 : 0.02));
  };

  const facingRot = (facing: string | undefined, from: V2, fallback: number, lateTargets: Map<string, string>, id: string): number => {
    if (facing === undefined) return fallback;
    if (facing === 'center') return Math.hypot(from.x, from.z) < 0.2 ? fallback : angleOf({ x: -from.x, z: -from.z });
    if (isWall(facing)) { const n = wallFrame(facing, size).n; return angleOf({ x: -n.x, z: -n.z }); }
    const target = facing === 'door' ? doorPoint : facing === 'window' ? windowInside() : bodies.get(facing);
    if (!target) { lateTargets.set(id, facing); return Math.hypot(from.x, from.z) < 0.2 ? fallback : angleOf({ x: -from.x, z: -from.z }); }
    return angleOf({ x: target.x - from.x, z: target.z - from.z });
  };

  // ---- objects: resolve in dependency order ----
  const byId = new Map(scene.objects.map(o => [o.id, o]));
  const animalIds = new Set(scene.animals.map(a => a.id));
  const order: SceneObject[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (o: SceneObject) => {
    if (state.get(o.id) === 'done') return;
    if (state.get(o.id) === 'visiting') throw new LayoutError(`"${o.id}" is part of a placement loop (e.g. A leftOf B and B leftOf A).`);
    state.set(o.id, 'visiting');
    const dep = o.leftOf ?? o.rightOf ?? o.near ?? o.on ?? o.around ?? o.under ?? (o.scatter && byId.has(o.scatter.area) ? o.scatter.area : undefined) ?? (o.at && byId.has(o.at) ? o.at : undefined)
      ?? (o.grid && o.facing && byId.has(o.facing) ? o.facing : undefined);   // a grid faces something placed first
    if (dep) {
      if (animalIds.has(dep)) throw new LayoutError(`"${o.id}" is placed relative to animal "${dep}"; place objects relative to objects.`);
      visit(byId.get(dep)!);
    }
    state.set(o.id, 'done');
    order.push(o);
  };
  scene.objects.forEach(visit);

  const lateFacing = new Map<string, string>();
  // things `on` a surface in a row (the default arrangement) are spread along it in scene order
  const arrangementOf = (o: SceneObject) => o.arrangement ?? 'row';
  const childCount = new Map<string, number>();
  const childIndex = new Map<string, number>();
  for (const o of scene.objects) if (o.on && arrangementOf(o) === 'row') {
    childIndex.set(o.id, childCount.get(o.on) ?? 0);
    childCount.set(o.on, (childCount.get(o.on) ?? 0) + 1);
  }
  // where each thing on a surface sits, in the surface's own frame (x to its side, z to its front), so it follows
  // the surface when the nudge or the repair moves it
  const onLocal = new Map<string, { x: number; z: number; rot: number }>();
  const onTaken = new Map<string, { x: number; z: number; r: number }[]>();   // per surface: what's already on it

  const assetOf = (o: SceneObject): CatalogAsset => {
    const a = opts.perObject?.get(o.id) ?? assets.get(o.asset);
    if (!a) throw new LayoutError(`unknown asset "${o.asset}"`); // build.ts validates names first; this is a guard
    return a;
  };

  // Things against the same wall are packed as a group, so the first one doesn't take the middle and
  // leave no room for the rest. Each gets a preferred offset along the wall; placement still checks it.
  const wallSlots = new Map<string, number>();
  for (const wall of WALLS) {
    // wall-mounted things (screens, boards) hang above furniture, so they don't take floor slots
    const items = scene.objects.filter(o => (o.against === wall || o.row === wall) && assetOf(o).mount === undefined)
      .map(o => ({ id: o.id, w: assetOf(o).size[0], h: assetOf(o).size[1], group: o.row ? o.id.replace(/-\d+$/, '') : null }));
    if (!items.length) continue;
    // copies in a row sit `spacing` apart; everything else keeps the usual gap
    const gapAfter = (k: number) => items[k + 1] && items[k].group && items[k].group === items[k + 1].group ? opts.copies?.get(items[k].id)?.spacing ?? 0.1 : GAP;
    const L = wallFrame(wall, size).length;
    const forbidden = (h: number) => wallBlocks().filter(op => op.wall === wall && (op.door || h > op.bottom + 0.05))
      .map(op => [op.center - op.width / 2 - (op.door ? 0.25 : 0.02), op.center + op.width / 2 + (op.door ? 0.25 : 0.02)] as const);
    const clear = (s0: number, s1: number, h: number) => s0 >= -L / 2 && s1 <= L / 2 && forbidden(h).every(([a, b]) => s1 <= a || s0 >= b);
    // 1. as one centred group
    const total = items.reduce((t, i, k) => t + i.w + (k < items.length - 1 ? gapAfter(k) : 0), 0);
    let cursor = -total / 2;
    const centred = items.map((i, k) => { const s0 = cursor; cursor += i.w + gapAfter(k); return { ...i, s0 }; });
    if (centred.every(i => clear(i.s0, i.s0 + i.w, i.h))) {
      for (const i of centred) wallSlots.set(i.id, i.s0 + i.w / 2);
      continue;
    }
    // 2. swept from one end into the gaps between openings, then shifted towards the middle if that stays clear
    cursor = -L / 2;
    const swept: { id: string; w: number; h: number; s0: number }[] = [];
    for (const [k, i] of items.entries()) {
      let s0 = cursor;
      while (s0 + i.w <= L / 2 && !clear(s0, s0 + i.w, i.h)) s0 += 0.05;
      if (s0 + i.w > L / 2) break;
      swept.push({ ...i, s0 });
      cursor = s0 + i.w + gapAfter(k);
    }
    if (swept.length !== items.length) continue; // doesn't fit; per-item search below will warn
    const slack = L / 2 - (swept[swept.length - 1].s0 + swept[swept.length - 1].w);
    const shift = [slack / 2, slack / 4, 0].find(d => swept.every(i => clear(i.s0 + d, i.s0 + i.w + d, i.h))) ?? 0;
    for (const i of swept) wallSlots.set(i.id, i.s0 + shift + i.w / 2);
  }

  // around: copy i of n goes to the parent's seat i (parametric tables know their seats), or evenly round the
  // parent's footprint; it faces the parent and stands just clear of its edge.
  const placeAround = (o: SceneObject, body: Body) => {
    const parent = bodies.get(o.around!)!;
    const info = opts.copies?.get(o.id) ?? { index: 0, of: 1, spacing: 0 };
    const seats = opts.perObject?.get(o.around!)?.seatAnchors;
    let lx: number, lz: number, rot: number;
    if (seats?.length) {
      const k = info.of === seats.length ? info.index : Math.round((info.index * seats.length) / info.of) % seats.length;
      ({ x: lx, z: lz, rot } = seats[k]);
    } else {
      const W = parent.w, D = parent.d, P = 2 * (W + D);
      let t = ((info.index + 0.5) / info.of) * P;
      const edges: [number, number, number, number, number][] = [   // start x, z, run x, z, length
        [-W / 2, -D / 2, 1, 0, W], [W / 2, -D / 2, 0, 1, D], [W / 2, D / 2, -1, 0, W], [-W / 2, D / 2, 0, -1, D],
      ];
      let e = edges[0];
      for (const edge of edges) { e = edge; if (t <= edge[4]) break; t -= edge[4]; }
      lx = e[0] + e[2] * t; lz = e[1] + e[3] * t;
      // facing into the parent, perpendicular to the edge: the edges run clockwise seen from above, so the inward
      // normal of a run (rx, rz) is (-rz, rx) (the north edge runs +x and faces +z)
      rot = angleOf({ x: -e[3], z: e[2] });
    }
    const out = { x: -Math.sin(rot), z: -Math.cos(rot) };       // away from the parent
    const off = body.d / 2 + 0.08;
    const px = lx + out.x * off, pz = lz + out.z * off;
    const side = sideOf(parent.rot), fwd = frontOf(parent.rot);
    body.x = parent.x + side.x * px + fwd.x * pz;
    body.z = parent.z + side.z * px + fwd.z * pz;
    body.rot = parent.rot + rot;
  };

  // ---- small things on a surface (on + arrangement) ----
  // Positions are in the surface's frame: x to its side, z to its front; rot relative to it.
  const take = (surface: string, t: { x: number; z: number; r: number }) => { if (!onTaken.has(surface)) onTaken.set(surface, []); onTaken.get(surface)!.push(t); };
  const putOn = (b: Body, parent: Body, l: { x: number; z: number; rot: number }) => {
    const side = sideOf(parent.rot), fwd = frontOf(parent.rot);
    b.x = parent.x + side.x * l.x + fwd.x * l.z;
    b.z = parent.z + side.z * l.x + fwd.z * l.z;
    b.rot = parent.rot + l.rot;
  };
  // the places to sit at a surface, in its frame (rot: the way a chair there faces, i.e. into the table): a
  // parametric table's own seats, else spots round its edge matching the chairs `around` it (or `fallback` spots)
  const seatCache = new Map<string, Seat[]>();
  const seatsOf = (surface: string, parent: Body, fallback: number): Seat[] => {
    if (seatCache.has(surface)) return seatCache.get(surface)!;
    let seats = opts.perObject?.get(surface)?.seatAnchors;
    if (!seats?.length) {
      const m = scene.objects.filter(c => c.around === surface).length || fallback;
      const W = parent.w, D = parent.d, P = 2 * (W + D);
      const edges: [number, number, number, number, number][] = [[-W / 2, -D / 2, 1, 0, W], [W / 2, -D / 2, 0, 1, D], [W / 2, D / 2, -1, 0, W], [-W / 2, D / 2, 0, -1, D]];
      seats = Array.from({ length: m }, (_, i) => {
        let t = ((i + 0.5) / m) * P, e = edges[0];
        for (const edge of edges) { e = edge; if (t <= edge[4]) break; t -= edge[4]; }
        return { x: e[0] + e[2] * t, z: e[1] + e[3] * t, rot: angleOf({ x: -e[3], z: e[2] }) };
      });
    }
    seatCache.set(surface, seats);
    return seats;
  };
  const seatIndex = (o: SceneObject, n: number) => {
    const info = opts.copies?.get(o.id) ?? { index: 0, of: 1, spacing: 0 };
    return Array.isArray(o.seats) ? ((o.seats[Math.min(info.index, o.seats.length - 1)] - 1) % n + n) % n : Math.round((info.index * n) / info.of) % n;
  };
  const DEG = Math.PI / 180;
  function placeOnSurface(o: SceneObject, a: CatalogAsset, parent: Body): { x: number; z: number; rot: number } {
    const W = parent.w, D = parent.d, rand = seeded(`${opts.seed ?? ''}|${o.id}`);
    const r = Math.hypot(a.size[0], a.size[2]) / 2;
    const fits = (x: number, z: number, rot: number, inset: number) => { const he = halfExtents({ w: a.size[0], d: a.size[2], rot }); return Math.abs(x) + he.x <= W / 2 - inset && Math.abs(z) + he.z <= D / 2 - inset; };
    const clear = (x: number, z: number, gap: number) => (onTaken.get(o.on!) ?? []).every(t => Math.hypot(t.x - x, t.z - z) >= (t.r + r) * 0.75 + gap);
    const arrangement = arrangementOf(o);
    let spot: { x: number; z: number; rot: number } | null = null;
    if (arrangement === 'atSeats') {
      // at the edge in front of the seat, facing whoever sits there; things for the same seat side by side
      const atSeats = scene.objects.filter(c => c.on === o.on && arrangementOf(c) === 'atSeats');
      const seats = seatsOf(o.on!, parent, Math.max(4, ...atSeats.map(c => opts.copies?.get(c.id)?.of ?? 1)));
      const k = seatIndex(o, seats.length), s = seats[k];
      const group = atSeats.filter(c => seatIndex(c, seats.length) === k);
      const widths = group.map(c => assetOf(c).size[0]), gap = 0.04;
      const total = widths.reduce((t, w) => t + w, 0) + gap * (group.length - 1);
      const j = group.findIndex(c => c.id === o.id);
      const lateral = -total / 2 + widths.slice(0, j).reduce((t, w) => t + w + gap, 0) + widths[j] / 2;
      const v = { x: Math.sin(s.rot), z: Math.cos(s.rot) }, u = { x: Math.cos(s.rot), z: -Math.sin(s.rot) };
      const inward = 0.06 + a.size[2] / 2;
      spot = { x: s.x + v.x * inward + u.x * lateral, z: s.z + v.z * inward + u.z * lateral, rot: s.rot + Math.PI + (rand() * 2 - 1) * 10 * DEG };
    } else if (arrangement === 'scatter') {
      // anywhere on the top at least 5 cm from its edges, apart from what's already there, turned up to ±30°
      for (let tries = 0; tries < 400 && !spot; tries++) {
        const rot = (rand() * 2 - 1) * 30 * DEG + (rand() < 0.5 ? 0 : Math.PI);
        const x = (rand() * 2 - 1) * (W / 2), z = (rand() * 2 - 1) * (D / 2);
        if (fits(x, z, rot, 0.05) && clear(x, z, 0.02)) spot = { x, z, rot };
      }
      if (!spot) warnings.push(`${o.id}: no free spot left on ${o.on}; it shares one.`);
    } else {
      // cluster: a tight group at one end or corner, each turned a little
      const ax = ({ 'left-end': -1, 'right-end': 1, 'front-left': -1, 'front-right': 1, 'back-left': -1, 'back-right': 1 } as Record<string, number>)[o.anchor ?? 'center'] ?? 0;
      const az = ({ 'front-edge': 1, 'back-edge': -1, 'front-left': 1, 'front-right': 1, 'back-left': -1, 'back-right': -1 } as Record<string, number>)[o.anchor ?? 'center'] ?? 0;
      const cx = ax * (W / 2 - 0.05 - r), cz = az * (D / 2 - 0.05 - r);
      search: for (let ring = 0; ring <= 40; ring++) {
        const steps = ring ? ring * 8 : 1;
        for (let k = 0; k < steps; k++) {
          const ang = (k / steps) * Math.PI * 2, x = cx + Math.sin(ang) * ring * 0.02, z = cz + Math.cos(ang) * ring * 0.02;
          const rot = (rand() * 2 - 1) * 15 * DEG;
          if (fits(x, z, rot, 0.03) && clear(x, z, 0.005)) { spot = { x, z, rot }; break search; }
        }
      }
      if (!spot) warnings.push(`${o.id}: no room left at the ${o.anchor ?? 'center'} of ${o.on}; it shares a spot.`);
    }
    spot ??= { x: 0, z: 0, rot: 0 };
    take(o.on!, { x: spot.x, z: spot.z, r });
    return spot;
  }

  // grid: rows and columns facing `facing` (a wall or an object; default the room's longer wall ahead of the
  // main door), with a 2 m front zone (teacher, board) when the room allows. Row 0 is the front row.
  const gridBlocks = new Map<string, { cols: number; rows: number; dir: V2; side: V2; cx: number; cz: number; px: number; pz: number; rot: number }>();
  const gridBlock = (o: SceneObject, a: CatalogAsset) => {
    const base = o.id.replace(/-\d+$/, '');
    if (gridBlocks.has(base)) return gridBlocks.get(base)!;
    const info = opts.copies?.get(o.id) ?? { index: 0, of: 1, spacing: 0 };
    const n = info.of, g = o.grid!;
    // direction the copies face, snapped to the nearest wall
    let dir: V2;
    const f = o.facing;
    if (f && isWall(f)) { const nn = wallFrame(f, size).n; dir = { x: -nn.x, z: -nn.z }; }
    else if (f && bodies.has(f)) { const t = bodies.get(f)!; dir = Math.abs(t.x) > Math.abs(t.z) ? { x: Math.sign(t.x) || 1, z: 0 } : { x: 0, z: Math.sign(t.z) || 1 }; }
    else dir = size[0] >= size[2] ? { x: 0, z: -1 } : { x: -1, z: 0 };
    const side = { x: -dir.z, z: dir.x };
    const across = Math.abs(side.x) * size[0] + Math.abs(side.z) * size[2];   // room width across the rows
    const deep = Math.abs(dir.x) * size[0] + Math.abs(dir.z) * size[2];
    const aisle = g.aisle ?? 0.6, rowGap = g.rowGap ?? 0.35;
    let cols = g.cols ?? deskGrid(n).cols;
    while (cols > 1 && cols * a.size[0] + (cols - 1) * aisle > across - 1.2) cols--;
    const rows = Math.ceil(n / cols);
    const blockW = cols * a.size[0] + (cols - 1) * aisle, blockD = rows * a.size[2] + (rows - 1) * rowGap;
    if (blockW > across - 0.4) warnings.push(`${base}: ${cols} columns don't fit across the room (${blockW.toFixed(1)} m of ${across.toFixed(1)} m); make the room wider or use fewer.`);
    const room = deep - blockD;
    const front = Math.min(2.0, Math.max(0.9, room - 0.9));            // front zone, leaving 0.9 m behind the back row
    if (room < 1.8) warnings.push(`${base}: ${rows} rows leave only ${room.toFixed(1)} m of the room's depth free; make the room deeper or use fewer.`);
    const along = deep / 2 - front - blockD / 2;                         // block centre, along dir
    const px = a.size[0] + aisle, pz = a.size[2] + rowGap;
    // keep doorways clear: try the block where it is, then slid sideways or back a little, and take the first
    // spot where no copy stands in front of a doorway
    const latSlack = Math.max(0, (across - blockW) / 2 - 0.15), alongSlack = Math.max(0, Math.min(front - 0.9, 0.6));
    const tries: [number, number][] = [[0, 0]];
    for (let k = 1; k <= 12; k++) for (const sgn of [1, -1]) { const d = k * 0.1; if (d <= latSlack) tries.push([sgn * d, 0]); }
    for (let k = 1; k <= 6; k++) { const d = k * 0.1; if (d <= alongSlack) tries.push([0, d]); }
    const at = (lat0: number, al0: number, i: number) => {
      const r = Math.floor(i / cols), inRow = Math.min(cols, n - r * cols), c = i % cols;
      const lat = lat0 + (c - (inRow - 1) / 2) * px, fwd = al0 + ((rows - 1) / 2 - r) * pz;
      return { x: dir.x * along + side.x * lat + dir.x * fwd, z: dir.z * along + side.z * lat + dir.z * fwd };
    };
    const clear = ([l, f]: [number, number]) => Array.from({ length: n }, (_, i) => i).every(i => {
      const p = at(l, f, i);
      const b: Body = { id: 'probe', kind: 'object', x: p.x, z: p.z, y: 0, rot: angleOf(dir), w: a.size[0], d: a.size[2], h: a.size[1], solid: true, parent: null };
      return !doorZones.some(z => overlapXZ(b, z));
    });
    const [lat0, al0] = tries.find(clear) ?? [0, 0];
    const block = { cols, rows, dir, side, cx: dir.x * along + side.x * lat0 + dir.x * al0, cz: dir.z * along + side.z * lat0 + dir.z * al0, px, pz, rot: angleOf(dir) };
    gridBlocks.set(base, block);
    return block;
  };
  const placeGrid = (o: SceneObject, a: CatalogAsset, body: Body) => {
    const b = gridBlock(o, a);
    const info = opts.copies?.get(o.id) ?? { index: 0, of: 1, spacing: 0 };
    const r = Math.floor(info.index / b.cols), inRow = Math.min(b.cols, info.of - r * b.cols), c = info.index % b.cols;
    const lat = (c - (inRow - 1) / 2) * b.px;                          // a short last row is centred
    const fwd = ((b.rows - 1) / 2 - r) * b.pz;
    body.x = b.cx + b.side.x * lat + b.dir.x * fwd;
    body.z = b.cz + b.side.z * lat + b.dir.z * fwd;
    body.rot = b.rot;
  };

  // ---- exteriors: along a path, under a tree, scattered ----
  // along: copies in pairs facing each other across the path (an odd one out at the end), evenly over its length
  // or `spacing` apart, standing just off its edge; slid along it when something's in the way
  const placeAlong = (o: SceneObject, body: Body) => {
    const path = out?.paths.find(p => p.id === o.along);
    const info = opts.copies?.get(o.id) ?? { index: 0, of: 1, spacing: 0 };
    if (!path) { warnings.push(`${o.id}: no path "${o.along}"`); return; }
    const segs = path.points.slice(1).map((p, i) => { const a = path.points[i]; return { a, b: p, len: Math.hypot(p[0] - a[0], p[1] - a[1]) }; });
    const L = segs.reduce((t, s) => t + s.len, 0);
    const at = (t: number) => {
      let left = Math.min(Math.max(t, 0), L);
      for (const s of segs) {
        if (left <= s.len || s === segs[segs.length - 1]) {
          const k = s.len ? left / s.len : 0, ux = s.len ? (s.b[0] - s.a[0]) / s.len : 1, uz = s.len ? (s.b[1] - s.a[1]) / s.len : 0;
          return { x: s.a[0] + (s.b[0] - s.a[0]) * k, z: s.a[1] + (s.b[1] - s.a[1]) * k, ux, uz };
        }
        left -= s.len;
      }
      return { x: path.points[0][0], z: path.points[0][1], ux: 1, uz: 0 };
    };
    const stations = Math.ceil(info.of / 2), station = Math.floor(info.index / 2), side = info.index % 2 ? 1 : -1;
    // keep clear of the ends (the gate and the steps): 1.5 m in from each
    const run = Math.max(0, L - 3), step = info.spacing > 0 ? info.spacing : stations > 1 ? run / (stations - 1) : 0;
    const total = step * (stations - 1);
    const t0 = 1.5 + Math.max(0, (run - total) / 2) + step * station;
    const off = path.width / 2 + 0.35 + Math.max(body.w, body.d) / 2;
    for (let k = 0; k <= 20; k++) {
      const p = at(t0 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.1);
      const nx = -p.uz * side, nz = p.ux * side;       // to this side of the path
      body.x = p.x + nx * off; body.z = p.z + nz * off;
      body.rot = angleOf({ x: -nx, z: -nz });
      if (!blocked(body)) return;
    }
    const p = at(t0), nx = -p.uz * side, nz = p.ux * side;
    body.x = p.x + nx * off; body.z = p.z + nz * off; body.rot = angleOf({ x: -nx, z: -nz });
    warnings.push(`${o.id}: no clear spot beside ${o.along} at its place in the row; it overlaps something.`);
  };
  // under: beneath a tree's canopy, beside the trunk on the side facing the middle of the area, facing out
  const placeUnder = (o: SceneObject, a: CatalogAsset, body: Body) => {
    const ref = bodies.get(o.under!)!, refAsset = assetOf(byId.get(o.under!)!);
    if (!refAsset.trunk) warnings.push(`${o.id} is under ${o.under}, which isn't a tree; placed beside it.`);
    const r = (refAsset.trunk ?? Math.max(ref.w, ref.d)) / 2 + 0.45 + Math.max(a.size[0], a.size[2]) / 2;
    const toMid = Math.atan2(-ref.x, -ref.z);
    for (let k = 0; k < 16; k++) {
      const ang = toMid + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 8);
      body.x = ref.x + Math.sin(ang) * r; body.z = ref.z + Math.cos(ang) * r;
      body.rot = facingRot(o.facing, body, ang, lateFacing, o.id);
      if (!blocked(body)) return;
    }
    spiralToFree(body, blocked);
    warnings.push(`${o.id}: no free spot right under ${o.under}; it went to the nearest one.`);
  };
  // scatter: seeded spots in the area, apart from each other and from everything solid
  const scattered: Body[] = [];
  const placeScatter = (o: SceneObject, body: Body) => {
    const sc = o.scatter!, rand = seeded(`${opts.seed ?? ''}|${o.id}`);
    const ref = bodies.get(sc.area);
    const gap = Math.max(0.3, Math.max(body.w, body.d) * 0.6);
    const pick = (): V2 => {
      if (ref) { const ang = rand() * Math.PI * 2, rr = Math.max(ref.w, ref.d) / 2 + 0.5 + rand() * (sc.radius ?? 3); return { x: ref.x + Math.sin(ang) * rr, z: ref.z + Math.cos(ang) * rr }; }
      if (sc.area === 'center') return { x: (rand() * 2 - 1) * hx * 0.4, z: (rand() * 2 - 1) * hz * 0.4 };
      if (sc.area === 'edge') {
        // a band 0.8–4 m in from the boundary
        const ang = rand() * Math.PI * 2, inset = 0.8 + rand() * 3.2;
        if (out?.round) return { x: Math.sin(ang) * (hx - inset), z: Math.cos(ang) * (hz - inset) };
        const side = Math.floor(rand() * 4), t = rand() * 2 - 1;
        return side === 0 ? { x: t * (hx - inset), z: -hz + inset } : side === 1 ? { x: t * (hx - inset), z: hz - inset } : side === 2 ? { x: hx - inset, z: t * (hz - inset) } : { x: -hx + inset, z: t * (hz - inset) };
      }
      return { x: (rand() * 2 - 1) * (hx - 0.8), z: (rand() * 2 - 1) * (hz - 0.8) };
    };
    const apart = (b: Body) => scattered.every(s => Math.hypot(s.x - b.x, s.z - b.z) >= (Math.max(s.w, s.d) + Math.max(b.w, b.d)) / 2 + gap);
    // a tree's canopy stays out of a hall's roof (which overhangs its platform by about 0.8 m)
    const a = assetOf(o), canopy = a.trunk ? Math.max(a.size[0], a.size[2]) * 0.45 : 0;
    const clearOfRoof = (b: Body) => !canopy || (out?.blocks ?? []).every(k => Math.hypot(Math.max(0, Math.abs(b.x - k.x) - k.w / 2), Math.max(0, Math.abs(b.z - k.z) - k.d / 2)) >= canopy + 0.8);
    let ok = false;
    for (let tries = 0; tries < 400 && !ok; tries++) {
      const p = pick();
      body.x = p.x; body.z = p.z; body.rot = rand() * Math.PI * 2;
      if (o.facing) body.rot = facingRot(o.facing, body, body.rot, lateFacing, o.id);
      const open = (out?.open ?? []).every(k => Math.abs(body.x - k.x) > k.w / 2 + Math.max(body.w, body.d) / 2 || Math.abs(body.z - k.z) > k.d / 2 + Math.max(body.w, body.d) / 2);
      ok = open && !blocked(body) && apart(body) && clearOfRoof(body) && (body.solid || !doorZones.some(z => overlapXZ(body, z)));
    }
    if (!ok) warnings.push(`${o.id}: no free spot left in the ${ref ? `area round ${sc.area}` : sc.area} area; it shares one.`);
    scattered.push(body);
  };

  for (const o of order) {
    const a = assetOf(o);
    // a tree stands on its trunk: only that is solid, the canopy overhangs whatever is near
    const body: Body = { id: o.id, kind: 'object', x: 0, z: 0, y: 0, rot: 0, w: a.trunk ?? a.size[0], d: a.trunk ?? a.size[2], h: a.size[1], solid: a.solid, parent: null, ...(a.surfaceHeight !== undefined ? { top: a.surfaceHeight } : {}) };
    const siblings = o.row || o.around || o.grid ? scene.objects.filter(x => x.id !== o.id && x.id.replace(/-\d+$/, '') === o.id.replace(/-\d+$/, '')).map(x => x.id) : [];

    const fixedAt = opts.fixed?.get(o.id);
    if (fixedAt) {
      // a window, or curtains / blinds over one: the compiler already knows where (at its window)
      const f = wallFrame(fixedAt.wall, size);
      body.against = fixedAt.wall; body.rot = angleOf(f.n); body.solid = false; body.mounted = true;
      body.x = f.centre.x + f.t.x * fixedAt.center; body.z = f.centre.z + f.t.z * fixedAt.center; body.y = fixedAt.y;
    } else if (o.on) {
      const parent = bodies.get(o.on)!;
      const pa = assetOf(byId.get(o.on)!);
      if (!pa.surface) warnings.push(`${o.id} is on ${o.on}, which isn't a surface (${pa.name}); it may look odd.`);
      body.parent = o.on;
      body.solid = false;
      if (arrangementOf(o) === 'row') {
        const k = childCount.get(o.on)!, i = childIndex.get(o.id)!;
        const usable = parent.w * 0.7;
        const offset = k > 1 ? -usable / 2 + (usable * (i + 0.5)) / k : 0;
        const side = sideOf(parent.rot);
        body.x = parent.x + side.x * offset;
        body.z = parent.z + side.z * offset;
        body.rot = facingRot(o.facing, body, parent.rot, lateFacing, o.id);
        onLocal.set(o.id, { x: offset, z: 0, rot: body.rot - parent.rot });
        take(o.on, { x: offset, z: 0, r: Math.hypot(a.size[0], a.size[2]) / 2 });
      } else if (arrangementOf(o) !== 'scatter') onLocal.set(o.id, placeOnSurface(o, a, parent));
      // scattered things go last, round whatever else is on the surface
      if (onLocal.has(o.id)) putOn(body, parent, onLocal.get(o.id)!);
      body.y = parent.y + (parent.top ?? parent.h);
      if (a.size[0] > parent.w + 0.01 || a.size[2] > parent.d + 0.01) warnings.push(`${o.id} (${a.size[0].toFixed(2)} × ${a.size[2].toFixed(2)} m) is bigger than the top of ${o.on}.`);
    } else if (o.grid) {
      placeGrid(o, a, body);
      if (!insideRoom(body)) clampToRoom(body);
      if (body.solid && doorZones.some(z => overlapXZ(body, z))) warnings.push(`${o.id} stands in front of a doorway; use fewer in the grid or a bigger room.`);
    } else if (o.around) {
      placeAround(o, body);
      if (!insideRoom(body)) { clampToRoom(body); }
      else if (body.solid && placedSolids().some(b => b.id !== o.around && !siblings.includes(b.id) && overlapXZ(body, b, 0.01))) {
        warnings.push(`${o.id} around ${o.around} runs into something; give ${o.around} more space.`);
      }
    } else if (o.against && a.mount !== undefined) {
      // wall-mounted: centred on the wall at its mounting height, clear of openings and other mounted things
      const wall = o.against;
      const f = wallFrame(wall, size);
      body.against = wall; body.rot = angleOf(f.n); body.solid = false; body.mounted = true;
      let y = a.mount;
      if (y + a.size[1] > size[1] - 0.05) { y = Math.max(0.3, size[1] - 0.05 - a.size[1]); warnings.push(`${o.id} is too tall for its mounting height under this ceiling; hung at ${y.toFixed(2)} m.`); }
      body.y = y;
      const depth = a.size[2] / 2 + WALL_GAP;
      const along = (b: Body) => (b.x - f.centre.x) * f.t.x + (b.z - f.centre.z) * f.t.z;
      const place = (sv: number) => { body.x = f.centre.x + f.n.x * depth + f.t.x * sv; body.z = f.centre.z + f.n.z * depth + f.t.z * sv; };
      const covers = [...(opts.fixed ?? new Map()).entries()].filter(([, c]) => c.covers && c.wall === wall)
        .map(([id, c]) => ({ center: c.center, width: opts.perObject?.get(id)?.size[0] ?? 1, bottom: c.y, top: c.y + (opts.perObject?.get(id)?.size[1] ?? 1) }));
      const clash = (sv: number) => Math.abs(sv) + a.size[0] / 2 > f.length / 2
        || openings.some(op => op.wall === wall && y < op.bottom + op.height && y + a.size[1] > op.bottom && Math.abs(sv - op.center) < op.width / 2 + a.size[0] / 2 + 0.05)
        || covers.some(c => y < c.top && y + a.size[1] > c.bottom && Math.abs(sv - c.center) < c.width / 2 + a.size[0] / 2 + 0.05)
        || [...bodies.values()].some(b => b.mounted && b.against === wall && y < b.y + b.h && y + a.size[1] > b.y && Math.abs(along(b) - sv) < (b.w + a.size[0]) / 2 + 0.1);
      let sv = 0, ok = false;
      for (let step = 0; step <= Math.ceil(f.length / 0.05); step++) {
        sv = (step % 2 === 0 ? 1 : -1) * Math.ceil(step / 2) * 0.05;
        if (!clash(sv)) { ok = true; break; }
      }
      place(ok ? sv : 0);
      if (!ok) warnings.push(`No free wall space for ${o.id} on the ${wall} wall (windows, doors or other mounted things are in the way).`);
    } else if (o.against || o.row) {
      const wall = (o.against ?? o.row)!;
      const f = wallFrame(wall, size);
      body.against = wall;
      body.rot = angleOf(f.n);
      const depth = a.size[2] / 2 + WALL_GAP;
      const place = (s: number) => { body.x = f.centre.x + f.n.x * depth + f.t.x * s; body.z = f.centre.z + f.n.z * depth + f.t.z * s; };
      let ok = false;
      const packed = wallSlots.get(o.id);
      if (packed !== undefined) { place(packed); ok = !blocked(body, siblings) && !blocksOpening(body); }
      for (let step = 0; !ok && step <= Math.ceil(f.length / 0.05); step++) {
        const s = (step % 2 === 0 ? 1 : -1) * Math.ceil(step / 2) * 0.05;
        place(s);
        if (!blocked(body, siblings) && !blocksOpening(body)) { ok = true; break; }
      }
      if (!ok) {
        place(0);
        warnings.push(`No free space for ${o.id} along the ${wall} wall; it overlaps something. Use a smaller asset, another wall, or remove something.`);
      }
      if (o.facing) warnings.push(`${o.id} has both ${o.row ? 'row' : 'against'} and facing; things against a wall face into the room, so facing is ignored.`);
    } else if (o.leftOf || o.rightOf) {
      const ref = bodies.get((o.leftOf ?? o.rightOf)!)!;
      const dir = o.leftOf ? -1 : 1;
      const side = sideOf(ref.rot), fwd = frontOf(ref.rot);
      body.rot = ref.rot;
      // rotation from `facing` decides whether we line up backs (same facing) or sit in line with ref's front
      const probe = { x: ref.x + side.x * dir * ref.w, z: ref.z + side.z * dir * ref.w };
      body.rot = facingRot(o.facing, probe, ref.rot, lateFacing, o.id);
      const turned = Math.abs(Math.sin(body.rot - ref.rot)) > 0.2 || Math.cos(body.rot - ref.rot) < 0;
      // Same facing: stand beside ref with backs lined up (a bookcase next to a bookcase).
      // Turned (e.g. facing the room): stand in front of ref's front plane, flanking its side, the way
      // fireside chairs flank a hearth; that leaves the middle in front of ref free.
      const at = (extra: number) => {
        const he = halfExtents(body);
        const across = Math.abs(side.x) * he.x + Math.abs(side.z) * he.z;
        const deep = Math.abs(fwd.x) * he.x + Math.abs(fwd.z) * he.z;
        const lateral = (turned ? ref.w / 2 + across * 0.8 : ref.w / 2 + across + GAP) + extra;
        const forward = (turned ? ref.d / 2 + deep + GAP : -ref.d / 2 + deep) + (turned ? extra * 0.5 : 0);
        body.x = ref.x + side.x * dir * lateral + fwd.x * forward;
        body.z = ref.z + side.z * dir * lateral + fwd.z * forward;
        if (turned) body.rot = facingRot(o.facing, body, ref.rot, lateFacing, o.id);
      };
      if (ref.against && !turned) body.against = ref.against;
      let placed = false;
      for (let extra = 0; extra <= 1.5 && !placed; extra += 0.05) { at(extra); placed = !blocked(body); }
      // turned items may slide back towards ref's middle when the outside runs into a wall
      if (!placed && turned) for (let inward = 0.05; inward <= 0.6 && !placed; inward += 0.05) { at(-inward); placed = !blocked(body); }
      if (!placed) {
        at(0);
        spiralToFree(body, blocked);
        if (blocked(body)) { clampToRoom(body); warnings.push(`No free space ${o.leftOf ? 'left' : 'right'} of ${ref.id} for ${o.id}; it overlaps something.`); }
        else warnings.push(`${o.id} didn't fit ${o.leftOf ? 'left' : 'right'} of ${ref.id} and went to the nearest free spot.`);
      }
    } else if (o.near) {
      const ref = bodies.get(o.near)!;
      const side = sideOf(ref.rot), fwd = frontOf(ref.rot);
      body.rot = facingRot(o.facing, ref, ref.rot, lateFacing, o.id);
      const he = halfExtents(body);
      const rw = ref.w / 2, rd = ref.d / 2;
      const across = Math.abs(side.x) * he.x + Math.abs(side.z) * he.z;
      const deep = Math.abs(fwd.x) * he.x + Math.abs(fwd.z) * he.z;
      const candidates: [number, number][] = [
        [rw + across + GAP, 0], [-(rw + across + GAP), 0],
        [rw + across + GAP, rd + deep + GAP], [-(rw + across + GAP), rd + deep + GAP],
        [0, rd + deep + GAP], [rw + across + GAP, -(rd - deep)], [-(rw + across + GAP), -(rd - deep)],
      ];
      let placed = false;
      for (const [lat, fw] of candidates) {
        body.x = ref.x + side.x * lat + fwd.x * fw;
        body.z = ref.z + side.z * lat + fwd.z * fw;
        if (o.facing) body.rot = facingRot(o.facing, body, ref.rot, lateFacing, o.id);
        if (!blocked(body)) { placed = true; break; }
      }
      if (!placed) {
        body.x = ref.x + side.x * (rw + across + GAP);
        body.z = ref.z + side.z * (rw + across + GAP);
        spiralToFree(body, blocked);
        if (blocked(body)) { clampToRoom(body); warnings.push(`No free space near ${ref.id} for ${o.id}; it overlaps something.`); }
        else warnings.push(`${o.id} didn't fit right beside ${ref.id} and went to the nearest free spot.`);
      }
    } else if (o.along) {
      placeAlong(o, body);
    } else if (o.under) {
      placeUnder(o, a, body);
    } else if (o.scatter) {
      placeScatter(o, body);
    } else if (o.at && out?.paths.some(p => p.id === o.at)) {
      // on a path, a quarter of the way along (at least 2.5 m in), facing back along it (a torii over the approach)
      const path = out.paths.find(p => p.id === o.at)!;
      const [a, b] = [path.points[0], path.points[1] ?? path.points[0]];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, t = Math.min(len, Math.max(2.5, len * 0.25));
      body.x = a[0] + ((b[0] - a[0]) * t) / len; body.z = a[1] + ((b[1] - a[1]) * t) / len;
      body.rot = o.facing ? facingRot(o.facing, body, 0, lateFacing, o.id) : angleOf({ x: a[0] - b[0], z: a[1] - b[1] });
      if (body.solid && blocked(body)) warnings.push(`${o.id} stands on ${o.at}; a solid thing there blocks the path (make it walk-through or put it beside the path).`);
    } else if (o.at) {
      const p = landmarkPoint(o.at, bodies, doorInside, windowInside);
      body.x = p.x; body.z = p.z;
      if (bodies.has(o.at)) {
        const ref = bodies.get(o.at)!, fwd = frontOf(ref.rot);
        const he = halfExtents(body);
        body.x = ref.x + fwd.x * (ref.d / 2 + Math.max(he.x, he.z) + 0.3);
        body.z = ref.z + fwd.z * (ref.d / 2 + Math.max(he.x, he.z) + 0.3);
      }
      body.rot = facingRot(o.facing, body, 0, lateFacing, o.id);
      if (body.solid && blocked(body)) spiralToFree(body, blocked);
      clampToRoom(body);
    }
    bodies.set(o.id, body);
  }
  // scattered small things, now that everything else on their surfaces is placed
  for (const o of order) if (o.on && arrangementOf(o) === 'scatter') {
    const body = bodies.get(o.id)!, parent = bodies.get(o.on)!;
    onLocal.set(o.id, placeOnSurface(o, assetOf(o), parent));
    putOn(body, parent, onLocal.get(o.id)!);
  }

  // ---- animals ----
  for (const c of scene.animals) {
    const spec = catalog.animals.find(x => x.name === c.animal)!;
    const h = spec.height * c.scale;
    const body: Body = { id: c.id, kind: 'animal', x: 0, z: 0, y: 0, rot: 0, w: spec.footprint[0] * c.scale, d: spec.footprint[1] * c.scale, h, solid: true, parent: null };
    const face = () => { body.rot = facingRot(c.facing, body, angleOf({ x: -body.x, z: -body.z }), lateFacing, c.id); };
    // the door zone only keeps furniture out; an animal may lie in the doorway
    const animalBlocked = (b: Body) => !insideRoom(b) || placedSolids().some(o => o.id !== b.id && overlapXZ(b, o, 0.02));
    const anchor = (c.at ?? c.near)!;
    const p = landmarkPoint(anchor, bodies, doorInside, windowInside);
    body.x = p.x; body.z = p.z;
    const ref = anchor === 'door' ? undefined : bodies.get(anchor);
    if (ref) {
      // at an object: in front of it; near an object: beside it
      const fwd = frontOf(ref.rot), side = sideOf(ref.rot);
      if (c.near) { body.x = ref.x + side.x * (ref.w / 2 + body.w / 2 + 0.15); body.z = ref.z + side.z * (ref.w / 2 + body.w / 2 + 0.15); }
      else { body.x = ref.x + fwd.x * (ref.d / 2 + body.d / 2 + 0.12); body.z = ref.z + fwd.z * (ref.d / 2 + body.d / 2 + 0.12); }
    }
    face();
    if (animalBlocked(body)) { spiralToFree(body, b => { face(); return animalBlocked(b); }); face(); }
    clampToRoom(body);
    bodies.set(c.id, body);
  }

  // ---- facings that pointed at things placed later ----
  for (const [id, target] of lateFacing) {
    const b = bodies.get(id)!, t = bodies.get(target);
    if (t) b.rot = angleOf({ x: t.x - b.x, z: t.z - b.z });
  }

  // ---- nudge remaining overlaps apart (floor solids only; animals move before furniture; a table moves with
  // its ring of chairs, which follow it afterwards) ----
  const floor = () => [...bodies.values()].filter(b => b.solid && b.parent === null);
  for (let iter = 0; iter < 30; iter++) {
    let moved = false;
    const list = floor().filter(b => !aroundOf.has(b.id));
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      const ov = overlapXZ(grow(a), grow(b), 0.01);
      if (!ov) continue;
      const mover = b.kind === 'animal' ? b : a.kind === 'animal' ? a : b;
      const other = mover === a ? b : a;
      const pushAlongX = mover.against ? Math.abs(wallFrame(mover.against, size).t.x) > 0.5 : ov.x < ov.z;
      if (pushAlongX) mover.x += Math.sign(mover.x - other.x || 1) * (ov.x + 0.005);
      else mover.z += Math.sign(mover.z - other.z || 1) * (ov.z + 0.005);
      const before = { x: mover.x, z: mover.z };
      const he = halfExtents(grow(mover));
      mover.x = Math.min(Math.max(mover.x, -hx + he.x + 0.01), hx - he.x - 0.01);
      mover.z = Math.min(Math.max(mover.z, -hz + he.z + 0.01), hz - he.z - 0.01);
      if (before.x !== mover.x || before.z !== mover.z) { /* hit a wall; the other pairing may resolve it next pass */ }
      moved = true;
    }
    if (!moved) break;
  }

  // chairs around a table follow it after nudging
  for (const o of order) if (o.around) placeAround(o, bodies.get(o.id)!);

  // children follow their parents after nudging
  for (const o of order) if (o.on) {
    const parent = bodies.get(o.on)!, child = bodies.get(o.id)!;
    putOn(child, parent, onLocal.get(o.id)!);
    child.y = parent.y + (parent.top ?? parent.h);
  }

  // ---- repair: overlaps and blocked paths still left, fixed here by moving whole pieces (a table with its chairs
  // and what stands on it) to the nearest spot that clears them, instead of failing the build ----
  const fixes = repair();
  // placement notes about overlaps that are gone now (the nudge or the repair sorted them out) would only mislead
  {
    const s = [...bodies.values()].filter(b => b.solid && b.parent === null && !b.mounted);
    const clear = s.every((a, i) => s.slice(i + 1).every(b => penetrationXZ(a, b) <= 0.02));
    if (clear) for (let i = warnings.length - 1; i >= 0; i--) if (/it overlaps something|pulled back inside the room|runs into something/.test(warnings[i])) warnings.splice(i, 1);
  }
  function repair(): string[] {
    const done: string[] = [];
    // only pieces placed freely (at / near / leftOf / rightOf) move; things against walls, in rows or grids stay
    const units = order.filter(o => (o.at || o.near || o.leftOf || o.rightOf) && !o.on && !opts.fixed?.has(o.id) && bodies.get(o.id)!.solid)
      .map(o => ({ id: o.id, members: [o.id, ...scene.objects.filter(c => c.around === o.id || c.on === o.id).map(c => c.id)] }));
    if (!units.length) return done;
    const solidsNow = () => [...bodies.values()].filter(b => b.solid && b.parent === null && !b.mounted);
    const clashes = (): [string, string][] => {
      const s = solidsNow(), found: [string, string][] = [];
      for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) if (penetrationXZ(s[i], s[j]) > 0.02) found.push([s[i].id, s[j].id]);
      for (const b of s) { if (!insideArea(b, hx + 0.02, hz + 0.02, !!opts.outdoor?.round, 0)) found.push([b.id, opts.outdoor ? 'the edge' : 'the wall']); }
      return found;
    };
    const pathProblem = (): string | null => {
      const objects = [...bodies.values()].filter(b => b.kind === 'object').map(b => ({ id: b.id, position: [b.x, b.y, b.z], rotationY: b.rot, size: [b.w, b.h, b.d], solid: b.solid && b.parent === null && !b.mounted, parent: b.parent, mounted: b.mounted, surfaceY: null }) as unknown as ResolvedObject);
      const animals = [...bodies.values()].filter(b => b.kind === 'animal').map(b => ({ id: b.id, position: [b.x, 0, b.z], rotationY: b.rot, footprint: [b.w, b.d], height: b.h }) as unknown as ResolvedAnimal);
      const c = geometryChecks({ size, objects, animals, openings, outdoor: out, entries, stairBlocks }).find(x => x.name === 'blockedPath')!;
      return c.pass ? null : c.detail;
    };
    const shift = (u: { members: string[] }, dx: number, dz: number) => { for (const id of u.members) { const b = bodies.get(id)!; b.x += dx; b.z += dz; } };
    const roomFor = (u: { id: string; members: string[] }) => {
      const B = grow(bodies.get(u.id)!);
      if (!insideRoom(B) || doorZones.some(z => overlapXZ(B, z))) return false;
      return solidsNow().every(o => u.members.includes(o.id) || aroundOf.has(o.id) || !overlapXZ(B, grow(o), 0.3));
    };
    const compass = (dx: number, dz: number) => [Math.abs(dz) > 0.05 ? (dz < 0 ? 'north' : 'south') : '', Math.abs(dx) > 0.05 ? (dx > 0 ? 'east' : 'west') : ''].filter(Boolean).join('-');
    let clash = clashes(), blockedBy = pathProblem();
    for (let round = 0; round < 6 && (clash.length || blockedBy); round++) {
      const involved = units.filter(u => clash.some(([a, b]) => u.members.includes(a) || u.members.includes(b)));
      const area = (u: { id: string }) => { const b = grow(bodies.get(u.id)!); return b.w * b.d; };
      // of a clashing pair, the piece placed later moves first: it was placed relative to the other (a plant near the
      // fridge moves, not the fridge)
      const placedAt = (u: { id: string }) => order.findIndex(o => o.id === u.id);
      const dependentsFirst = (list: typeof units) => [...list].sort((a, b) => placedAt(b) - placedAt(a));
      const tryOrder = blockedBy ? [...dependentsFirst(involved), ...units.filter(u => !involved.includes(u)).sort((a, b) => area(b) - area(a))] : dependentsFirst(involved);
      let fixedOne = false;
      for (const u of tryOrder) {
        const root = bodies.get(u.id)!, ox = root.x, oz = root.z;
        const isInvolved = involved.includes(u);
        const partners = [...new Set(clash.filter(([a, b]) => u.members.includes(a) || u.members.includes(b)).flatMap(p => p).filter(id => !u.members.includes(id)))];
        let evals = 0;
        // a piece lined up along a wall (a fridge beside the counters) only slides along it
        const along = root.against ? wallFrame(root.against, size).t : null;
        search: for (let r = 0.1; r <= 6.01; r += 0.1) {
          const steps = along ? 2 : Math.max(8, Math.round(r * 12));
          for (let k = 0; k < steps; k++) {
            const ang = (k / steps) * Math.PI * 2;
            if (along) shift(u, ox + along.x * r * (k ? -1 : 1) - root.x, oz + along.z * r * (k ? -1 : 1) - root.z);
            else shift(u, ox + Math.sin(ang) * r - root.x, oz + Math.cos(ang) * r - root.z);
            if (!roomFor(u)) continue;
            if (++evals > 300) break search;
            const c2 = clashes(), p2 = pathProblem();
            const mine = c2.some(([a, b]) => u.members.includes(a) || u.members.includes(b));
            const ok = isInvolved
              ? !mine && c2.length < clash.length && (!p2 || p2 === blockedBy)
              : !p2 && c2.length <= clash.length;
            if (ok) { fixedOne = true; break search; }
          }
        }
        if (fixedOne) {
          const chairs = scene.objects.filter(c => c.around === u.id).length;
          const why = isInvolved ? `it overlapped ${partners.join(', ')}` : `it blocked the walking path (${blockedBy})`;
          done.push(`moved ${u.id}${chairs ? ` with its ${chairs} chairs` : ''} ${Math.hypot(root.x - ox, root.z - oz).toFixed(1)} m ${compass(root.x - ox, root.z - oz)}: ${why}.`);
          clash = clashes(); blockedBy = pathProblem();
          break;
        }
        shift(u, ox - root.x, oz - root.z);
      }
      if (!fixedOne) break;
    }
    if (clash.length || blockedBy) done.push(...respace(units, () => { clash = clashes(); blockedBy = pathProblem(); return !clash.length && !blockedBy; }));
    return done;
  }

  // Re-space: when moving one piece isn't enough (two tables that only fit once both move), find the walking route
  // between the doorways around the furniture that can't move, keep it clear, and re-place the movable pieces one
  // by one, each at the free spot nearest where it was. Pieces already clear stay put. Undone if it doesn't help.
  function respace(units: { id: string; members: string[] }[], ok: () => boolean): string[] {
    const before = new Map([...bodies.values()].map(b => [b.id, { x: b.x, z: b.z }]));
    const moving = new Set(units.flatMap(u => u.members));
    const still = [...bodies.values()].filter(b => b.kind === 'object' && b.solid && b.parent === null && !b.mounted && !moving.has(b.id));
    const grid = occupancy(size, [...still, ...(out?.blocks ?? []).map(k => ({ x: k.x, z: k.z, w: k.w, d: k.d, rot: 0 })), ...stairBlocks], 0.1, PATH_CLEARANCE, out?.round);
    const doorways = openings.filter(o => o.kind !== 'window');
    const inside = (o: ResolvedOpening) => {     // (as in geometryChecks: the free spot nearest the doorway's middle)
      const f = wallFrame(o.wall, size);
      const at = (s: number) => grid.cell(f.centre.x + f.t.x * (o.center + s) + f.n.x * 0.7, f.centre.z + f.t.z * (o.center + s) + f.n.z * 0.7);
      for (let s = 0; s <= o.width / 2 + 1e-6; s += 0.1) for (const k of s ? [at(s), at(-s)] : [at(0)]) if (grid.free(k)) return k;
      return at(0);
    };
    const main = doorways.find(o => o.kind === 'door' && !o.to) ?? doorways[0];
    const ends = [...doorways.filter(o => o !== main).map(inside), ...entries.map(p => grid.cell(p.x, p.z))];
    const from = main ? inside(main) : ends.shift();
    const route = new Set<number>();
    if (from !== undefined) for (const e of ends) for (const k of grid.path(from, e)) route.add(k);
    const routePts = [...route].map(k => grid.centre(k));
    const onRoute = (b: Body) => {
      const B = grow(b), c = Math.cos(B.rot), s = Math.sin(B.rot);
      return routePts.some(p => {
        const dx = p.x - B.x, dz = p.z - B.z, lx = dx * c - dz * s, lz = dx * s + dz * c;
        return Math.abs(lx) <= B.w / 2 + PATH_CLEARANCE && Math.abs(lz) <= B.d / 2 + PATH_CLEARANCE;
      });
    };
    const placed: Body[] = [];
    const free = (b: Body) => {
      const B = grow(b);
      return insideRoom(B) && !doorZones.some(z => overlapXZ(B, z)) && !onRoute(b)
        && still.every(o => aroundOf.has(o.id) || !overlapXZ(B, grow(o), 0.3)) && placed.every(o => !overlapXZ(B, grow(o), 0.3));
    };
    const shift = (u: { members: string[] }, dx: number, dz: number) => { for (const id of u.members) { const m = bodies.get(id)!; m.x += dx; m.z += dz; } };
    // biggest first: they have the fewest places to go
    const byArea = [...units].sort((a, b) => { const A = grow(bodies.get(a.id)!), B = grow(bodies.get(b.id)!); return B.w * B.d - A.w * A.d; });
    const reset = () => { for (const [id, p] of before) { const b = bodies.get(id)!; b.x = p.x; b.z = p.z; } placed.length = 0; };
    // pass 1: each piece stays if it's clear, else goes to the nearest clear spot
    let all = true;
    for (const u of byArea) {
      const root = bodies.get(u.id)!, ox = root.x, oz = root.z;
      let found = free(root);
      for (let r = 0.1; !found && r <= Math.max(hx, hz) * 2; r += 0.1) {
        const steps = Math.max(8, Math.round(r * 12));
        for (let k = 0; k < steps && !found; k++) {
          const a = (k / steps) * Math.PI * 2;
          if (root.against) { if (k > 1) break; const t = wallFrame(root.against, size).t; shift(u, ox + t.x * r * (k ? -1 : 1) - root.x, oz + t.z * r * (k ? -1 : 1) - root.z); }
          else shift(u, ox + Math.sin(a) * r - root.x, oz + Math.cos(a) * r - root.z);
          found = free(root);
        }
      }
      if (!found) { shift(u, ox - root.x, oz - root.z); all = false; }
      placed.push(root);
    }
    // pass 2 (when something had nowhere to go): pack them into corners, each snug against walls or fixed pieces
    // on two sides, so the open floor stays in one piece for the next; ties go to spots near where it was
    if (!all) {
      reset();
      for (const u of byArea) {
        const root = bodies.get(u.id)!, ox = root.x, oz = root.z;
        let best: { x: number; z: number; score: number } | null = null;
        const others = () => [...still.filter(o => !aroundOf.has(o.id)), ...placed].map(o => { const g = grow(o); return { g, h: halfExtents(g) }; });
        // (a piece lined up along a wall stays on that wall's line)
        const t = root.against ? wallFrame(root.against, size).t : null;
        for (let x = -hx; x <= hx; x += 0.1) for (let z = -hz; z <= hz; z += 0.1) {
          if (t && Math.abs((x - ox) * t.z - (z - oz) * t.x) > 0.05) continue;
          shift(u, x - root.x, z - root.z);
          if (!free(root)) continue;
          const B = grow(root), he = halfExtents(B), nb = others();
          // the gap to the nearest wall or piece along x (among those level with it in z), and along z
          const gx = Math.min(B.x - he.x + hx, hx - B.x - he.x, ...nb.filter(o => Math.abs(B.z - o.g.z) < he.z + o.h.z).map(o => Math.abs(B.x - o.g.x) - he.x - o.h.x));
          const gz = Math.min(B.z - he.z + hz, hz - B.z - he.z, ...nb.filter(o => Math.abs(B.x - o.g.x) < he.x + o.h.x).map(o => Math.abs(B.z - o.g.z) - he.z - o.h.z));
          const score = Math.max(0, gx) + Math.max(0, gz) + 0.1 * Math.hypot(x - ox, z - oz);
          if (!best || score < best.score - 1e-9) best = { x, z, score };
        }
        shift(u, (best ? best.x : ox) - root.x, (best ? best.z : oz) - root.z);
        placed.push(root);
      }
    }
    if (!ok()) {                                           // didn't help: put everything back
      for (const [id, p] of before) { const b = bodies.get(id)!; b.x = p.x; b.z = p.z; }
      ok();
      return [];
    }
    const compass = (dx: number, dz: number) => [Math.abs(dz) > 0.05 ? (dz < 0 ? 'north' : 'south') : '', Math.abs(dx) > 0.05 ? (dx > 0 ? 'east' : 'west') : ''].filter(Boolean).join('-');
    return units.map(u => {
      const b = bodies.get(u.id)!, p = before.get(u.id)!, d = Math.hypot(b.x - p.x, b.z - p.z);
      if (d < 0.05) return '';
      const chairs = scene.objects.filter(c => c.around === u.id).length;
      return `moved ${u.id}${chairs ? ` with its ${chairs} chairs` : ''} ${d.toFixed(1)} m ${compass(b.x - p.x, b.z - p.z)} to keep a 1 m walking path between the doorways clear.`;
    }).filter(Boolean);
  }

  // ---- lights ----
  const lights: ResolvedLight[] = [];
  for (const s of scene.lights.sources) {
    if (s.kind === 'ceiling-panels') {
      // a grid of 1.2 × 0.3 m panels flush with the ceiling, about one per 2.4 m each way
      const nx = Math.max(1, Math.round(size[0] / 2.4)), nz = Math.max(1, Math.round(size[2] / 2.4));
      const panels: Vec3[] = [];
      // none over a stairwell (the panel's half size + 0.15 m clear of the hole)
      const holes = (opts.keepOut ?? []).filter(k => k.ceilingHole);
      const inHole = (x: number, z: number) => holes.some(h => Math.abs(x - h.x) < h.w / 2 + 0.75 && Math.abs(z - h.z) < h.d / 2 + 0.3);
      for (let i = 0; i < nx; i++) for (let k = 0; k < nz; k++) {
        const x = r4(-hx + (size[0] * (i + 0.5)) / nx), z = r4(-hz + (size[2] * (k + 0.5)) / nz);
        if (!inHole(x, z)) panels.push([x, r4(size[1] - 0.04), z]);
      }
      if (!panels.length) {
        // all of the grid over the hole: one panel at the free spot nearest the room's middle
        const spots: [number, number][] = [];
        for (let x = -hx + 0.75; x <= hx - 0.75 + 1e-6; x += 0.25) for (let z = -hz + 0.3; z <= hz - 0.3 + 1e-6; z += 0.25) if (!inHole(x, z)) spots.push([x, z]);
        spots.sort((a, b) => Math.hypot(...a) - Math.hypot(...b));
        if (spots.length) panels.push([r4(spots[0][0]), r4(size[1] - 0.04), r4(spots[0][1])]);
      }
      if (!panels.length) continue;    // a room that is all stairwell: lit by the rooms around it
      lights.push({ kind: s.kind, position: panels[0], panels, room: roomId });
      continue;
    }
    if (s.against) {
      const f = wallFrame(s.against, size);
      const choices = [0, -f.length / 4, f.length / 4, -f.length / 3, f.length / 3, -f.length / 8, f.length / 8];
      const free = choices.find(sv => !openings.some(o => o.wall === s.against && Math.abs(sv - o.center) < o.width / 2 + 0.25)
        && !floor().some(b => b.against === s.against && b.h > 1.7 && Math.abs((b.x - f.centre.x) * f.t.x + (b.z - f.centre.z) * f.t.z - sv) < halfExtents(b).x + halfExtents(b).z)) ?? 0;
      const y = Math.min(1.9, size[1] - 0.4);
      lights.push({ kind: s.kind, wall: s.against, room: roomId, position: [r4(f.centre.x + f.t.x * free + f.n.x * 0.12), y, r4(f.centre.z + f.t.z * free + f.n.z * 0.12)] });
    } else {
      const hostId = (s.in ?? s.on)!;
      const host = bodies.get(hostId)!;
      const hostAsset = assetOf(byId.get(hostId)!);
      if (s.in) {
        const anchor = hostAsset.anchors?.fire ?? [0, 0.12, 0];
        const fwd = frontOf(host.rot), side = sideOf(host.rot);
        lights.push({ kind: s.kind, host: hostId, room: roomId, position: [r4(host.x + side.x * anchor[0] + fwd.x * anchor[2]), r4(host.y + anchor[1]), r4(host.z + side.z * anchor[0] + fwd.z * anchor[2])] });
        if (!hostAsset.anchors?.fire) warnings.push(`${hostId} has no fire opening; the ${s.kind} is placed at its base.`);
      } else {
        lights.push({ kind: s.kind, host: hostId, room: roomId, position: [r4(host.x), r4(host.y + host.h), r4(host.z)] });
      }
    }
  }

  // ---- output ----
  const objects: ResolvedObject[] = scene.objects.map(o => {
    const a = assetOf(o), b = bodies.get(o.id)!;
    return {
      id: o.id, asset: a.name, file: a.file, room: roomId,
      position: [r4(b.x), r4(b.y), r4(b.z)], rotationY: r4(b.rot),
      model: a.model, size: a.size, solid: a.solid && b.parent === null && !b.mounted,
      ...(a.trunk ? { footprint: [a.trunk, a.trunk] as [number, number] } : {}),
      surfaceY: a.surface ? r4(b.y + (b.top ?? b.h)) : null, parent: b.parent,
      ...(opts.perObject?.get(o.id)?.parts ? { parts: opts.perObject.get(o.id)!.parts } : {}),
      ...(b.mounted ? { mounted: true } : {}),
      ...(o.tint ? { tint: o.tint } : {}), ...(o.briefRef ? { briefRef: o.briefRef } : {}),
    };
  });
  const animals: ResolvedAnimal[] = scene.animals.map(c => {
    const b = bodies.get(c.id)!;
    const spec = catalog.animals.find(x => x.name === c.animal)!;
    return {
      id: c.id, animal: spec.name, file: spec.file, room: roomId, clip: c.clip!, t: c.t, height: r4(b.h), footprint: [r4(b.w), r4(b.d)],
      modelRotationY: spec.rotationY ?? 0, catalogSize: spec.size, sizeFromBrief: opts.sizedFromBrief?.has(c.id) ?? false,
      ...(spec.tintFloor ? { tintFloor: spec.tintFloor } : {}),
      position: [r4(b.x), 0, r4(b.z)], rotationY: r4(b.rot),
      ...(c.tint ? { tint: c.tint } : {}), ...(c.briefRef ? { briefRef: c.briefRef } : {}),
    };
  });

  return { objects, animals, openings, lights, door: { position: [r4(doorPoint.x), 0, r4(doorPoint.z)], wall: doorWall }, warnings, fixes };
}

function landmarkPoint(at: string, bodies: Map<string, Body>, doorInside: V2, windowInside: () => V2): V2 {
  if (at === 'center') return { x: 0, z: 0 };
  if (at === 'door') return doorInside;
  if (at === 'window') return windowInside();
  const b = bodies.get(at);
  return b ? { x: b.x, z: b.z } : { x: 0, z: 0 };
}

// Seeded random numbers in [0, 1): the same seed (sceneId + item id) always gives the same sequence.
function seeded(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Deterministic spiral search for the nearest free spot.
function spiralToFree(body: Body, blocked: (b: Body) => boolean) {
  const ox = body.x, oz = body.z;
  for (let r = 0.1; r <= 3; r += 0.1) {
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      body.x = ox + Math.sin(a) * r;
      body.z = oz + Math.cos(a) * r;
      if (!blocked(body)) return;
    }
  }
  body.x = ox; body.z = oz;
}

export class LayoutError extends Error {}

// ---------------- fast geometry checks (build_world returns these as text) ----------------

export interface GeometryCheck { name: 'floating' | 'overlapping' | 'blockedPath' | 'floorSpace'; pass: boolean; detail: string }

// One room, in its own frame (centred on the origin), with all its doorways.
// entries: other ways in, inside the room (the foot or top of a stair); stairBlocks: the stairs and the holes over
// them, which the path goes round
export function geometryChecks(r: { size: Vec3; objects: ResolvedObject[]; animals: ResolvedAnimal[]; openings: ResolvedOpening[]; outdoor?: OutdoorLayout; entries?: V2[]; stairBlocks?: { x: number; z: number; w: number; d: number; rot: number }[] }): GeometryCheck[] {
  const checks: GeometryCheck[] = [];
  const size = r.size;
  const out = r.outdoor;
  const byId = new Map(r.objects.map(o => [o.id, o]));

  // floating / sinking: base must meet the floor or the parent's surface within 2 cm
  const floating: string[] = [];
  for (const o of r.objects) {
    if (o.mounted) continue;                       // hangs on a wall; the runtime checks it's flush with it
    const ground = o.parent ? byId.get(o.parent)?.surfaceY ?? byId.get(o.parent)!.position[1] + byId.get(o.parent)!.size[1] : 0;
    if (Math.abs(o.position[1] - ground) > 0.02) floating.push(`${o.id} is ${Math.round((o.position[1] - ground) * 100)} cm ${o.position[1] > ground ? 'above' : 'below'} ${o.parent ?? 'the floor'}`);
  }
  checks.push({ name: 'floating', pass: floating.length === 0, detail: floating.join('; ') || 'everything rests on the floor or a surface' });

  // overlapping: solid footprints, and nothing through walls
  const body = (o: ResolvedObject | ResolvedAnimal): Body => 'size' in o
    ? { id: o.id, kind: 'object', x: o.position[0], z: o.position[2], y: o.position[1], rot: o.rotationY, w: o.footprint?.[0] ?? o.size[0], d: o.footprint?.[1] ?? o.size[2], h: o.size[1], solid: o.solid, parent: o.parent }
    : { id: o.id, kind: 'animal', x: o.position[0], z: o.position[2], y: 0, rot: o.rotationY, w: o.footprint[0], d: o.footprint[1], h: o.height, solid: true, parent: null };
  const solids = [...r.objects.filter(o => o.solid).map(body), ...r.animals.map(body)];
  const overlaps: string[] = [];
  for (let i = 0; i < solids.length; i++) for (let j = i + 1; j < solids.length; j++) {
    const d = penetrationXZ(solids[i], solids[j]);
    if (d > 0.02) overlaps.push(`${solids[i].id} and ${solids[j].id} overlap by ${Math.round(d * 100)} cm`);
  }
  for (const b of solids) {
    const he = halfExtents(b);
    const over = Math.max(Math.abs(b.x) + he.x - size[0] / 2, Math.abs(b.z) + he.z - size[2] / 2);
    if (out && !insideArea(b, size[0] / 2 + 0.02, size[2] / 2 + 0.02, out.round, 0)) overlaps.push(`${b.id} stands past the edge of the walkable area`);
    else if (!out && over > 0.02) overlaps.push(`${b.id} pokes ${Math.round(over * 100)} cm into a wall`);
    for (const k of out?.blocks ?? []) {
      const d = penetrationXZ(b, { id: k.id, kind: 'object', x: k.x, z: k.z, y: 0, rot: 0, w: k.w, d: k.d, h: 3, solid: true, parent: null });
      if (d > 0.02) overlaps.push(`${b.id} runs ${Math.round(d * 100)} cm into ${k.id}`);
    }
  }
  checks.push({ name: 'overlapping', pass: overlaps.length === 0, detail: overlaps.join('; ') || (out ? 'nothing overlaps' : 'no furniture overlaps') });

  // blocked paths: a 1.0 m wide path (footprints grown by 0.5 m) from inside the door must reach the room and every animal
  const blockBodies = (out?.blocks ?? []).map(k => ({ x: k.x, z: k.z, w: k.w, d: k.d, rot: 0 }));
  const grid = occupancy(size, [...solids.filter(b => b.kind === 'object'), ...blockBodies, ...(r.stairBlocks ?? [])], 0.1, PATH_CLEARANCE, out?.round);
  const doorways = r.openings.filter(o => o.kind !== 'window');
  // 0.7 m in from a doorway: its middle, or the free spot nearest it across the doorway's width (a stair's side can
  // run past one half of it)
  const inside = (o: ResolvedOpening) => {
    const f = wallFrame(o.wall, size);
    const at = (s: number) => grid.cell(f.centre.x + f.t.x * (o.center + s) + f.n.x * 0.7, f.centre.z + f.t.z * (o.center + s) + f.n.z * 0.7);
    for (let s = 0; s <= o.width / 2 + 1e-6; s += 0.1) for (const k of s ? [at(s), at(-s)] : [at(0)]) if (grid.free(k)) return k;
    return at(0);
  };
  const main = doorways.find(o => o.kind === 'door' && !o.to) ?? doorways[0];
  const entries = r.entries ?? [];
  const start = main ? inside(main) : grid.cell(entries[0].x, entries[0].z);
  const from = main ? `the ${main.wall} ${main.kind}` : 'the stairs';
  const reach = grid.flood(start);
  const unreachable: string[] = [];
  if (!grid.free(start)) unreachable.push(main ? 'the doorway itself is blocked' : 'the end of the stairs is blocked');
  for (const o of doorways) if (o !== main && !reach.has(inside(o))) unreachable.push(`can't walk from ${from} to the ${o.kind}${o.to ? ` to ${o.to}` : ''} on the ${o.wall} wall`);
  for (const p of entries) if (!reach.has(grid.cell(p.x, p.z))) unreachable.push(`can't walk from ${from} to the stairs`);
  for (const c of r.animals) {
    const ring = grid.ring(c.position[0], c.position[2], Math.max(...c.footprint) / 2 + PATH_CLEARANCE + 0.1);
    if (!ring.some(k => reach.has(k))) unreachable.push(`can't walk from the ${out ? 'gate' : 'door'} to ${c.id}`);
  }
  for (const p of out?.reach ?? []) {
    if (![grid.cell(p.x, p.z), ...grid.ring(p.x, p.z, 0.4)].some(k => reach.has(k))) unreachable.push(`can't walk from the gate to ${p.id}`);
  }
  // and the room itself: at least a third of the open floor is reachable on the 1.0 m path
  const open = grid.count();
  if (open && reach.size < open / 3) unreachable.push(`only ${Math.round((reach.size / open) * 100)}% of the open floor can be reached from the door`);
  checks.push({ name: 'blockedPath', pass: unreachable.length === 0, detail: unreachable.join('; ') || (out ? `a 1.0 m path from the gate reaches the area${out.reach.length ? `, ${out.reach.map(p => p.id).join(', ')}` : ''} and every animal` : 'a 1.0 m path from the door reaches the room and every animal') });

  // floor space: solid furniture footprints (not rugs, not animals) cover at most 35% of the floor (rooms only)
  if (out) checks.push({ name: 'floorSpace', pass: true, detail: 'outdoor area (no floor-space limit)' });
  else {
    const cover = r.objects.filter(o => o.solid).reduce((a, o) => a + o.size[0] * o.size[2], 0) / (size[0] * size[2]);
    checks.push({ name: 'floorSpace', pass: cover <= MAX_FLOOR_COVER, detail: `furniture covers ${Math.round(cover * 100)}% of the floor (limit ${MAX_FLOOR_COVER * 100}%)` });
  }

  return checks;
}

// 10 cm occupancy grid; solid footprints inflated by the player's radius. Same rules as runtime/collision.js.
export function occupancy(size: Vec3, solids: Pick<Body, 'x' | 'z' | 'w' | 'd' | 'rot'>[], cellSize = 0.1, inflate = PLAYER_RADIUS, round = false) {
  const nx = Math.ceil(size[0] / cellSize), nz = Math.ceil(size[2] / cellSize);
  const blocked = new Uint8Array(nx * nz);
  const ox = -size[0] / 2, oz = -size[2] / 2;
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
    const x = ox + (ix + 0.5) * cellSize, z = oz + (iz + 0.5) * cellSize;
    if (x < ox + inflate || x > -ox - inflate || z < oz + inflate || z > -oz - inflate) { blocked[iz * nx + ix] = 1; continue; }
    if (round && (x / (-ox - inflate)) ** 2 + (z / (-oz - inflate)) ** 2 > 1) { blocked[iz * nx + ix] = 1; continue; }
    for (const s of solids) {
      // point-in-rotated-rectangle, inflated by the player radius
      const dx = x - s.x, dz = z - s.z;
      const lx = dx * Math.cos(s.rot) - dz * Math.sin(s.rot);
      const lz = dx * Math.sin(s.rot) + dz * Math.cos(s.rot);
      if (Math.abs(lx) <= s.w / 2 + inflate && Math.abs(lz) <= s.d / 2 + inflate) { blocked[iz * nx + ix] = 1; break; }
    }
  }
  const cell = (x: number, z: number) => {
    const ix = Math.min(nx - 1, Math.max(0, Math.floor((x - ox) / cellSize)));
    const iz = Math.min(nz - 1, Math.max(0, Math.floor((z - oz) / cellSize)));
    return iz * nx + ix;
  };
  const free = (k: number) => blocked[k] === 0;
  return {
    cell, free,
    centre: (k: number) => ({ x: ox + ((k % nx) + 0.5) * cellSize, z: oz + (Math.floor(k / nx) + 0.5) * cellSize }),
    count: () => blocked.reduce((n, b) => n + (b ? 0 : 1), 0),
    // A free route between two cells, as cell indexes (empty when there is none). It keeps to the edges the way
    // people walk round a furnished room: each step costs more the farther the cell is from a wall or a fixed piece
    // (Dijkstra over a distance-to-blocked map), so the middle stays free for tables.
    path(from: number, to: number): number[] {
      if (!free(from) || !free(to)) return [];
      const N = nx * nz, near = new Float32Array(N).fill(Infinity);
      const ring: number[] = [];
      for (let k = 0; k < N; k++) if (!free(k)) { near[k] = 0; ring.push(k); }
      for (let h = 0; h < ring.length; h++) {
        const k = ring[h], ix = k % nx, iz = (k - ix) / nx;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const jx = ix + dx, jz = iz + dz;
          if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) continue;
          const j = jz * nx + jx;
          if (near[j] === Infinity) { near[j] = near[k] + 1; ring.push(j); }
        }
      }
      const dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1);
      const heap: [number, number][] = [[0, from]];
      const push = (d: number, k: number) => { heap.push([d, k]); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
      const pop = () => { const top = heap[0], last = heap.pop()!; if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
      dist[from] = 0; prev[from] = from;
      while (heap.length) {
        const [d, k] = pop();
        if (d > dist[k]) continue;
        if (k === to) break;
        const ix = k % nx, iz = (k - ix) / nx;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const jx = ix + dx, jz = iz + dz;
          if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) continue;
          const j = jz * nx + jx;
          if (!free(j)) continue;
          const nd = d + 1 + 0.6 * Math.min(near[j] * cellSize, 2.5);   // a step 1 m from the edge costs 1.6, 2.5 m costs 2.5
          if (nd < dist[j]) { dist[j] = nd; prev[j] = k; push(nd, j); }
        }
      }
      if (prev[to] === -1) return [];
      const out: number[] = [];
      for (let k = to; k !== from; k = prev[k]) out.push(k);
      out.push(from);
      return out;
    },
    flood(start: number): Set<number> {
      const seen = new Set<number>();
      if (!free(start)) return seen;
      const queue = [start];
      seen.add(start);
      while (queue.length) {
        const k = queue.pop()!;
        const ix = k % nx, iz = (k - ix) / nx;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const jx = ix + dx, jz = iz + dz;
          if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) continue;
          const j = jz * nx + jx;
          if (!seen.has(j) && free(j)) { seen.add(j); queue.push(j); }
        }
      }
      return seen;
    },
    ring(x: number, z: number, radius: number): number[] {
      const out: number[] = [];
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2;
        out.push(cell(x + Math.sin(a) * radius, z + Math.cos(a) * radius));
      }
      return out;
    },
  };
}
