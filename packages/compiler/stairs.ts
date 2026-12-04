// Stairs between storeys (docs/ARCHITECTURE.md, "Room graph"): a connection `via: "stairs"` puts a flight in the
// lower room, against one of its walls, under a hole in the upper room's floor. The flight is straight when the
// rooms are long enough, else two flights with a half landing between them (a dog-leg: you arrive back at the end
// you started from). Everything here is in plan coordinates (x, z; rooms never rotate).
//
// Sizes: risers at most 0.185 m (the stairs check allows 0.19), treads 0.25 m deep, flights 1.3 m wide (the 1.0 m
// walking path fits between the railings), 1.2 m kept clear at the foot and at the top.
import type { Wall } from '../schema/scene.ts';

export const SLAB = 0.25;            // floor thickness between storeys: one storey up is the room height + SLAB
export const MAX_RISE = 0.185;
export const GOING = 0.25;
export const FLIGHT_W = 1.3;
export const LANDING = 1.1;          // the half landing's depth (a dog-leg)
export const GAP = 0.1;              // between the two flights of a dog-leg (a low wall with the railing on it)
export const CLEAR = 1.2;            // kept free at the foot and at the top (a 1.0 m path turns onto the stair there)

export interface Rect { x: number; z: number; w: number; d: number }
// A part you walk on: a flight rises from y0 to y1 heading `dir` (the way up); a landing is flat (dir null).
export interface StairPart extends Rect { y0: number; y1: number; dir: Wall | null }
export interface StairPlan {
  kind: 'straight' | 'dog-leg';
  box: Rect;                         // the whole stair: the hole in the upper floor (and the lower room's ceiling)
  parts: StairPart[];                // in the order you climb them
  foot: Rect;                        // where you step on, on the lower floor (kept clear)
  top: Rect;                         // where you step off, on the upper floor (kept clear)
  entry: Wall;                       // the side of the box you step onto it from
  exit: Wall;                        // the side of the box you step off it at the top
  wall: Wall;                        // the lower room's wall it stands against
  risers: number; rise: number; going: number; width: number;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const ALONG_X = (w: Wall) => w === 'north' || w === 'south';
// unit vector of a compass direction (north is -z)
const DIR: Record<Wall, [number, number]> = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
const dirOf = (dx: number, dz: number): Wall => (Math.abs(dx) > Math.abs(dz) ? (dx > 0 ? 'east' : 'west') : (dz > 0 ? 'south' : 'north'));
const OPP: Record<Wall, Wall> = { north: 'south', south: 'north', east: 'west', west: 'east' };

export const inside = (a: Rect, b: Rect, m = 0) =>
  a.x - a.w / 2 >= b.x - b.w / 2 + m - 1e-6 && a.x + a.w / 2 <= b.x + b.w / 2 - m + 1e-6 &&
  a.z - a.d / 2 >= b.z - b.d / 2 + m - 1e-6 && a.z + a.d / 2 <= b.z + b.d / 2 - m + 1e-6;
export const overlaps = (a: Rect, b: Rect, m = 0) =>
  Math.abs(a.x - b.x) < (a.w + b.w) / 2 + m - 1e-6 && Math.abs(a.z - b.z) < (a.d + b.d) / 2 + m - 1e-6;

// The two kinds' footprints for a climb, along the wall (length, the clear zones not included) and out from it.
export function stairSizes(climb: number) {
  const n = Math.ceil(climb / MAX_RISE - 1e-9);
  const k = Math.ceil(n / 2);
  return {
    straight: { risers: n, length: n * GOING, depth: FLIGHT_W, need: n * GOING + 2 * CLEAR },
    'dog-leg': { risers: 2 * k, length: k * GOING + LANDING, depth: 2 * FLIGHT_W + GAP, need: k * GOING + LANDING + CLEAR },
  } as const;
}

// Builds a stair of `kind` against `wall` of the lower room `P` (inner rect), its near end at `s0` along the wall
// (the low end of the run, in the wall's +axis), climbing toward +axis (`up` = 1) or -axis (`up` = -1). For a
// dog-leg, `outerFirst` puts the first flight against the wall. y0: the lower floor, climb: up to the upper floor.
export function makeStair(kind: 'straight' | 'dog-leg', P: Rect, wall: Wall, s0: number, up: 1 | -1, outerFirst: boolean, y0: number, climb: number): StairPlan {
  const sz = stairSizes(climb)[kind];
  const ax = ALONG_X(wall);
  const [nx, nz] = DIR[wall];                                  // outward, toward the wall
  const face = ax ? P.z + nz * P.d / 2 : P.x + nx * P.w / 2;   // the wall's inner face (across coordinate)
  const inward = ax ? -nz : -nx;                               // across: from the wall into the room
  // a rect from along a..b (either order) and across c..d (distances in from the wall face)
  const R = (a: number, b: number, c: number, d: number): Rect => {
    const s = (a + b) / 2, sl = Math.abs(b - a), m = face + inward * (c + d) / 2, ml = Math.abs(d - c);
    return ax ? { x: r3(s), z: r3(m), w: r3(sl), d: r3(ml) } : { x: r3(m), z: r3(s), w: r3(ml), d: r3(sl) };
  };
  const upDir = ax ? dirOf(up, 0) : dirOf(0, up);
  const downDir = OPP[upDir];
  const s1 = s0 + up * sz.length;
  const rise = climb / sz.risers;
  if (kind === 'straight') {
    return {
      kind, box: R(s0, s1, 0, FLIGHT_W),
      parts: [{ ...R(s0, s1, 0, FLIGHT_W), y0: r3(y0), y1: r3(y0 + climb), dir: upDir }],
      foot: R(s0 - up * CLEAR, s0, 0, FLIGHT_W), top: R(s1, s1 + up * CLEAR, 0, FLIGHT_W),
      entry: downDir, exit: upDir, wall, risers: sz.risers, rise: r3(rise), going: GOING, width: FLIGHT_W,
    };
  }
  const k = sz.risers / 2, run = k * GOING, mid = y0 + k * rise;
  const [a0, a1] = outerFirst ? [0, FLIGHT_W] : [FLIGHT_W + GAP, 2 * FLIGHT_W + GAP];     // the first flight's strip
  const [b0, b1] = outerFirst ? [FLIGHT_W + GAP, 2 * FLIGHT_W + GAP] : [0, FLIGHT_W];     // the second's
  const sl = s0 + up * run;
  return {
    kind, box: R(s0, s1, 0, 2 * FLIGHT_W + GAP),
    parts: [
      { ...R(s0, sl, a0, a1), y0: r3(y0), y1: r3(mid), dir: upDir },
      { ...R(sl, s1, 0, 2 * FLIGHT_W + GAP), y0: r3(mid), y1: r3(mid), dir: null },
      { ...R(sl, s0, b0, b1), y0: r3(mid), y1: r3(y0 + climb), dir: downDir },
    ],
    foot: R(s0 - up * CLEAR, s0, a0, a1), top: R(s0 - up * CLEAR, s0, b0, b1),
    entry: downDir, exit: downDir, wall, risers: sz.risers, rise: r3(rise), going: GOING, width: FLIGHT_W,
  };
}

// Every way to put a stair between lower room P and upper room C (inner rects): against each wall of P, at either
// end of the run, both directions, both kinds (straight first). The stair and its foot lie in P, the stair and its
// top in C; `keepClear` rects (doorways' floor, other stairs) are kept out of. Best first: straight before
// dog-leg, a wall without windows, nearest a corner.
export function stairOptions(P: Rect, C: Rect, y0: number, climb: number, opts: { keepLower?: Rect[]; keepUpper?: Rect[]; windowWalls?: Wall[] } = {}): StairPlan[] {
  const out: { plan: StairPlan; score: number }[] = [];
  for (const kind of ['straight', 'dog-leg'] as const) {
    for (const wall of ['north', 'south', 'east', 'west'] as Wall[]) {
      const ax = ALONG_X(wall), lo = ax ? P.x - P.w / 2 : P.z - P.d / 2, hi = ax ? P.x + P.w / 2 : P.z + P.d / 2;
      const len = stairSizes(climb)[kind].length;
      for (const up of [1, -1] as const) for (const outerFirst of kind === 'dog-leg' ? [true, false] : [true]) {
        // the low end: as near a corner as the clear zone allows (both ends of the wall), and stepped along
        const starts = new Set<number>();
        const first = up > 0 ? lo + CLEAR : hi - CLEAR, last = up > 0 ? hi - len - (kind === 'straight' ? CLEAR : 0) : lo + len + (kind === 'straight' ? CLEAR : 0);
        for (let t = 0; t <= 1.0001; t += 0.125) starts.add(r3(first + (last - first) * t));
        for (const s0 of starts) {
          if ((last - first) * up < -1e-6) continue;
          const plan = makeStair(kind, P, wall, s0, up, outerFirst, y0, climb);
          if (!inside(plan.box, P) || !inside(plan.foot, P) || !inside(plan.box, C) || !inside(plan.top, C)) continue;
          if ((opts.keepLower ?? []).some(k => overlaps(k, plan.box) || overlaps(k, plan.foot))) continue;
          if ((opts.keepUpper ?? []).some(k => overlaps(k, plan.box) || overlaps(k, plan.top))) continue;
          const corner = Math.min(Math.abs(s0 - up * CLEAR - (up > 0 ? lo : hi)), Math.abs(s0 + up * len - (up > 0 ? hi : lo)));
          const score = (kind === 'straight' ? 0 : 100) + ((opts.windowWalls ?? []).includes(wall) ? 10 : 0) + corner;
          out.push({ plan, score });
        }
      }
    }
  }
  return out.sort((a, b) => a.score - b.score).map(o => o.plan);
}
