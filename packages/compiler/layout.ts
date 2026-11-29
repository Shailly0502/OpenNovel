// Resolves scene.json's relations (against, leftOf/rightOf, near, on, at, facing) into positions using each
// asset's normalised bounding box, nudges overlaps apart, and runs the fast geometry checks build_world reports.
// Deterministic: no randomness, fixed iteration order, so the same input always gives the same room.
//
// Coordinates: room centred on the origin, floor at y = 0, metres.
// north = -z, south = +z, east = +x, west = -x. An object's front is its local +z; rotationY turns it.
import { AGE_LIMITS } from '../schema/scene.ts';
import type { Scene, SceneObject, Wall, ResolvedObject, ResolvedCharacter, ResolvedOpening, ResolvedLight, Vec3 } from '../schema/scene.ts';
import type { Catalog, CatalogAsset } from '../assets/search.ts';

type V2 = { x: number; z: number };

const GAP = 0.6;                  // clear floor between solid furniture pieces
const WALL_GAP = 0.02;            // space left between a back and its wall
const DOOR_W = 1.0, DOOR_H = 2.2;
const WIN_W = 1.0, WIN_H = 1.6, WIN_BOTTOM = 0.85;
const DOOR_CLEAR_DEPTH = 1.3;     // kept free in front of the door so the reader can walk in
export const PLAYER_RADIUS = 0.25;
export const PATH_CLEARANCE = 0.5;     // half of the 1.0 m clear walking path from the door to every character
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
  kind: 'object' | 'character';
  x: number; z: number; y: number; rot: number;
  w: number; d: number; h: number;       // local width (x), depth (z), height
  solid: boolean;
  against?: Wall;
  parent: string | null;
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
  characters: ResolvedCharacter[];
  openings: ResolvedOpening[];
  lights: ResolvedLight[];
  door: { position: Vec3; wall: Wall };
  warnings: string[];
}

export function resolveOpenings(scene: Scene): ResolvedOpening[] {
  const size = scene.room.size;
  const out: ResolvedOpening[] = [];
  for (const wall of WALLS) {
    const items = scene.room.openings.filter(o => o.wall === wall)
      .flatMap(o => Array.from({ length: o.count }, () => o.kind));
    if (!items.length) continue;
    const L = wallFrame(wall, size).length;
    items.forEach((kind, i) => {
      const centre = -L / 2 + (L * (i + 0.5)) / items.length;
      out.push(kind === 'door'
        ? { wall, kind, center: r4(centre), width: DOOR_W, bottom: 0, height: Math.min(DOOR_H, size[1] - 0.3) }
        : { wall, kind, center: r4(centre), width: WIN_W, bottom: WIN_BOTTOM, height: Math.min(WIN_H, size[1] - WIN_BOTTOM - 0.3) });
    });
  }
  return out;
}

export function layoutScene(scene: Scene, catalog: Catalog, opts: { sizedFromCanon?: Set<string> } = {}): LayoutResult {
  const size = scene.room.size as Vec3;
  const hx = size[0] / 2, hz = size[2] / 2;
  const warnings: string[] = [];
  const assets = new Map(catalog.assets.map(a => [a.name, a]));
  const openings = resolveOpenings(scene);

  const doorOpening = openings.find(o => o.kind === 'door')!;
  const doorFrame = wallFrame(doorOpening.wall, size);
  const doorPoint: V2 = { x: doorFrame.centre.x + doorFrame.t.x * doorOpening.center, z: doorFrame.centre.z + doorFrame.t.z * doorOpening.center };
  const doorInside: V2 = { x: doorPoint.x + doorFrame.n.x * 0.9, z: doorPoint.z + doorFrame.n.z * 0.9 };
  const doorZone: Body = {
    id: '(door)', kind: 'object', solid: true, parent: null, y: 0, h: DOOR_H,
    x: doorPoint.x + doorFrame.n.x * DOOR_CLEAR_DEPTH / 2, z: doorPoint.z + doorFrame.n.z * DOOR_CLEAR_DEPTH / 2,
    rot: angleOf(doorFrame.n), w: DOOR_W + 0.3, d: DOOR_CLEAR_DEPTH,
  };
  const firstWindow = openings.find(o => o.kind === 'window');
  const windowInside = (): V2 => {
    if (!firstWindow) return { x: 0, z: 0 };
    const f = wallFrame(firstWindow.wall, size);
    return { x: f.centre.x + f.t.x * firstWindow.center + f.n.x * 0.7, z: f.centre.z + f.t.z * firstWindow.center + f.n.z * 0.7 };
  };

  const bodies = new Map<string, Body>();
  const placedSolids = () => [...bodies.values()].filter(b => b.solid && b.parent === null);

  const insideRoom = (b: Body) => {
    const he = halfExtents(b);
    return b.x - he.x >= -hx + 0.005 && b.x + he.x <= hx - 0.005 && b.z - he.z >= -hz + 0.005 && b.z + he.z <= hz - 0.005;
  };
  const clampToRoom = (b: Body) => {
    const he = halfExtents(b);
    const cx = Math.min(Math.max(b.x, -hx + he.x + 0.01), hx - he.x - 0.01);
    const cz = Math.min(Math.max(b.z, -hz + he.z + 0.01), hz - he.z - 0.01);
    if (Math.abs(cx - b.x) > 0.05 || Math.abs(cz - b.z) > 0.05) warnings.push(`${b.id} didn't fit where asked and was pulled back inside the room.`);
    b.x = cx; b.z = cz;
  };
  const blocked = (b: Body, ignore: string[] = []) => {
    if (!insideRoom(b)) return true;
    if (!b.solid) return false;      // rugs and other flat things may sit under furniture
    if (b.solid && overlapXZ(b, doorZone)) return true;
    return placedSolids().some(o => o.id !== b.id && !ignore.includes(o.id) && overlapXZ(b, o, GAP - 0.001));
  };
  const blocksOpening = (b: Body) => {
    if (!b.against) return false;
    const f = wallFrame(b.against, size);
    const along = (b.x - f.centre.x) * f.t.x + (b.z - f.centre.z) * f.t.z;
    const half = halfExtents(b);
    const halfAlong = Math.abs(f.t.x) * half.x + Math.abs(f.t.z) * half.z;
    return openings.some(o => o.wall === b.against && (o.kind === 'door' || b.h > o.bottom + 0.05) &&
      Math.abs(along - o.center) < o.width / 2 + halfAlong + (o.kind === 'door' ? 0.25 : 0.02));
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
  const charIds = new Set(scene.characters.map(c => c.id));
  const order: SceneObject[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (o: SceneObject) => {
    if (state.get(o.id) === 'done') return;
    if (state.get(o.id) === 'visiting') throw new LayoutError(`"${o.id}" is part of a placement loop (e.g. A leftOf B and B leftOf A).`);
    state.set(o.id, 'visiting');
    const dep = o.leftOf ?? o.rightOf ?? o.near ?? o.on ?? (o.at && byId.has(o.at) ? o.at : undefined);
    if (dep) {
      if (charIds.has(dep)) throw new LayoutError(`"${o.id}" is placed relative to character "${dep}"; place objects relative to objects.`);
      visit(byId.get(dep)!);
    }
    state.set(o.id, 'done');
    order.push(o);
  };
  scene.objects.forEach(visit);

  const lateFacing = new Map<string, string>();
  const childCount = new Map<string, number>();
  const childIndex = new Map<string, number>();
  for (const o of scene.objects) if (o.on) {
    childIndex.set(o.id, childCount.get(o.on) ?? 0);
    childCount.set(o.on, (childCount.get(o.on) ?? 0) + 1);
  }

  const assetOf = (o: SceneObject): CatalogAsset => {
    const a = assets.get(o.asset);
    if (!a) throw new LayoutError(`unknown asset "${o.asset}"`); // build.ts validates names first; this is a guard
    return a;
  };

  // Things against the same wall are packed as a group, so the first one doesn't take the middle and
  // leave no room for the rest. Each gets a preferred offset along the wall; placement still checks it.
  const wallSlots = new Map<string, number>();
  for (const wall of WALLS) {
    const items = scene.objects.filter(o => o.against === wall).map(o => ({ id: o.id, w: assetOf(o).size[0], h: assetOf(o).size[1] }));
    if (!items.length) continue;
    const L = wallFrame(wall, size).length;
    const forbidden = (h: number) => openings.filter(op => op.wall === wall && (op.kind === 'door' || h > op.bottom + 0.05))
      .map(op => [op.center - op.width / 2 - (op.kind === 'door' ? 0.25 : 0.02), op.center + op.width / 2 + (op.kind === 'door' ? 0.25 : 0.02)] as const);
    const clear = (s0: number, s1: number, h: number) => s0 >= -L / 2 && s1 <= L / 2 && forbidden(h).every(([a, b]) => s1 <= a || s0 >= b);
    // 1. as one centred group
    const total = items.reduce((t, i) => t + i.w, 0) + GAP * (items.length - 1);
    let cursor = -total / 2;
    const centred = items.map(i => { const s0 = cursor; cursor += i.w + GAP; return { ...i, s0 }; });
    if (centred.every(i => clear(i.s0, i.s0 + i.w, i.h))) {
      for (const i of centred) wallSlots.set(i.id, i.s0 + i.w / 2);
      continue;
    }
    // 2. swept from one end into the gaps between openings, then shifted towards the middle if that stays clear
    cursor = -L / 2;
    const swept: { id: string; w: number; h: number; s0: number }[] = [];
    for (const i of items) {
      let s0 = cursor;
      while (s0 + i.w <= L / 2 && !clear(s0, s0 + i.w, i.h)) s0 += 0.05;
      if (s0 + i.w > L / 2) break;
      swept.push({ ...i, s0 });
      cursor = s0 + i.w + GAP;
    }
    if (swept.length !== items.length) continue; // doesn't fit; per-item search below will warn
    const slack = L / 2 - (swept[swept.length - 1].s0 + swept[swept.length - 1].w);
    const shift = [slack / 2, slack / 4, 0].find(d => swept.every(i => clear(i.s0 + d, i.s0 + i.w + d, i.h))) ?? 0;
    for (const i of swept) wallSlots.set(i.id, i.s0 + shift + i.w / 2);
  }

  for (const o of order) {
    const a = assetOf(o);
    const body: Body = { id: o.id, kind: 'object', x: 0, z: 0, y: 0, rot: 0, w: a.size[0], d: a.size[2], h: a.size[1], solid: a.solid, parent: null };

    if (o.on) {
      const parent = bodies.get(o.on)!;
      const pa = assetOf(byId.get(o.on)!);
      if (!pa.surface) warnings.push(`${o.id} is on ${o.on}, which isn't a surface (${pa.name}); it may look odd.`);
      const k = childCount.get(o.on)!, i = childIndex.get(o.id)!;
      const usable = parent.w * 0.7;
      const offset = k > 1 ? -usable / 2 + (usable * (i + 0.5)) / k : 0;
      const side = sideOf(parent.rot);
      body.parent = o.on;
      body.solid = false;
      body.x = parent.x + side.x * offset;
      body.z = parent.z + side.z * offset;
      body.y = parent.y + parent.h;
      body.rot = facingRot(o.facing, body, parent.rot, lateFacing, o.id);
      if (a.size[0] > parent.w + 0.01 || a.size[2] > parent.d + 0.01) warnings.push(`${o.id} (${a.size[0].toFixed(2)} × ${a.size[2].toFixed(2)} m) is bigger than the top of ${o.on}.`);
    } else if (o.against) {
      const f = wallFrame(o.against, size);
      body.against = o.against;
      body.rot = angleOf(f.n);
      const depth = a.size[2] / 2 + WALL_GAP;
      const place = (s: number) => { body.x = f.centre.x + f.n.x * depth + f.t.x * s; body.z = f.centre.z + f.n.z * depth + f.t.z * s; };
      let ok = false;
      const packed = wallSlots.get(o.id);
      if (packed !== undefined) { place(packed); ok = !blocked(body) && !blocksOpening(body); }
      for (let step = 0; !ok && step <= Math.ceil(f.length / 0.05); step++) {
        const s = (step % 2 === 0 ? 1 : -1) * Math.ceil(step / 2) * 0.05;
        place(s);
        if (!blocked(body) && !blocksOpening(body)) { ok = true; break; }
      }
      if (!ok) {
        place(0);
        warnings.push(`No free space for ${o.id} along the ${o.against} wall; it overlaps something. Use a smaller asset, another wall, or remove something.`);
      }
      if (o.facing) warnings.push(`${o.id} has both against and facing; things against a wall face into the room, so facing is ignored.`);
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

  // ---- characters ----
  for (const c of scene.characters) {
    const spec = catalog.bodies.find(x => x.name === c.body)!;
    // people: the age group's height (footprint shrinks with it); animals: their catalogue size
    const baseH = spec.species === 'human' ? spec.ageGroups?.[c.ageGroup ?? 'adult']?.height ?? spec.height : spec.height;
    const k = (baseH / spec.height) * c.scale;
    const h = baseH * c.scale;
    const body: Body = { id: c.id, kind: 'character', x: 0, z: 0, y: 0, rot: 0, w: spec.footprint[0] * k, d: spec.footprint[1] * k, h, solid: true, parent: null };
    const face = () => { body.rot = facingRot(c.facing, body, angleOf({ x: -body.x, z: -body.z }), lateFacing, c.id); };
    // the door zone only keeps furniture out; a character may stand in the doorway
    const charBlocked = (b: Body) => !insideRoom(b) || placedSolids().some(o => o.id !== b.id && overlapXZ(b, o, 0.02));
    const p = landmarkPoint(c.at, bodies, doorInside, windowInside);
    body.x = p.x; body.z = p.z;
    const ref = c.at === 'door' ? undefined : bodies.get(c.at);
    if (ref) {
      const fwd = frontOf(ref.rot);
      body.x = ref.x + fwd.x * (ref.d / 2 + body.d / 2 + 0.12);
      body.z = ref.z + fwd.z * (ref.d / 2 + body.d / 2 + 0.12);
    }
    face();
    if (charBlocked(body)) { spiralToFree(body, b => { face(); return charBlocked(b); }); face(); }
    clampToRoom(body);
    bodies.set(c.id, body);
  }

  // ---- facings that pointed at things placed later ----
  for (const [id, target] of lateFacing) {
    const b = bodies.get(id)!, t = bodies.get(target);
    if (t) b.rot = angleOf({ x: t.x - b.x, z: t.z - b.z });
  }

  // ---- nudge remaining overlaps apart (floor solids only; characters move before furniture) ----
  const floor = () => [...bodies.values()].filter(b => b.solid && b.parent === null);
  for (let iter = 0; iter < 30; iter++) {
    let moved = false;
    const list = floor();
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      const ov = overlapXZ(a, b, 0.01);
      if (!ov) continue;
      const mover = b.kind === 'character' ? b : a.kind === 'character' ? a : b;
      const other = mover === a ? b : a;
      const pushAlongX = mover.against ? Math.abs(wallFrame(mover.against, size).t.x) > 0.5 : ov.x < ov.z;
      if (pushAlongX) mover.x += Math.sign(mover.x - other.x || 1) * (ov.x + 0.005);
      else mover.z += Math.sign(mover.z - other.z || 1) * (ov.z + 0.005);
      const before = { x: mover.x, z: mover.z };
      const he = halfExtents(mover);
      mover.x = Math.min(Math.max(mover.x, -hx + he.x + 0.01), hx - he.x - 0.01);
      mover.z = Math.min(Math.max(mover.z, -hz + he.z + 0.01), hz - he.z - 0.01);
      if (before.x !== mover.x || before.z !== mover.z) { /* hit a wall; the other pairing may resolve it next pass */ }
      moved = true;
    }
    if (!moved) break;
  }

  // children follow their parents after nudging
  for (const o of order) if (o.on) {
    const parent = bodies.get(o.on)!, child = bodies.get(o.id)!;
    const k = childCount.get(o.on)!, i = childIndex.get(o.id)!;
    const usable = parent.w * 0.7;
    const offset = k > 1 ? -usable / 2 + (usable * (i + 0.5)) / k : 0;
    const side = sideOf(parent.rot);
    child.x = parent.x + side.x * offset;
    child.z = parent.z + side.z * offset;
    child.y = parent.y + parent.h;
  }

  // ---- lights ----
  const lights: ResolvedLight[] = [];
  for (const s of scene.lights.sources) {
    if (s.against) {
      const f = wallFrame(s.against, size);
      const choices = [0, -f.length / 4, f.length / 4, -f.length / 3, f.length / 3, -f.length / 8, f.length / 8];
      const free = choices.find(sv => !openings.some(o => o.wall === s.against && Math.abs(sv - o.center) < o.width / 2 + 0.25)
        && !floor().some(b => b.against === s.against && b.h > 1.7 && Math.abs((b.x - f.centre.x) * f.t.x + (b.z - f.centre.z) * f.t.z - sv) < halfExtents(b).x + halfExtents(b).z)) ?? 0;
      const y = Math.min(1.9, size[1] - 0.4);
      lights.push({ kind: s.kind, wall: s.against, position: [r4(f.centre.x + f.t.x * free + f.n.x * 0.12), y, r4(f.centre.z + f.t.z * free + f.n.z * 0.12)] });
    } else {
      const hostId = (s.in ?? s.on)!;
      const host = bodies.get(hostId)!;
      const hostAsset = assetOf(byId.get(hostId)!);
      if (s.in) {
        const anchor = hostAsset.anchors?.fire ?? [0, 0.12, 0];
        const fwd = frontOf(host.rot), side = sideOf(host.rot);
        lights.push({ kind: s.kind, host: hostId, position: [r4(host.x + side.x * anchor[0] + fwd.x * anchor[2]), r4(host.y + anchor[1]), r4(host.z + side.z * anchor[0] + fwd.z * anchor[2])] });
        if (!hostAsset.anchors?.fire) warnings.push(`${hostId} has no fire opening; the ${s.kind} is placed at its base.`);
      } else {
        lights.push({ kind: s.kind, host: hostId, position: [r4(host.x), r4(host.y + host.h), r4(host.z)] });
      }
    }
  }

  // ---- output ----
  const objects: ResolvedObject[] = scene.objects.map(o => {
    const a = assetOf(o), b = bodies.get(o.id)!;
    return {
      id: o.id, asset: a.name, file: a.file,
      position: [r4(b.x), r4(b.y), r4(b.z)], rotationY: r4(b.rot),
      model: a.model, size: a.size, solid: a.solid && b.parent === null,
      surfaceY: a.surface ? r4(b.y + b.h) : null, parent: b.parent,
      ...(o.tint ? { tint: o.tint } : {}), ...(o.canonRef ? { canonRef: o.canonRef } : {}),
    };
  });
  const characters: ResolvedCharacter[] = scene.characters.map(c => {
    const b = bodies.get(c.id)!;
    const body = catalog.bodies.find(x => x.name === c.body)!;
    return {
      id: c.id, body: c.body, file: body.file, clip: c.clip, t: c.t, height: r4(b.h), slim: body.slim, footprint: [r4(b.w), r4(b.d)],
      species: body.species, parts: body.parts, ...(body.bones ? { bones: body.bones } : {}),
      proportions: body.species === 'human' ? body.ageGroups?.[c.ageGroup ?? 'adult']?.proportions ?? body.proportions ?? null : null,
      ...(body.species === 'human' ? {
        ageGroup: c.ageGroup ?? 'adult',
        heightRange: [...AGE_LIMITS[c.ageGroup ?? 'adult'].height] as [number, number],
        headRatioMax: AGE_LIMITS[c.ageGroup ?? 'adult'].headRatio,
      } : {
        modelRotationY: body.rotationY ?? 0, catalogSize: body.size, sizeFromCanon: opts.sizedFromCanon?.has(c.id) ?? false,
      }), ...(body.tintFloor ? { tintFloor: body.tintFloor } : {}), ...(c.ghost ? { ghost: true } : {}),
      position: [r4(b.x), 0, r4(b.z)], rotationY: r4(b.rot), tints: c.tints, accessories: c.accessories,
      ...(c.canonRef ? { canonRef: c.canonRef } : {}),
    };
  });

  return { objects, characters, openings, lights, door: { position: [r4(doorPoint.x), 0, r4(doorPoint.z)], wall: doorOpening.wall }, warnings };
}

function landmarkPoint(at: string, bodies: Map<string, Body>, doorInside: V2, windowInside: () => V2): V2 {
  if (at === 'center') return { x: 0, z: 0 };
  if (at === 'door') return doorInside;
  if (at === 'window') return windowInside();
  const b = bodies.get(at);
  return b ? { x: b.x, z: b.z } : { x: 0, z: 0 };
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

export function geometryChecks(r: { room: { size: Vec3 }; objects: ResolvedObject[]; characters: ResolvedCharacter[]; door: { position: Vec3; wall: Wall } }): GeometryCheck[] {
  const checks: GeometryCheck[] = [];
  const size = r.room.size;
  const byId = new Map(r.objects.map(o => [o.id, o]));

  // floating / sinking: base must meet the floor or the parent's surface within 2 cm
  const floating: string[] = [];
  for (const o of r.objects) {
    const ground = o.parent ? byId.get(o.parent)?.surfaceY ?? byId.get(o.parent)!.position[1] + byId.get(o.parent)!.size[1] : 0;
    if (Math.abs(o.position[1] - ground) > 0.02) floating.push(`${o.id} is ${Math.round((o.position[1] - ground) * 100)} cm ${o.position[1] > ground ? 'above' : 'below'} ${o.parent ?? 'the floor'}`);
  }
  checks.push({ name: 'floating', pass: floating.length === 0, detail: floating.join('; ') || 'everything rests on the floor or a surface' });

  // overlapping: solid footprints, and nothing through walls
  const body = (o: ResolvedObject | ResolvedCharacter): Body => 'size' in o
    ? { id: o.id, kind: 'object', x: o.position[0], z: o.position[2], y: o.position[1], rot: o.rotationY, w: o.size[0], d: o.size[2], h: o.size[1], solid: o.solid, parent: o.parent }
    : { id: o.id, kind: 'character', x: o.position[0], z: o.position[2], y: 0, rot: o.rotationY, w: o.footprint[0], d: o.footprint[1], h: o.height, solid: true, parent: null };
  const solids = [...r.objects.filter(o => o.solid).map(body), ...r.characters.map(body)];
  const overlaps: string[] = [];
  for (let i = 0; i < solids.length; i++) for (let j = i + 1; j < solids.length; j++) {
    const d = penetrationXZ(solids[i], solids[j]);
    if (d > 0.02) overlaps.push(`${solids[i].id} and ${solids[j].id} overlap by ${Math.round(d * 100)} cm`);
  }
  for (const b of solids) {
    const he = halfExtents(b);
    const out = Math.max(Math.abs(b.x) + he.x - size[0] / 2, Math.abs(b.z) + he.z - size[2] / 2);
    if (out > 0.02) overlaps.push(`${b.id} pokes ${Math.round(out * 100)} cm into a wall`);
  }
  checks.push({ name: 'overlapping', pass: overlaps.length === 0, detail: overlaps.join('; ') || 'no furniture overlaps' });

  // blocked paths: a 1.0 m wide path (footprints grown by 0.5 m) from inside the door must reach every character
  const grid = occupancy(size, solids.filter(b => b.kind === 'object'), 0.1, PATH_CLEARANCE);
  const door = r.door.position, f = wallFrame(r.door.wall, size);
  const start = grid.cell(door[0] + f.n.x * 0.7, door[2] + f.n.z * 0.7);
  const reach = grid.flood(start);
  const unreachable: string[] = [];
  if (!grid.free(start)) unreachable.push('the doorway itself is blocked');
  for (const c of r.characters) {
    const ring = grid.ring(c.position[0], c.position[2], Math.max(...c.footprint) / 2 + PATH_CLEARANCE + 0.1);
    if (!ring.some(k => reach.has(k))) unreachable.push(`can't walk from the door to ${c.id}`);
  }
  checks.push({ name: 'blockedPath', pass: unreachable.length === 0, detail: unreachable.join('; ') || 'a 1.0 m path from the door reaches every character' });

  // floor space: solid furniture footprints (not rugs, not characters) cover at most 35% of the floor
  const cover = r.objects.filter(o => o.solid).reduce((a, o) => a + o.size[0] * o.size[2], 0) / (size[0] * size[2]);
  checks.push({ name: 'floorSpace', pass: cover <= MAX_FLOOR_COVER, detail: `furniture covers ${Math.round(cover * 100)}% of the floor (limit ${MAX_FLOOR_COVER * 100}%)` });

  return checks;
}

// 10 cm occupancy grid; solid footprints inflated by the player's radius. Same rules as runtime/collision.js.
export function occupancy(size: Vec3, solids: Pick<Body, 'x' | 'z' | 'w' | 'd' | 'rot'>[], cellSize = 0.1, inflate = PLAYER_RADIUS) {
  const nx = Math.ceil(size[0] / cellSize), nz = Math.ceil(size[2] / cellSize);
  const blocked = new Uint8Array(nx * nz);
  const ox = -size[0] / 2, oz = -size[2] / 2;
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
    const x = ox + (ix + 0.5) * cellSize, z = oz + (iz + 0.5) * cellSize;
    if (x < ox + inflate || x > -ox - inflate || z < oz + inflate || z > -oz - inflate) { blocked[iz * nx + ix] = 1; continue; }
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
