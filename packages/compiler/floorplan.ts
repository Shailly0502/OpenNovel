// Floor plan for buildings (docs/ARCHITECTURE.md, "Room graph"): places the rooms of a room graph on the floor so
// connected rooms share a wall, cuts a door (or wide opening) where they connect, and rejects overlaps.
// Deterministic: rooms are placed breadth-first from the best-connected room, trying fixed candidates in a fixed
// order, so the same building always gets the same plan.
//
// Rooms are axis-aligned rectangles (never rotated). Each room builds its own 12 cm walls outside its inner
// faces, so neighbours sit 24 cm apart and their two walls form one partition with the door cut through both.
import type { Scene, Wall, Opening } from '../schema/scene.ts';
import { defaultRoomSize } from '../schema/scene.ts';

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
}
export interface PlannedConnection { from: string; to: string; via: 'door' | 'opening'; x: number; z: number; width: number; axis: 'x' | 'z' }
export interface FloorPlan { rooms: PlannedRoom[]; connections: PlannedConnection[]; errors: string[]; warnings: string[] }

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

export function solveFloorplan(b: Building): FloorPlan {
  const errors: string[] = [], warnings: string[] = [];
  const H = b.height ?? 3.0;
  const rooms = new Map(b.rooms.map(r => {
    const [w, d] = r.size ?? defaultRoomSize(r.type, r.capacity);
    return [r.id, { id: r.id, type: r.type, size: [w, H, d] as [number, number, number], x: 0, z: 0, walls: r.walls ?? b.walls ?? 'plain', floor: r.floor ?? b.floor ?? 'wood', openings: r.openings.map(o => ({ ...o })) }];
  }));
  const links = b.connections;
  const degree = (id: string) => links.filter(c => c.from === id || c.to === id).length;
  const placed = new Map<string, Rect>();
  const rectOf = (id: string, x: number, z: number): Rect => { const r = rooms.get(id)!; return { id, x, z, w: r.size[0], d: r.size[2] }; };
  const need = (via: 'door' | 'opening') => (via === 'door' ? DOOR_WIDTH : OPENING_WIDTH) + 0.6;

  // start from the best-connected room (a corridor, usually); ties go to the first listed
  const start = [...b.rooms].sort((p, q) => degree(q.id) - degree(p.id) || b.rooms.indexOf(p) - b.rooms.indexOf(q))[0].id;
  placed.set(start, rectOf(start, 0, 0));
  const queue = [start];
  const bbox = () => {
    const all = [...placed.values()];
    const x0 = Math.min(...all.map(r => r.x - r.w / 2)), x1 = Math.max(...all.map(r => r.x + r.w / 2));
    const z0 = Math.min(...all.map(r => r.z - r.d / 2)), z1 = Math.max(...all.map(r => r.z + r.d / 2));
    return { x0, x1, z0, z1, area: (x1 - x0) * (z1 - z0) };
  };

  while (queue.length) {
    const pid = queue.shift()!;
    const P = placed.get(pid)!;
    const pRoom = rooms.get(pid)!;
    const longX = P.w >= P.d;
    for (const c of links.filter(l => l.from === pid || l.to === pid)) {
      const cid = c.from === pid ? c.to : c.from;
      if (placed.has(cid)) continue;
      const cRoom = rooms.get(cid)!;
      const w = cRoom.size[0], d = cRoom.size[2];
      const n = need(c.via);
      let best: { rect: Rect; score: number } | null = null;
      for (const side of ['north', 'south', 'east', 'west'] as Wall[]) {
        const alongX = side === 'north' || side === 'south';
        const pLen = alongX ? P.w : P.d, cLen = alongX ? w : d;
        const range = pLen / 2 + cLen / 2 - n;                 // offsets that still share `n` metres of wall
        if (range < 0) continue;
        const offs = new Set<number>([r3((cLen - pLen) / 2), r3((pLen - cLen) / 2), 0]);
        for (let o = -range; o <= range + 1e-9; o += 0.5) offs.add(r3(o));
        for (const off of offs) {
          if (Math.abs(off) > range + 1e-9) continue;
          const x = alongX ? P.x + off : P.x + (side === 'east' ? 1 : -1) * (P.w / 2 + PARTITION + w / 2);
          const z = alongX ? P.z + (side === 'south' ? 1 : -1) * (P.d / 2 + PARTITION + d / 2) : P.z + off;
          const rect = rectOf(cid, x, z);
          if ([...placed.values()].some(q => collide(q, rect))) continue;
          // the shared stretch must keep clear of either room's windows and outside doors
          const spanP = sharedSpan(P, side, rect), spanC = sharedSpan(rect, OPPOSITE[side], P);
          if (!spanP || !spanC || spanP[1] - spanP[0] < n - 1e-6) continue;
          const clashes = (spans: [number, number][], s: [number, number]) => spans.some(([a0, a1]) => overlapLen(a0, a1, s[0], s[1]) > 0.01);
          if (clashes(ownSpans(pRoom, side), spanP) || clashes(ownSpans(cRoom, OPPOSITE[side]), spanC)) continue;
          // nor may it cover any other room's windows or outside doors (or have its own covered)
          const covers = [...placed.values()].some(q => (['north', 'south', 'east', 'west'] as Wall[]).some(wl => {
            const s1 = sharedSpan(rect, wl, q), s2 = sharedSpan(q, OPPOSITE[wl], rect);
            return (s1 && clashes(ownSpans(cRoom, wl), s1)) || (s2 && clashes(ownSpans(rooms.get(q.id)!, OPPOSITE[wl]), s2));
          }));
          if (covers) continue;
          placed.set(cid, rect);
          const area = bbox().area;
          placed.delete(cid);
          // compact plans first; along a corridor's long sides; then nearest the middle of the shared wall
          const score = area + (longX === alongX ? 0 : 5) + Math.abs(off) * 0.01;
          if (!best || score < best.score - 1e-9) best = { rect, score };
        }
      }
      if (!best) {
        errors.push(`${cid} can't be placed against ${pid}: no wall of ${pid} has ${n.toFixed(1)} m free of windows, doors and other rooms. Make ${pid} longer, move windows, or connect ${cid} to another room.`);
        continue;
      }
      placed.set(cid, best.rect);
      queue.push(cid);
    }
  }
  for (const r of b.rooms) if (!placed.has(r.id)) { if (!errors.some(e => e.startsWith(r.id))) errors.push(`${r.id} isn't connected to the other rooms; add a connection.`); }
  if (errors.length) return { rooms: [], connections: [], errors, warnings };

  // cut the connections: a door in the middle of each shared stretch, through both walls
  const connections: PlannedConnection[] = [];
  for (const c of links) {
    const A = placed.get(c.from)!, B = placed.get(c.to)!;
    const width = c.via === 'door' ? DOOR_WIDTH : OPENING_WIDTH;
    let done = false;
    for (const wall of ['north', 'south', 'east', 'west'] as Wall[]) {
      const sa = sharedSpan(A, wall, B), sb = sharedSpan(B, OPPOSITE[wall], A);
      if (!sa || !sb) continue;
      if (sa[1] - sa[0] < width + 0.3) { errors.push(`${c.from} and ${c.to} touch along only ${(sa[1] - sa[0]).toFixed(1)} m, too little for a ${c.via}.`); done = true; break; }
      const ca = r3((sa[0] + sa[1]) / 2), cb = r3((sb[0] + sb[1]) / 2);
      rooms.get(c.from)!.openings.push({ wall, kind: c.via, count: 1, center: ca, width, to: c.to });
      rooms.get(c.to)!.openings.push({ wall: OPPOSITE[wall], kind: c.via, count: 1, center: cb, width, to: c.from });
      // world position of the doorway's middle (in the partition)
      const alongX = wall === 'north' || wall === 'south';
      const wx = alongX ? A.x + (wall === 'north' ? ca : -ca) : A.x + (wall === 'east' ? 1 : -1) * (A.w / 2 + WALL_T);
      const wz = alongX ? A.z + (wall === 'south' ? 1 : -1) * (A.d / 2 + WALL_T) : A.z + (wall === 'east' ? ca : -ca);
      connections.push({ from: c.from, to: c.to, via: c.via, x: r3(wx), z: r3(wz), width, axis: alongX ? 'x' : 'z' });
      done = true;
      break;
    }
    if (!done) errors.push(`${c.from} and ${c.to} are connected but don't share a wall in the plan (it came out as a loop). Drop that connection or reorder the rooms.`);
  }

  // outside doors and windows must be on outer walls
  for (const room of rooms.values()) {
    const A = placed.get(room.id)!;
    for (const o of room.openings.filter(x => !x.to)) {
      const spans = ownSpans(room, o.wall);
      for (const q of placed.values()) {
        if (q.id === room.id) continue;
        const s = sharedSpan(A, o.wall, q);
        if (s && spans.some(([a0, a1]) => overlapLen(a0, a1, s[0], s[1]) > 0.01)) {
          errors.push(`${room.id}'s ${o.kind} on the ${o.wall} wall would open into ${q.id}; put it on an outer wall.`);
          break;
        }
      }
    }
  }

  return {
    rooms: [...rooms.values()].map(r => ({ ...r, x: r3(placed.get(r.id)!.x), z: r3(placed.get(r.id)!.z) })),
    connections, errors, warnings,
  };
}
