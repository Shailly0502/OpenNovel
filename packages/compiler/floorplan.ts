// Floor plan for buildings (docs/ARCHITECTURE.md, "Room graph"): places the rooms of a room graph on the floor so
// connected rooms share a wall, cuts a door (or wide opening) where they connect, and rejects overlaps.
// Deterministic: rooms are placed breadth-first from the best-connected room, trying fixed candidates in a fixed
// order, so the same building always gets the same plan.
//
// Rooms are axis-aligned rectangles (never rotated). Each room builds its own 12 cm walls outside its inner
// faces, so neighbours sit 24 cm apart and their two walls form one partition with the door cut through both.
//
// Storeys: rooms on level 1 and 2 stand on the floor below (every part of an upper room is over a lower room or
// a partition between two: no overhangs). Level 0 is placed first; then each upper level starts from the rooms a
// `stairs` connection joins to a room below (placed over it where a stair fits, flush with its walls or the floor
// below's outline where it can be), and grows through that level's own connections. The stairs are placed last,
// once every doorway is known, clear of them (stairs.ts).
import type { Scene, Wall, Opening } from '../schema/scene.ts';
import { defaultRoomSize, MAX_LEVEL } from '../schema/scene.ts';
import { stairOptions, stairSizes, SLAB, CLEAR } from './stairs.ts';
import type { StairPlan } from './stairs.ts';

export const WALL_T = 0.12;
export const PARTITION = 2 * WALL_T;           // gap between neighbouring rooms' inner faces
export const DOOR_WIDTH = 1.2;                 // doors between rooms: wide enough for the 1.0 m walking path
export const OPENING_WIDTH = 2.0;

type Building = NonNullable<Scene['building']>;
export interface PlannedRoom {
  id: string; type: string;
  size: [number, number, number];              // inner width, height, depth
  x: number; z: number;                        // centre of the floor
  walls: string; floor: string;
  openings: Opening[];                         // the room's own windows and outside doors, plus connection doors
  level: number;                               // storey (0 ground); its floor is level × (height + SLAB) up
}
export interface PlannedConnection { from: string; to: string; via: 'door' | 'opening'; x: number; z: number; width: number; axis: 'x' | 'z' }
export interface PlannedStair extends StairPlan { id: string; lower: string; upper: string }
export interface FloorPlan { rooms: PlannedRoom[]; connections: PlannedConnection[]; stairs: PlannedStair[]; errors: string[]; warnings: string[] }

const OPPOSITE: Record<Wall, Wall> = { north: 'south', south: 'north', east: 'west', west: 'east' };
const r3 = (n: number) => Math.round(n * 1000) / 1000;

interface Rect { id: string; x: number; z: number; w: number; d: number }
const overlapLen = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0);
// Two rooms collide when their walls would run into each other: closer than the partition on both axes.
const collide = (a: Rect, b: Rect) =>
  overlapLen(a.x - a.w / 2, a.x + a.w / 2, b.x - b.w / 2, b.x + b.w / 2) > -PARTITION + 1e-6 &&
  overlapLen(a.z - a.d / 2, a.z + a.d / 2, b.z - b.d / 2, b.z + b.d / 2) > -PARTITION + 1e-6;

// The stretch of `wall` (as offsets along the wall, room frame) that touches `other`, or null.
function sharedSpan(a: Rect, wall: Wall, b: Rect): [number, number] | null {
  const tol = 1e-3;
  if (wall === 'north' || wall === 'south') {
    const facing = wall === 'north' ? Math.abs((a.z - a.d / 2) - (b.z + b.d / 2) - PARTITION) < tol : Math.abs((b.z - b.d / 2) - (a.z + a.d / 2) - PARTITION) < tol;
    if (!facing) return null;
    const lo = Math.max(a.x - a.w / 2, b.x - b.w / 2), hi = Math.min(a.x + a.w / 2, b.x + b.w / 2);
    if (hi - lo <= tol) return null;
    // offsets along the wall: north runs +x, south runs -x (wallFrame's t)
    return wall === 'north' ? [lo - a.x, hi - a.x] : [-(hi - a.x), -(lo - a.x)];
  }
  const facing = wall === 'west' ? Math.abs((a.x - a.w / 2) - (b.x + b.w / 2) - PARTITION) < tol : Math.abs((b.x - b.w / 2) - (a.x + a.w / 2) - PARTITION) < tol;
  if (!facing) return null;
  const lo = Math.max(a.z - a.d / 2, b.z - b.d / 2), hi = Math.min(a.z + a.d / 2, b.z + b.d / 2);
  if (hi - lo <= tol) return null;
  // east runs +z, west runs -z
  return wall === 'east' ? [lo - a.z, hi - a.z] : [-(hi - a.z), -(lo - a.z)];
}

// Where an opening on a wall sits as a span along that wall, for the room's own (outside) openings.
function ownSpans(room: { size: [number, number, number]; openings: Opening[] }, wall: Wall): [number, number][] {
  const L = wall === 'north' || wall === 'south' ? room.size[0] : room.size[2];
  const list = room.openings.filter(o => o.wall === wall && !o.to);
  if (!list.length) return [];
  if (list.some(o => o.full)) return [[-L / 2, L / 2]];
  // explicit centres, or spread evenly like resolveOpenings does; widths as built (windows 1.0, doors 1.0)
  const spread = list.filter(o => o.center === undefined).flatMap(o => Array.from({ length: o.count }, () => o));
  const spans: [number, number][] = list.filter(o => o.center !== undefined).map(o => { const w = o.width ?? 1; return [o.center! - w / 2, o.center! + w / 2]; });
  spread.forEach((o, i) => { const c = -L / 2 + (L * (i + 0.5)) / spread.length, w = o.width ?? 1; spans.push([c - w / 2 - 0.3, c + w / 2 + 0.3]); });
  return spans;
}

// How far a doorway's floor is kept clear in front of it (stairs keep out of it).
const DOOR_CLEAR = 1.2;
// The floor kept clear in front of each doorway of a room (its own outside doors and connection doorways).
function doorZones(room: { size: [number, number, number]; openings: Opening[] }, at: Rect): Rect[] {
  const out: Rect[] = [];
  for (const o of room.openings) {
    if (o.kind === 'window') continue;
    const L = o.wall === 'north' || o.wall === 'south' ? room.size[0] : room.size[2];
    const centres = o.center !== undefined ? [o.center] : Array.from({ length: o.count }, (_, i) => -L / 2 + (L * (i + 0.5)) / o.count);
    for (const c of centres) {
      const w = (o.width ?? 1.2) + 0.3;
      if (o.wall === 'north') out.push({ id: '', x: at.x + c, z: at.z - at.d / 2 + DOOR_CLEAR / 2, w, d: DOOR_CLEAR });
      if (o.wall === 'south') out.push({ id: '', x: at.x - c, z: at.z + at.d / 2 - DOOR_CLEAR / 2, w, d: DOOR_CLEAR });
      if (o.wall === 'east') out.push({ id: '', x: at.x + at.w / 2 - DOOR_CLEAR / 2, z: at.z + c, w: DOOR_CLEAR, d: w });
      if (o.wall === 'west') out.push({ id: '', x: at.x - at.w / 2 + DOOR_CLEAR / 2, z: at.z - c, w: DOOR_CLEAR, d: w });
    }
  }
  return out;
}

export function solveFloorplan(b: Building): FloorPlan {
  const errors: string[] = [], warnings: string[] = [];
  const H = b.height ?? 3.0;
  const climb = H + SLAB;
  const rooms = new Map(b.rooms.map(r => {
    const [w, d] = r.size ?? defaultRoomSize(r.type, r.capacity);
    return [r.id, { id: r.id, type: r.type, size: [w, H, d] as [number, number, number], x: 0, z: 0, walls: r.walls ?? b.walls ?? 'plain', floor: r.floor ?? b.floor ?? 'wood', openings: r.openings.map(o => ({ ...o })), level: r.level ?? 0 }];
  }));
  const levelOf = (id: string) => rooms.get(id)!.level;
  const links = b.connections;
  const flat = links.filter(l => l.via !== 'stairs');                 // doorways: rooms on one level
  const stairLinks = links.filter(l => l.via === 'stairs');
  const degree = (id: string) => flat.filter(c => c.from === id || c.to === id).length;
  const placed = new Map<string, Rect>();
  const rectOf = (id: string, x: number, z: number): Rect => { const r = rooms.get(id)!; return { id, x, z, w: r.size[0], d: r.size[2] }; };
  const need = (via: 'door' | 'opening') => (via === 'door' ? DOOR_WIDTH : OPENING_WIDTH) + 0.6;
  const onLevel = (lv: number) => [...placed.values()].filter(r => levelOf(r.id) === lv);
  // an upper room stands on the floor below: every point over a room of the level below, or over a partition
  const supported = (rect: Rect, lv: number) => {
    if (lv === 0) return true;
    const below = onLevel(lv - 1).map(q => ({ ...q, w: q.w + PARTITION + 0.02, d: q.d + PARTITION + 0.02 }));
    const nx = Math.max(2, Math.ceil(rect.w / 0.25) + 1), nz = Math.max(2, Math.ceil(rect.d / 0.25) + 1);
    for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
      const x = rect.x - rect.w / 2 + 0.01 + ((rect.w - 0.02) * i) / (nx - 1), z = rect.z - rect.d / 2 + 0.01 + ((rect.d - 0.02) * j) / (nz - 1);
      if (!below.some(q => Math.abs(x - q.x) <= q.w / 2 && Math.abs(z - q.z) <= q.d / 2)) return false;
    }
    return true;
  };
  const bbox = (lv: number) => {
    const all = onLevel(lv);
    const x0 = Math.min(...all.map(r => r.x - r.w / 2)), x1 = Math.max(...all.map(r => r.x + r.w / 2));
    const z0 = Math.min(...all.map(r => r.z - r.d / 2)), z1 = Math.max(...all.map(r => r.z + r.d / 2));
    return { x0, x1, z0, z1, area: (x1 - x0) * (z1 - z0) };
  };

  // place `cid` against placed room `pid` (same level) through connection `c`
  const placeBeside = (pid: string, cid: string, via: 'door' | 'opening') => {
    const P = placed.get(pid)!, pRoom = rooms.get(pid)!, cRoom = rooms.get(cid)!, lv = cRoom.level;
    const longX = P.w >= P.d;
    const w = cRoom.size[0], d = cRoom.size[2];
    const n = need(via);
    let best: { rect: Rect; score: number } | null = null;
    for (const side of ['north', 'south', 'east', 'west'] as Wall[]) {
      const alongX = side === 'north' || side === 'south';
      const pLen = alongX ? P.w : P.d, cLen = alongX ? w : d;
      const range = pLen / 2 + cLen / 2 - n;                 // offsets that still share `n` metres of wall
      if (range < 0) continue;
      const offs = new Set<number>([r3((cLen - pLen) / 2), r3((pLen - cLen) / 2), 0]);
      for (let o = -range; o <= range + 1e-9; o += 0.5) offs.add(r3(o));
      // upper levels: lined up with the rooms below (over one exactly, or flush with its sides)
      for (const q of lv ? onLevel(lv - 1) : []) {
        const qc = alongX ? q.x : q.z, qLen = alongX ? q.w : q.d, pc = alongX ? P.x : P.z;
        for (const c of [qc, qc - qLen / 2 + cLen / 2, qc + qLen / 2 - cLen / 2]) offs.add(r3(c - pc));
      }
      for (const off of offs) {
        if (Math.abs(off) > range + 1e-9) continue;
        const x = alongX ? P.x + off : P.x + (side === 'east' ? 1 : -1) * (P.w / 2 + PARTITION + w / 2);
        const z = alongX ? P.z + (side === 'south' ? 1 : -1) * (P.d / 2 + PARTITION + d / 2) : P.z + off;
        const rect = rectOf(cid, x, z);
        if (onLevel(lv).some(q => collide(q, rect))) continue;
        if (!supported(rect, lv)) continue;
        // the shared stretch must keep clear of either room's windows and outside doors
        const spanP = sharedSpan(P, side, rect), spanC = sharedSpan(rect, OPPOSITE[side], P);
        if (!spanP || !spanC || spanP[1] - spanP[0] < n - 1e-6) continue;
        const clashes = (spans: [number, number][], s: [number, number]) => spans.some(([a0, a1]) => overlapLen(a0, a1, s[0], s[1]) > 0.01);
        if (clashes(ownSpans(pRoom, side), spanP) || clashes(ownSpans(cRoom, OPPOSITE[side]), spanC)) continue;
        // nor may it cover any other room's windows or outside doors (or have its own covered)
        const covers = onLevel(lv).some(q => (['north', 'south', 'east', 'west'] as Wall[]).some(wl => {
          const s1 = sharedSpan(rect, wl, q), s2 = sharedSpan(q, OPPOSITE[wl], rect);
          return (s1 && clashes(ownSpans(cRoom, wl), s1)) || (s2 && clashes(ownSpans(rooms.get(q.id)!, OPPOSITE[wl]), s2));
        }));
        if (covers) continue;
        placed.set(cid, rect);
        const area = bbox(lv).area;
        placed.delete(cid);
        // compact plans first; along a corridor's long sides; then nearest the middle of the shared wall
        const score = area + (longX === alongX ? 0 : 5) + Math.abs(off) * 0.01;
        if (!best || score < best.score - 1e-9) best = { rect, score };
      }
    }
    return best?.rect ?? null;
  };

  // place upper room `cid` over lower room `pid` (stairs between them): where a stair fits in both
  const placeAbove = (pid: string, cid: string) => {
    const P = placed.get(pid)!, cRoom = rooms.get(cid)!, lv = cRoom.level, w = cRoom.size[0], d = cRoom.size[2];
    const box = bbox(lv - 1);
    const xs = new Set([P.x, P.x - P.w / 2 + w / 2, P.x + P.w / 2 - w / 2, box.x0 + w / 2, box.x1 - w / 2].map(r3));
    const zs = new Set([P.z, P.z - P.d / 2 + d / 2, P.z + P.d / 2 - d / 2, box.z0 + d / 2, box.z1 - d / 2].map(r3));
    let best: { rect: Rect; score: number } | null = null;
    for (const x of xs) for (const z of zs) {
      const rect = rectOf(cid, x, z);
      if (onLevel(lv).some(q => collide(q, rect))) continue;
      if (!supported(rect, lv)) continue;
      if (!stairOptions(P, rect, 0, climb).length) continue;
      // most over the room below, then flush with the floor below's outline (a straight facade), then centred
      const ov = Math.max(0, overlapLen(P.x - P.w / 2, P.x + P.w / 2, x - w / 2, x + w / 2)) * Math.max(0, overlapLen(P.z - P.d / 2, P.z + P.d / 2, z - d / 2, z + d / 2));
      const flush = [Math.abs(x - w / 2 - box.x0), Math.abs(x + w / 2 - box.x1), Math.abs(z - d / 2 - box.z0), Math.abs(z + d / 2 - box.z1)].filter(e => e < 1e-3).length;
      const score = -ov * 10 - flush + (Math.abs(x - P.x) + Math.abs(z - P.z)) * 0.01;
      if (!best || score < best.score - 1e-9) best = { rect, score };
    }
    return best?.rect ?? null;
  };

  for (let lv = 0; lv <= MAX_LEVEL; lv++) {
    const mine = b.rooms.filter(r => (r.level ?? 0) === lv);
    if (!mine.length) continue;
    const queue: string[] = [];
    if (lv === 0) {
      // start from the best-connected room (a corridor, usually); ties go to the first listed
      const start = [...mine].sort((p, q) => degree(q.id) - degree(p.id) || b.rooms.indexOf(p) - b.rooms.indexOf(q))[0].id;
      placed.set(start, rectOf(start, 0, 0));
      queue.push(start);
    }
    for (let guard = 0; guard < 4 * mine.length + 4; guard++) {
      // rooms the stairs bring up from the level below (once their lower room is placed)
      if (!queue.length) {
        const s = stairLinks.find(l => { const [lo, hi] = levelOf(l.from) < levelOf(l.to) ? [l.from, l.to] : [l.to, l.from]; return levelOf(hi) === lv && placed.has(lo) && !placed.has(hi); });
        if (!s) break;
        const [lo, hi] = levelOf(s.from) < levelOf(s.to) ? [s.from, s.to] : [s.to, s.from];
        const rect = placeAbove(lo, hi);
        if (!rect) {
          const sz = stairSizes(climb);
          errors.push(`${hi} can't stand over ${lo} with stairs between them: a stair needs ${sz.straight.need.toFixed(1)} m (straight) or ${sz['dog-leg'].need.toFixed(1)} × ${(sz['dog-leg'].depth).toFixed(1)} m (two flights) of floor in both rooms, and ${hi} must be over the floor below. Make ${lo} and ${hi} bigger, or put the stairs in another room.`);
          placed.set(hi, rectOf(hi, NaN, NaN));                 // marks it handled (never used: errors return early)
          continue;
        }
        placed.set(hi, rect);
        queue.push(hi);
      }
      while (queue.length) {
        const pid = queue.shift()!;
        for (const c of flat.filter(l => l.from === pid || l.to === pid)) {
          const cid = c.from === pid ? c.to : c.from;
          if (placed.has(cid)) continue;
          const rect = placeBeside(pid, cid, c.via as 'door' | 'opening');
          if (!rect) {
            const n = need(c.via as 'door' | 'opening');
            errors.push(`${cid} can't be placed against ${pid}: no wall of ${pid} has ${n.toFixed(1)} m free of windows, doors and other rooms${lv ? ' with the floor below under it' : ''}. Make ${pid} longer, move windows, or connect ${cid} to another room.`);
            continue;
          }
          placed.set(cid, rect);
          queue.push(cid);
        }
      }
    }
  }
  for (const r of b.rooms) if (!placed.has(r.id)) { if (!errors.some(e => e.startsWith(r.id))) errors.push(`${r.id} isn't connected to the other rooms${(r.level ?? 0) > 0 ? ' (an upper room needs stairs to the level below, or a doorway to a room that has them)' : ''}; add a connection.`); }
  if (errors.length) return { rooms: [], connections: [], stairs: [], errors, warnings };

  // cut the connections: a door in the middle of each shared stretch, through both walls
  const connections: PlannedConnection[] = [];
  for (const c of flat) {
    const A = placed.get(c.from)!, B = placed.get(c.to)!;
    const via = c.via as 'door' | 'opening';
    const width = via === 'door' ? DOOR_WIDTH : OPENING_WIDTH;
    let done = false;
    for (const wall of ['north', 'south', 'east', 'west'] as Wall[]) {
      const sa = sharedSpan(A, wall, B), sb = sharedSpan(B, OPPOSITE[wall], A);
      if (!sa || !sb) continue;
      if (sa[1] - sa[0] < width + 0.3) { errors.push(`${c.from} and ${c.to} touch along only ${(sa[1] - sa[0]).toFixed(1)} m, too little for a ${via}.`); done = true; break; }
      const ca = r3((sa[0] + sa[1]) / 2), cb = r3((sb[0] + sb[1]) / 2);
      rooms.get(c.from)!.openings.push({ wall, kind: via, count: 1, center: ca, width, to: c.to });
      rooms.get(c.to)!.openings.push({ wall: OPPOSITE[wall], kind: via, count: 1, center: cb, width, to: c.from });
      // world position of the doorway's middle (in the partition)
      const alongX = wall === 'north' || wall === 'south';
      const wx = alongX ? A.x + (wall === 'north' ? ca : -ca) : A.x + (wall === 'east' ? 1 : -1) * (A.w / 2 + WALL_T);
      const wz = alongX ? A.z + (wall === 'south' ? 1 : -1) * (A.d / 2 + WALL_T) : A.z + (wall === 'east' ? ca : -ca);
      connections.push({ from: c.from, to: c.to, via, x: r3(wx), z: r3(wz), width, axis: alongX ? 'x' : 'z' });
      done = true;
      break;
    }
    if (!done) errors.push(`${c.from} and ${c.to} are connected but don't share a wall in the plan (it came out as a loop). Drop that connection or reorder the rooms.`);
  }

  // outside doors and windows must be on outer walls (walls facing no room of the same level)
  for (const room of rooms.values()) {
    const A = placed.get(room.id)!;
    for (const o of room.openings.filter(x => !x.to)) {
      const spans = ownSpans(room, o.wall);
      for (const q of onLevel(room.level)) {
        if (q.id === room.id) continue;
        const s = sharedSpan(A, o.wall, q);
        if (s && spans.some(([a0, a1]) => overlapLen(a0, a1, s[0], s[1]) > 0.01)) {
          errors.push(`${room.id}'s ${o.kind} on the ${o.wall} wall would open into ${q.id}; put it on an outer wall.`);
          break;
        }
      }
    }
  }

  // the stairs: in the lower room, clear of every doorway's floor on both levels and of other stairs
  const stairs: PlannedStair[] = [];
  for (const l of stairLinks) {
    const [lo, hi] = levelOf(l.from) < levelOf(l.to) ? [l.from, l.to] : [l.to, l.from];
    const P = placed.get(lo)!, C = placed.get(hi)!;
    const others = stairs.flatMap(s => [s.box, s.foot, s.top]);
    const keepLower = [...doorZones(rooms.get(lo)!, P), ...others];
    const keepUpper = [...doorZones(rooms.get(hi)!, C), ...others];
    const windowWalls = rooms.get(lo)!.openings.filter(o => o.kind === 'window').map(o => o.wall);
    const opt = stairOptions(P, C, levelOf(lo) * climb, climb, { keepLower, keepUpper, windowWalls })[0];
    if (!opt) {
      errors.push(`the stairs from ${lo} up to ${hi} don't fit clear of their doorways (they need ${CLEAR} m clear at the foot and top, and doorways keep ${DOOR_CLEAR} m in front of them clear). Make ${lo} or ${hi} bigger, or move doors and connections.`);
      continue;
    }
    stairs.push({ ...opt, id: `stairs-${lo}-${hi}`, lower: lo, upper: hi });
  }
  if (errors.length) return { rooms: [], connections: [], stairs: [], errors, warnings };

  return {
    rooms: [...rooms.values()].map(r => ({ ...r, x: r3(placed.get(r.id)!.x), z: r3(placed.get(r.id)!.z) })),
    connections, stairs, errors, warnings,
  };
}
