// The outside of a building standing in an exterior, from its floor plan and a building kit (packages/assets/kits/):
//   1. The outline: the union of the rooms, each grown by its wall and the kit's wall line (where the pieces stand),
//      split into straight stretches facing out, with their outer and inner corners.
//   2. Each stretch is cut into kit-width slots (stretched a little to fit exactly). Doors and windows go into
//      slots inside the room they belong to, and the room's own openings are moved to match the pieces' holes,
//      so the hole in the room's wall and the hole in the piece line up (planShell, before openings resolve).
//   3. The pieces (buildShell): a wall, window or door piece per slot, corner pieces at outer corners, the roof
//      (the kit's own pieces when they fit the room, else generated from the outline in the kit's colours), and
//      the plinth, veranda deck, railing and steps up to each outside door.
// Storeys (a room's `level`): each storey's outline gets its own pieces, one storey pitch (the room height + the
// floor slab) above the one below, on a band of the plinth's stone that covers the floor between them. A room with
// nothing above gets its roof; one partly under the storey above gets a flat terrace over the rest; one fully under
// it gets none (things `on` it stand on the roof of the room above).
// No kit means a plain outside (the rooms' own walls) with a generated roof. Nothing here knows what kind of
// building it is: a house, a church and a temple hall differ only in their kit, rooms and options.
import type { Part, V3, RoofColours } from '../assets/generate.ts';
import { box, cbox, cyl, meshPart, quad, curvedRoofParts } from '../assets/generate.ts';
import type { KitDef, RoofKind } from '../assets/kits.ts';
import { pieceKey } from '../assets/kits.ts';
import type { CatalogKitPiece } from '../assets/search.ts';
import type { PlanOpening, Wall } from '../schema/scene.ts';
import { WALL_T } from './floorplan.ts';
import { SLAB } from './stairs.ts';

type Pieces = Record<string, CatalogKitPiece>;
export interface ShellRoom { id: string; x: number; z: number; w: number; d: number; h: number; roof?: RoofKind; level?: number }
const lvOf = (r: ShellRoom) => r.level ?? 0;
export interface Rect { x: number; z: number; w: number; d: number }
export interface Instance { file: string; position: V3; rotationY: number; scale: V3 }

const OUT: Record<Wall, [number, number]> = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
const ALONG_X = (w: Wall) => w === 'north' || w === 'south';
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const DECK_T = 0.08;

// ---- 1. outline ----

interface Segment { wall: Wall; line: number; s0: number; s1: number; convex: [boolean, boolean]; level: number }
interface Slot { seg: number; s: number; width: number; kind: 'wall' | 'window' | 'door'; room?: string }

// Where the pieces' wall line runs, out from a room's inner face: through the room's wall, then as far as the
// thickest piece reaches inwards (so no piece shows inside the room).
export function wallLineOffset(kit: KitDef, pieces: Pieces): number {
  const names = kit.pack && kit.pieces ? [...kit.pieces.wall, ...kit.pieces.window, kit.pieces.door] : [];
  const d0 = Math.max(0, ...names.map(n => -(pieces[pieceKey(kit.pack!, n)]?.min[2] ?? 0)));
  return r3(WALL_T + Math.min(d0, WALL_T + 0.2));
}

function outline(rects: Rect[], level = 0): Segment[] {
  const xs = [...new Set(rects.flatMap(r => [r3(r.x - r.w / 2), r3(r.x + r.w / 2)]))].sort((a, b) => a - b);
  const zs = [...new Set(rects.flatMap(r => [r3(r.z - r.d / 2), r3(r.z + r.d / 2)]))].sort((a, b) => a - b);
  const inside = (x: number, z: number) => rects.some(r => Math.abs(x - r.x) < r.w / 2 - 1e-6 && Math.abs(z - r.z) < r.d / 2 - 1e-6);
  const cell = (i: number, j: number) => i >= 0 && j >= 0 && i < xs.length - 1 && j < zs.length - 1 && inside((xs[i] + xs[i + 1]) / 2, (zs[j] + zs[j + 1]) / 2);
  const raw: Omit<Segment, 'convex' | 'level'>[] = [];
  for (let i = 0; i < xs.length - 1; i++) for (let j = 0; j < zs.length - 1; j++) {
    if (!cell(i, j)) continue;
    if (!cell(i, j - 1)) raw.push({ wall: 'north', line: zs[j], s0: xs[i], s1: xs[i + 1] });
    if (!cell(i, j + 1)) raw.push({ wall: 'south', line: zs[j + 1], s0: xs[i], s1: xs[i + 1] });
    if (!cell(i - 1, j)) raw.push({ wall: 'west', line: xs[i], s0: zs[j], s1: zs[j + 1] });
    if (!cell(i + 1, j)) raw.push({ wall: 'east', line: xs[i + 1], s0: zs[j], s1: zs[j + 1] });
  }
  // merge touching pieces of the same line
  raw.sort((a, b) => a.wall.localeCompare(b.wall) || a.line - b.line || a.s0 - b.s0);
  const merged: Omit<Segment, 'convex' | 'level'>[] = [];
  for (const s of raw) {
    const last = merged[merged.length - 1];
    if (last && last.wall === s.wall && Math.abs(last.line - s.line) < 1e-6 && Math.abs(last.s1 - s.s0) < 1e-6) last.s1 = s.s1;
    else merged.push({ ...s });
  }
  // an end is an outer corner when the ground just past it, just inside the line, is outside the building
  return merged.map(s => {
    const n = OUT[s.wall], ax = ALONG_X(s.wall);
    const probe = (end: number, dir: number) => {
      const a = end + dir * 0.01, b = s.line - (ax ? n[1] : n[0]) * 0.01;
      return !inside(ax ? a : b, ax ? b : a);
    };
    return { ...s, convex: [probe(s.s0, -1), probe(s.s1, 1)] as [boolean, boolean], level };
  });
}

// world point on a segment's line at s
const at = (seg: { wall: Wall; line: number }, s: number): [number, number] => (ALONG_X(seg.wall) ? [s, seg.line] : [seg.line, s]);
// a room's offset along its wall (layout.ts wallFrame: north runs +x, south -x, east +z, west -z) <-> world s
const toCenter = (wall: Wall, r: ShellRoom, s: number) => (wall === 'north' ? s - r.x : wall === 'south' ? r.x - s : wall === 'east' ? s - r.z : r.z - s);
const toS = (wall: Wall, r: ShellRoom, c: number) => (wall === 'north' ? r.x + c : wall === 'south' ? r.x - c : wall === 'east' ? r.z + c : r.z - c);

// ---- 2. slots and openings ----

export interface ShellPlan {
  off: number;                         // the wall line, out from the rooms' inner faces
  segments: Segment[];
  slots: Slot[];
  sy: number;                          // pieces' height scale
  warnings: string[];
}

// Cut the outline into slots and put each room's outside doors and windows into them, rewriting the openings
// (centre, width, sill, height) to the pieces' holes. Openings into other rooms are left alone. Kits without
// pieces keep the openings as given.
export function planShell(kit: KitDef, pieces: Pieces, rooms: ShellRoom[], openings: Map<string, PlanOpening[]>): ShellPlan {
  const warnings: string[] = [];
  const off = wallLineOffset(kit, pieces);
  // each storey's own outline (an upper storey stands inside the one below)
  const levels = [...new Set(rooms.map(lvOf))].sort((a, b) => a - b);
  const segments = levels.flatMap(lv => outline(rooms.filter(r => lvOf(r) === lv).map(r => ({ x: r.x, z: r.z, w: r.w + 2 * off, d: r.d + 2 * off })), lv));
  const slots: Slot[] = [];
  segments.forEach((seg, i) => {
    const L = seg.s1 - seg.s0, n = Math.max(1, Math.round(L / kit.module)), step = L / n;
    for (let k = 0; k < n; k++) slots.push({ seg: i, s: seg.s0 + (k + 0.5) * step, width: step, kind: 'wall' });
  });
  const piece = (name: string | undefined) => (name && kit.pack ? pieces[pieceKey(kit.pack, name)] : undefined);
  const wallPiece = piece(kit.pieces?.wall[0]);
  const H = Math.max(...rooms.map(r => r.h));
  const sy = wallPiece ? (H + 0.1) / wallPiece.max[1] : 1;
  if (!kit.pack || !kit.pieces) return { off, segments, slots, sy, warnings };
  const win = piece(kit.pieces.window[0]), door = piece(kit.pieces.door);
  if (!wallPiece || !win?.hole || !door?.hole) {
    warnings.push(`the ${kit.name} kit's pieces aren't in the catalogue (run npm run assets:pull); its walls are left plain.`);
    return { off, segments, slots: slots.map(s => ({ ...s })), sy: 1, warnings: [...warnings, 'kit-missing'] };
  }
  const widthOf = (p: CatalogKitPiece) => p.max[0] - p.min[0];
  const moduleW = widthOf(wallPiece);
  for (const r of rooms) {
    const list = openings.get(r.id) ?? [];
    const outer = list.filter(o => !o.to || o.to === 'yard');
    if (!outer.length) continue;
    const keep = list.filter(o => !outer.includes(o));
    const placed: PlanOpening[] = [];
    for (const wall of ['north', 'south', 'east', 'west'] as Wall[]) {
      const mine = outer.filter(o => o.wall === wall);
      if (!mine.length) continue;
      const line = wall === 'north' ? r.z - r.d / 2 - off : wall === 'south' ? r.z + r.d / 2 + off : wall === 'east' ? r.x + r.w / 2 + off : r.x - r.w / 2 - off;
      const [lo, hi] = ALONG_X(wall) ? [r.x - r.w / 2, r.x + r.w / 2] : [r.z - r.d / 2, r.z + r.d / 2];
      const free = slots.filter(sl => {
        const seg = segments[sl.seg];
        if (seg.level !== lvOf(r) || seg.wall !== wall || Math.abs(seg.line - line) > 1e-3 || sl.kind !== 'wall') return false;
        const half = (win.hole!.width * sl.width) / moduleW / 2 + 0.1;
        return sl.s - half >= lo && sl.s + half <= hi;
      }).sort((a, b) => a.s - b.s);
      const take = (sl: Slot, o: PlanOpening, kind: 'door' | 'window') => {
        const p = kind === 'door' ? door : win, sx = sl.width / widthOf(p);
        sl.kind = kind; sl.room = r.id;
        placed.push({ ...o, count: 1, full: undefined, center: r3(toCenter(wall, r, sl.s)), width: r3(p.hole!.width * sx), sill: kind === 'window' ? r3(p.hole!.bottom * sy) : undefined, height: r3(p.hole!.height * sy) });
        free.splice(free.indexOf(sl), 1);
      };
      // doors first, in the slot nearest where they were asked for (the middle by default)
      // (a door piece as wide as several modules takes that many neighbouring slots, joined into one)
      const span = Math.max(1, Math.round(widthOf(door) / moduleW));
      for (const o of mine.filter(o => o.kind !== 'window')) {
        const want = toS(wall, r, o.center ?? 0);
        const runs: Slot[][] = [];
        for (let i = 0; i + span <= free.length; i++) {
          const run = free.slice(i, i + span);
          const w = run.reduce((a, x) => a + x.width, 0), m = run.reduce((a, x) => a + x.s, 0) / run.length, half = (door.hole!.width * w) / widthOf(door) / 2 + 0.1;
          if (m - half >= lo && m + half <= hi && run.every((x, k) => k === 0 || (x.seg === run[k - 1].seg && Math.abs(x.s - run[k - 1].s - (x.width + run[k - 1].width) / 2) < 1e-3))) runs.push(run);
        }
        const mid = (run: Slot[]) => run.reduce((a, x) => a + x.s, 0) / run.length;
        const run = runs.sort((a, b) => Math.abs(mid(a) - want) - Math.abs(mid(b) - want))[0];
        if (!run) { warnings.push(`kit-fit: ${r.id}'s ${wall} wall has no room for its door in the ${kit.name} kit (it takes ${span} module${span > 1 ? 's' : ''}); make the room wider.`); placed.push(o); continue; }
        const joined: Slot = { ...run[0], s: mid(run), width: run.reduce((a, x) => a + x.width, 0) };
        for (const x of run.slice(1)) { slots.splice(slots.indexOf(x), 1); free.splice(free.indexOf(x), 1); }
        Object.assign(run[0], joined);
        take(run[0], o, 'door');
      }
      // windows: spread over what's left (a full window wall becomes a window in every slot)
      const wins = mine.filter(o => o.kind === 'window');
      const fixedAt = wins.filter(o => o.piece || o.center !== undefined);
      const spread = wins.filter(o => !o.piece && o.center === undefined && !o.full).flatMap(o => Array.from({ length: o.count }, () => o));
      for (const o of fixedAt) {
        const want = toS(wall, r, o.center ?? 0);
        const sl = [...free].sort((a, b) => Math.abs(a.s - want) - Math.abs(b.s - want))[0];
        if (sl) take(sl, o, 'window');
        else warnings.push(`kit-fit: ${r.id}'s ${wall} wall has no slot left for ${o.piece ?? 'a window'} in the ${kit.name} kit.`);
      }
      if (wins.some(o => o.full)) { warnings.push(`kit-fit: the ${kit.name} kit has no glass walls; ${r.id}'s ${wall} wall gets a window in every slot instead.`); for (const sl of [...free]) take(sl, wins.find(o => o.full)!, 'window'); }
      const m = free.length, k = Math.min(spread.length, m);
      if (spread.length > m) warnings.push(`kit-fit: ${r.id}'s ${wall} wall takes ${m} window${m === 1 ? '' : 's'} in the ${kit.name} kit (${spread.length} asked); the rest are left out.`);
      const picks = Array.from({ length: k }, (_, i) => free[Math.min(m - 1, Math.round(((i + 0.5) * m) / k - 0.5))]);
      [...new Set(picks)].forEach((sl, i) => take(sl, spread[i], 'window'));
    }
    openings.set(r.id, [...keep, ...placed]);
  }
  return { off, segments, slots, sy, warnings };
}

// ---- 3. the pieces ----

export interface ShellSpec {
  kit: KitDef; pieces: Pieces; rooms: ShellRoom[]; plan: ShellPlan;
  raised: number; veranda: number; roof: RoofKind;
  doors: { room: string; wall: Wall; center: number; width: number }[];   // the outside doors, as resolved (room frame)
  wallColour: string;                  // the rooms' wall finish, for gables that match the walls
  seed: string;
}
export interface ShellResult {
  parts: Part[];
  pieces: Instance[];
  platform: Rect & { y: number };       // the plinth and deck (or just the footprint)
  walls: Rect[];                        // solid wall bands round each room (the deck stops at them)
  steps: (Rect & { y0: number; y1: number; dir: Wall })[];
  passages: (Rect & { room: string; axis: 'x' | 'z' })[];   // axis: the doorway's width runs along it (the strip runs through the wall across it)
  doors: { room: string; wall: Wall; x: number; z: number; width: number; foot: [number, number] }[];
  roofTops: Record<string, V3>;         // where things stand on each room's roof
  roofClear: Record<string, number>;    // half the side of the square round that spot clear of the other rooms' roofs
  height: number;
  warnings: string[];
}

// How far pieces stand out past the wall line (window boxes and sills count), the solid wall band round each
// room, and the platform (plinth and deck) under the whole building: the walls' box plus the veranda.
function footprint(kit: KitDef, pieces: Pieces, allRooms: ShellRoom[], veranda: number, off: number) {
  const rooms = allRooms.filter(r => lvOf(r) === 0);     // the ground storey stands on the platform
  const piece = (name: string | undefined) => (name && kit.pack ? pieces[pieceKey(kit.pack, name)] : undefined);
  const usePieces = !!(kit.pack && kit.pieces && piece(kit.pieces.wall[0]));
  const outer = usePieces ? Math.max(0.05, ...[...kit.pieces!.wall, ...kit.pieces!.window, kit.pieces!.door].map(n => piece(n)?.max[2] ?? 0)) : kit.posts ? kit.posts.radius : 0;
  const lineRects = rooms.map(r => ({ x: r.x, z: r.z, w: r.w + 2 * off, d: r.d + 2 * off }));
  const walls = lineRects.map(r => ({ x: r.x, z: r.z, w: r3(r.w + 2 * outer), d: r3(r.d + 2 * outer) }));
  const bx0 = Math.min(...walls.map(r => r.x - r.w / 2)), bx1 = Math.max(...walls.map(r => r.x + r.w / 2));
  const bz0 = Math.min(...walls.map(r => r.z - r.d / 2)), bz1 = Math.max(...walls.map(r => r.z + r.d / 2));
  const edge = veranda > 0 ? veranda : 0.15;
  const P = { x: r3((bx0 + bx1) / 2), z: r3((bz0 + bz1) / 2), w: r3(bx1 - bx0 + 2 * edge), d: r3(bz1 - bz0 + 2 * edge) };
  return { usePieces, outer, lineRects, walls, P };
}
export function platformRect(kit: KitDef, pieces: Pieces, rooms: ShellRoom[], veranda: number): Rect {
  return footprint(kit, pieces, rooms, veranda, wallLineOffset(kit, pieces)).P;
}

export function buildShell(s: ShellSpec): ShellResult {
  const { kit, pieces, rooms, plan } = s;
  const parts: Part[] = [], inst: Instance[] = [], warnings: string[] = [];
  const R = s.raised, off = plan.off;
  const piece = (name: string | undefined) => (name && kit.pack ? pieces[pieceKey(kit.pack, name)] : undefined);
  const H = Math.max(...rooms.map(r => r.h));
  const fpr = footprint(kit, pieces, rooms, s.veranda, off);
  const usePieces = fpr.usePieces && !plan.warnings.includes('kit-missing');
  const { outer, walls, P } = fpr;
  const base = rooms.filter(r => lvOf(r) === 0);
  const lineOf = (r: ShellRoom): Rect => ({ x: r.x, z: r.z, w: r.w + 2 * off, d: r.d + 2 * off });
  const lineRects = base.map(lineOf);
  const pitch = H + SLAB, yOf = (lv: number) => R + lv * pitch;
  const px0 = P.x - P.w / 2, px1 = P.x + P.w / 2, pz0 = P.z - P.d / 2, pz1 = P.z + P.d / 2;
  const pl = kit.plinth;

  // plinth and deck: the deck covers the platform except the rooms' own floors
  if (R > DECK_T + 0.02) {
    const inset = s.veranda > 0.5 ? 0.35 : 0;
    parts.push(box(px0 + inset, 0, pz0 + inset, px1 - inset, R - DECK_T, pz1 - inset, pl.stone));
    if (inset) {
      const nx = Math.max(1, Math.round(P.w / 2.4)), nz = Math.max(1, Math.round(P.d / 2.4));
      for (let i = 0; i <= nx; i++) for (const z of [pz0 + 0.15, pz1 - 0.15]) parts.push(cyl(px0 + 0.15 + ((P.w - 0.3) * i) / nx, 0, z, 0.08, R - DECK_T, pl.trim, { segments: 8 }));
      for (let i = 1; i < nz; i++) for (const x of [px0 + 0.15, px1 - 0.15]) parts.push(cyl(x, 0, pz0 + 0.15 + ((P.d - 0.3) * i) / nz, 0.08, R - DECK_T, pl.trim, { segments: 8 }));
    }
  }
  const deckTop = R, deckBot = Math.max(0, R - DECK_T);
  for (const c of subtract({ x0: px0, x1: px1, z0: pz0, z1: pz1 }, base.map(r => ({ x0: r.x - r.w / 2, x1: r.x + r.w / 2, z0: r.z - r.d / 2, z1: r.z + r.d / 2 })))) {
    parts.push(box(c.x0, deckBot, c.z0, c.x1, deckTop, c.z1, s.veranda > 0 ? pl.deck : pl.stone));
  }
  if (s.veranda > 0) {
    parts.push(box(px0 - 0.03, deckBot - 0.12, pz0 - 0.03, px1 + 0.03, deckBot, pz0 + 0.06, pl.trim), box(px0 - 0.03, deckBot - 0.12, pz1 - 0.06, px1 + 0.03, deckBot, pz1 + 0.03, pl.trim));
    parts.push(box(px0 - 0.03, deckBot - 0.12, pz0, px0 + 0.06, deckBot, pz1, pl.trim), box(px1 - 0.06, deckBot - 0.12, pz0, px1 + 0.03, deckBot, pz1, pl.trim));
  }

  // steps up to each outside door, from the platform's edge outward
  const steps: ShellResult['steps'] = [], doors: ShellResult['doors'] = [], passages: ShellResult['passages'] = [];
  const stepGaps: { wall: Wall; s: number; half: number }[] = [];
  for (const d of s.doors) {
    const r = rooms.find(x => x.id === d.room)!;
    const n = OUT[d.wall], ax = ALONG_X(d.wall);
    const sAlong = toS(d.wall, r, d.center);
    const face = d.wall === 'north' ? r.z - r.d / 2 - WALL_T : d.wall === 'south' ? r.z + r.d / 2 + WALL_T : d.wall === 'east' ? r.x + r.w / 2 + WALL_T : r.x - r.w / 2 - WALL_T;
    const lineAt = face + (ax ? n[1] : n[0]) * (off - WALL_T);
    const edgeAt = ax ? (n[1] < 0 ? pz0 : pz1) : (n[0] < 0 ? px0 : px1);
    const [dx, dz] = at({ wall: d.wall, line: lineAt }, sAlong);
    const nst = Math.max(1, Math.ceil(R / 0.17)), rise = R / nst, run = 0.3, len = nst * run, sw = d.width + 0.8;
    const sgn = ax ? n[1] : n[0];
    for (let k = 0; k < nst; k++) {
      const o0 = edgeAt + sgn * k * run, o1 = edgeAt + sgn * (k + 1) * run, top = R - (k + 1) * rise;
      if (top <= 0.001) continue;
      const [a0, a1] = [Math.min(o0, o1), Math.max(o0, o1)];
      parts.push(ax ? box(sAlong - sw / 2, 0, a0, sAlong + sw / 2, top, a1, k % 2 ? pl.deck : pl.stone) : box(a0, 0, sAlong - sw / 2, a1, top, sAlong + sw / 2, k % 2 ? pl.deck : pl.stone));
    }
    const mid = edgeAt + sgn * len / 2;
    for (const sd of [-1, 1]) parts.push(ax ? cbox(sAlong + sd * (sw / 2 + 0.05), R / 2, mid, 0.1, R, len, 0, pl.trim) : cbox(mid, R / 2, sAlong + sd * (sw / 2 + 0.05), len, R, 0.1, 0, pl.trim));
    steps.push({ ...(ax ? { x: r3(sAlong), z: r3(mid), w: r3(sw), d: r3(len) } : { x: r3(mid), z: r3(sAlong), w: r3(len), d: r3(sw) }), y0: 0, y1: R, dir: (({ north: 'south', south: 'north', east: 'west', west: 'east' }) as const)[d.wall] });
    stepGaps.push({ wall: d.wall, s: sAlong, half: sw / 2 + 0.05 });
    // the doorway through the wall: inner face to past the pieces
    // (from 0.6 m inside the room, past where the 1.0 m path's floor stops, to a body's width past the pieces)
    const depth = off + outer + 1.15, cIn = face - (ax ? n[1] : n[0]) * WALL_T, cMid = cIn + (ax ? n[1] : n[0]) * (depth / 2 - 0.6);
    passages.push({ ...(ax ? { x: r3(sAlong), z: r3(cMid), w: r3(d.width), d: r3(depth) } : { x: r3(cMid), z: r3(sAlong), w: r3(depth), d: r3(d.width) }), room: d.room, axis: ax ? 'x' : 'z' });
    const footAt = edgeAt + sgn * (len + 0.8);
    doors.push({ room: d.room, wall: d.wall, x: r3(dx), z: r3(dz), width: d.width, foot: (ax ? [r3(sAlong), r3(footAt)] : [r3(footAt), r3(sAlong)]) as [number, number] });
  }

  // railing round the deck's edge (kits with one), open where steps come up
  if (pl.rail && s.veranda > 0.3) {
    const rail = (x0: number, z0: number, x1: number, z1: number) => {
      const len = Math.hypot(x1 - x0, z1 - z0);
      if (len < 0.2) return;
      const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, along = Math.abs(x1 - x0) > Math.abs(z1 - z0);
      parts.push(cbox(mx, R + 0.45, mz, along ? len : 0.08, 0.06, along ? 0.08 : len, 0, pl.rail!), cbox(mx, R + 0.2, mz, along ? len : 0.05, 0.04, along ? 0.05 : len, 0, pl.rail!));
      const k = Math.max(1, Math.round(len / 1.2));
      for (let i = 0; i <= k; i++) parts.push(cbox(x0 + ((x1 - x0) * i) / k, R + 0.24, z0 + ((z1 - z0) * i) / k, 0.08, 0.48, 0.08, 0, pl.rail!));
    };
    const e = 0.06;
    const side = (wall: Wall, a: number, b: number, line: number) => {
      const gaps = stepGaps.filter(g => g.wall === wall).sort((p, q) => p.s - q.s);
      let cur = a;
      for (const g of gaps) { if (g.s - g.half > cur) seg(cur, g.s - g.half); cur = g.s + g.half; }
      if (b > cur) seg(cur, b);
      function seg(u: number, v: number) { ALONG_X(wall) ? rail(u, line, v, line) : rail(line, u, line, v); }
    };
    side('north', px0 + e, px1 - e, pz0 + e); side('south', px0 + e, px1 - e, pz1 - e); side('west', pz0 + e, pz1 - e, px0 + e); side('east', pz0 + e, pz1 - e, px1 - e);
  }

  // walls: kit pieces in the slots, corners at outer corners; or posts and beams; or nothing (plain)
  const wallTop = R + H + 0.1;
  let roofBase = wallTop;
  if (usePieces) {
    const wp = piece(kit.pieces!.wall[0])!, moduleW = wp.max[0] - wp.min[0];
    let k = 0;
    for (const sl of plan.slots) {
      const seg = plan.segments[sl.seg], n = OUT[seg.wall], [x, z] = at(seg, sl.s);
      const name = sl.kind === 'door' ? kit.pieces!.door : sl.kind === 'window' ? kit.pieces!.window[k++ % kit.pieces!.window.length] : kit.pieces!.wall[hash(`${s.seed}|${sl.seg}|${sl.s.toFixed(2)}`) % kit.pieces!.wall.length];
      const p = piece(name);
      if (!p) continue;
      const sc: V3 = [r3(sl.width / (p.max[0] - p.min[0])), r3(plan.sy), 1];
      const y = r3(yOf(seg.level));
      inst.push({ file: p.file, position: [r3(x), y, r3(z)], rotationY: r3(Math.atan2(n[0], n[1])), scale: sc });
      if (sl.kind === 'window' && kit.pieces!.windowFill && piece(kit.pieces!.windowFill)) inst.push({ file: piece(kit.pieces!.windowFill)!.file, position: [r3(x), y, r3(z)], rotationY: r3(Math.atan2(n[0], n[1])), scale: sc });
    }
    const cp = piece(kit.pieces!.corner);
    if (cp) for (const seg of plan.segments) for (const [end, convex] of [[seg.s0, seg.convex[0]], [seg.s1, seg.convex[1]]] as [number, boolean][]) {
      if (!convex) continue;
      // each outer corner is the end of two stretches; place it from the north/south one only
      if (!ALONG_X(seg.wall)) continue;
      const n = OUT[seg.wall], side = end === seg.s0 ? -1 : 1, [x, z] = at(seg, end);
      // turn the piece so its bulk (its bounds' centre) points out of the corner
      const cx = (cp.min[0] + cp.max[0]) / 2, cz = (cp.min[2] + cp.max[2]) / 2;
      let best = 0, bd = -Infinity;
      for (const th of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) { const wx = cx * Math.cos(th) + cz * Math.sin(th), wz = -cx * Math.sin(th) + cz * Math.cos(th); const sc = wx * side + wz * n[1]; if (sc > bd + 1e-6) { bd = sc; best = th; } }
      inst.push({ file: cp.file, position: [r3(x), r3(yOf(seg.level)), r3(z)], rotationY: r3(best), scale: [1, r3((H + 0.1) / cp.max[1]), 1] });
    }
  } else if (kit.posts) {
    const { radius, colour, beam } = kit.posts;
    const doorsAt = doors.map(d => ({ wall: d.wall, x: d.x, z: d.z, half: d.width / 2 + radius + 0.02 }));
    for (const seg of plan.segments) {
      const L = seg.s1 - seg.s0, n = Math.max(1, Math.round(L / kit.module));
      for (let i = 0; i <= n; i++) {
        // every corner ends one north/south stretch and one east/west stretch: its post comes from the former
        if ((i === 0 || i === n) && !ALONG_X(seg.wall)) continue;
        const sAt = seg.s0 + (L * i) / n, [x, z] = at(seg, sAt);
        if (doorsAt.some(d => d.wall === seg.wall && Math.abs((ALONG_X(seg.wall) ? x - d.x : z - d.z)) < d.half && Math.abs((ALONG_X(seg.wall) ? z - d.z : x - d.x)) < 0.3)) continue;
        parts.push(cyl(r3(x), R, r3(z), radius, H + beam.height, colour, { segments: 12 }));
      }
      const [ax0, az0] = at(seg, seg.s0), [ax1, az1] = at(seg, seg.s1), bw = radius + 0.02;
      parts.push(box(Math.min(ax0, ax1) - bw, R + H, Math.min(az0, az1) - bw, Math.max(ax0, ax1) + bw, R + H + beam.height, Math.max(az0, az1) + bw, beam.colour));
    }
    roofBase = R + H + beam.height;
    // a dark filler between each room's ceiling slab and the roof, so no gap shows
    for (const r of lineRects) parts.push(box(r.x - r.w / 2, wallTop, r.z - r.d / 2, r.x + r.w / 2, roofBase, r.z + r.d / 2, beam.colour));
  }

  // the band between storeys: under each upper storey's walls, from the top of the walls below to its floor, a
  // little proud of the pieces, round the outer corners
  for (const seg of plan.segments.filter(g => g.level > 0)) {
    const n = OUT[seg.wall], ax = ALONG_X(seg.wall), sg = ax ? n[1] : n[0];
    const out = (usePieces ? outer : WALL_T * 0.5) + 0.04, inn = off - WALL_T;
    const a = seg.s0 - (seg.convex[0] ? out : 0), b = seg.s1 + (seg.convex[1] ? out : 0);
    const c0 = seg.line - sg * inn, c1 = seg.line + sg * out;
    const [y0, y1] = [yOf(seg.level) - SLAB + 0.08, yOf(seg.level) + 0.02];
    parts.push(ax ? box(a, y0, Math.min(c0, c1), b, y1, Math.max(c0, c1), pl.stone) : box(Math.min(c0, c1), y0, a, Math.max(c0, c1), y1, b, pl.stone));
  }

  // roofs
  const colours: RoofColours = { ...kit.roof.colours, gable: kit.roof.colours.gable === 'walls' ? s.wallColour : kit.roof.colours.gable };
  const roofTops: Record<string, V3> = {}, roofClear: Record<string, number> = {}, extents: Record<string, Extent> = {};
  let top = roofBase;
  const overPlatform = kit.roof.over === 'platform';
  if (overPlatform && s.veranda > 0 && pl.posts) {
    // posts at the deck's edge carrying the eaves (the tops of the steps kept clear), eave beams, a board ceiling
    const m = 0.12, ex = Math.max(1, Math.round(P.w / 3)), ez = Math.max(1, Math.round(P.d / 3)), postR = kit.posts?.radius ?? 0.12;
    const pts: [number, number][] = [];
    for (let i = 0; i <= ex; i++) for (const z of [pz0 + m, pz1 - m]) pts.push([px0 + m + ((P.w - 2 * m) * i) / ex, z]);
    for (let i = 1; i < ez; i++) for (const x of [px0 + m, px1 - m]) pts.push([x, pz0 + m + ((P.d - 2 * m) * i) / ez]);
    for (const [x, z] of pts) {
      const blocked = stepGaps.some(g => (ALONG_X(g.wall) ? Math.abs(z - (OUT[g.wall][1] < 0 ? pz0 + m : pz1 - m)) < 0.01 && Math.abs(x - g.s) < g.half + 0.1 : Math.abs(x - (OUT[g.wall][0] < 0 ? px0 + m : px1 - m)) < 0.01 && Math.abs(z - g.s) < g.half + 0.1));
      if (!blocked) parts.push(cyl(r3(x), R, r3(z), postR * 0.8, roofBase - R, kit.posts?.colour ?? pl.trim, { segments: 10 }));
    }
    const eb = kit.posts?.beam.colour ?? pl.trim;
    parts.push(box(px0, roofBase - 0.22, pz0, px1, roofBase, pz0 + 0.24, eb), box(px0, roofBase - 0.22, pz1 - 0.24, px1, roofBase, pz1, eb));
    parts.push(box(px0, roofBase - 0.22, pz0, px0 + 0.24, roofBase, pz1, eb), box(px1 - 0.24, roofBase - 0.22, pz0, px1, roofBase, pz1, eb));
    for (const c of subtract({ x0: px0, x1: px1, z0: pz0, z1: pz1 }, lineRects.map(r => ({ x0: r.x - r.w / 2, x1: r.x + r.w / 2, z0: r.z - r.d / 2, z1: r.z + r.d / 2 })))) parts.push(box(c.x0, roofBase - 0.03, c.z0, c.x1, roofBase, c.z1, colours.under));
  }
  const roofFor = (kind: RoofKind, rect: Rect, id: string | null, y0 = roofBase) => {
    const res = roofParts(kind, rect, y0, kit, pieces, colours, plan.sy, s.wallColour);
    parts.push(...res.parts); inst.push(...res.pieces); warnings.push(...res.warnings);
    top = Math.max(top, res.top);
    if (id) extents[id] = res.extent;
    return res.stand;
  };
  if (overPlatform) {
    const stand = roofFor(s.roof, { x: P.x, z: P.z, w: P.w, d: P.d }, null);
    for (const r of rooms) { roofTops[r.id] = stand; roofClear[r.id] = r3(Math.min(P.w, P.d) / 2); }
  } else {
    // a room's roof sits on its own storey's walls; the storey above covers some rooms (all or part)
    const roofBaseOf = (lv: number) => roofBase + lv * pitch;
    const box2 = (r: Rect): Box2 => ({ x0: r.x - r.w / 2, x1: r.x + r.w / 2, z0: r.z - r.d / 2, z1: r.z + r.d / 2 });
    const covered = new Map<string, ShellRoom[]>();                 // room -> the rooms right above it
    const standArea: Record<string, Rect> = {};                     // the part of the roof things stand on
    for (const r of rooms) {
      const lr = lineOf(r), lv = lvOf(r);
      const above = rooms.filter(u => lvOf(u) === lv + 1 && overlap(box2(lineOf(u)), box2(lr)));
      if (!above.length) { roofTops[r.id] = roofFor(r.roof ?? s.roof, lr, r.id, roofBaseOf(lv)); standArea[r.id] = lr; continue; }
      covered.set(r.id, above);
      const rest = subtract(box2(lr), above.map(u => box2(lineOf(u)))).filter(c => (c.x1 - c.x0) > 0.3 && (c.z1 - c.z0) > 0.3);
      if (!rest.length) continue;
      // a flat terrace over the part left open: a parapet only along the storey's outer edge
      const level = rooms.filter(u => lvOf(u) === lv).map(u => box2(lineOf(u)));
      const outside = (x: number, z: number) => !level.some(q => x > q.x0 && x < q.x1 && z > q.z0 && z < q.z1);
      const y0 = roofBaseOf(lv), t = 0.18;
      for (const c of rest) {
        const e = { n: outside((c.x0 + c.x1) / 2, c.z0 - 0.01), s: outside((c.x0 + c.x1) / 2, c.z1 + 0.01), w: outside(c.x0 - 0.01, (c.z0 + c.z1) / 2), e: outside(c.x1 + 0.01, (c.z0 + c.z1) / 2) };
        const x0 = c.x0 - (e.w ? 0.1 : 0), x1 = c.x1 + (e.e ? 0.1 : 0), z0 = c.z0 - (e.n ? 0.1 : 0), z1 = c.z1 + (e.s ? 0.1 : 0);
        parts.push(box(x0, y0, z0, x1, y0 + 0.2, z1, colours.tile));
        if (e.n) parts.push(box(x0, y0 + 0.2, z0, x1, y0 + 0.55, z0 + t, colours.edge));
        if (e.s) parts.push(box(x0, y0 + 0.2, z1 - t, x1, y0 + 0.55, z1, colours.edge));
        if (e.w) parts.push(box(x0, y0 + 0.2, z0, x0 + t, y0 + 0.55, z1, colours.edge));
        if (e.e) parts.push(box(x1 - t, y0 + 0.2, z0, x1, y0 + 0.55, z1, colours.edge));
      }
      const big = rest.sort((p, q) => (q.x1 - q.x0) * (q.z1 - q.z0) - (p.x1 - p.x0) * (p.z1 - p.z0))[0];
      standArea[r.id] = { x: (big.x0 + big.x1) / 2, z: (big.z0 + big.z1) / 2, w: big.x1 - big.x0, d: big.z1 - big.z0 };
      roofTops[r.id] = [r3(standArea[r.id].x), r3(y0 + 0.2), r3(standArea[r.id].z)];
      extents[r.id] = extentOf(lr, 0.1);
      top = Math.max(top, y0 + 0.55);
    }
    // how much of each roof is clear round its standing spot: within its own walls and out from under the
    // other rooms' roofs (a neighbour's eaves and gable overhang reach over a lower roof)
    rooms.forEach(r => {
      if (!roofTops[r.id]) return;
      const [cx, , cz] = roofTops[r.id];
      let h = Math.min(standArea[r.id].w, standArea[r.id].d) / 2;
      for (const [id, e] of Object.entries(extents)) {
        if (id === r.id || roofTops[id][1] <= roofTops[r.id][1]) continue;   // only what rises above this roof's standing level
        const gx = Math.max(e.x0 - cx, cx - e.x1), gz = Math.max(e.z0 - cz, cz - e.z1);
        if (gx < h && gz < h) h = Math.max(0, gx, gz);
      }
      roofClear[r.id] = r3(h);
    });
    // a room under the storey above, roof and all: what stands on it stands on the roof of the room above its middle
    const topOf = (r: ShellRoom): ShellRoom => {
      const above = covered.get(r.id);
      if (!above || roofTops[r.id]) return r;
      const mid = above.find(u => Math.abs(r.x - u.x) <= u.w / 2 && Math.abs(r.z - u.z) <= u.d / 2) ?? above[0];
      return topOf(mid);
    };
    for (const r of rooms) if (!roofTops[r.id]) { const t = topOf(r); roofTops[r.id] = roofTops[t.id]; roofClear[r.id] = roofClear[t.id]; }
  }

  return { parts, pieces: inst, platform: { ...P, y: R }, walls, steps, passages, doors, roofTops, roofClear, height: r3(top), warnings };
}

// ---- roofs ----

type Extent = { x0: number; x1: number; z0: number; z1: number };
const extentOf = (r: Rect, m = 0): Extent => ({ x0: r.x - r.w / 2 - m, x1: r.x + r.w / 2 + m, z0: r.z - r.d / 2 - m, z1: r.z + r.d / 2 + m });

function roofParts(kind: RoofKind, rect: Rect, y0: number, kit: KitDef, pieces: Pieces, col: RoofColours, sy: number, wallColour: string): { parts: Part[]; pieces: Instance[]; top: number; stand: V3; extent: Extent; warnings: string[] } {
  const piece = (name: string) => (kit.pack ? pieces[pieceKey(kit.pack, name)] : undefined);
  const warnings: string[] = [];
  if (kind === 'kit' && kit.roof.sizes && kit.pack) {
    // the pack's whole roof nearest this room's size (either way round), stretched to fit; its gable fronts
    let best: { name: string; turn: boolean; err: number; nom: [number, number] } | null = null;
    for (const [name, nom] of Object.entries(kit.roof.sizes)) {
      if (!piece(name)) continue;
      for (const turn of [false, true]) {
        const [w, d] = turn ? [rect.d, rect.w] : [rect.w, rect.d];
        const err = Math.max(Math.abs(w - nom[0]) / nom[0], Math.abs(d - nom[1]) / nom[1]);
        if (!best || err < best.err) best = { name, turn, err, nom };
      }
    }
    if (best && best.err <= 0.18) {
      const p = piece(best.name)!, [w, d] = best.turn ? [rect.d, rect.w] : [rect.w, rect.d];
      const sx = w / best.nom[0], sz = d / best.nom[1], cx = (p.min[0] + p.max[0]) / 2, cz = (p.min[2] + p.max[2]) / 2;
      const rot = best.turn ? Math.PI / 2 : 0;
      // place so the piece's middle lands on the room's middle (rotating its own centre offset with it)
      const ox = -(cx * sx) * Math.cos(rot) - (cz * sz) * Math.sin(rot), oz = (cx * sx) * Math.sin(rot) - (cz * sz) * Math.cos(rot);
      const out: Instance[] = [{ file: p.file, position: [r3(rect.x + ox), r3(y0), r3(rect.z + oz)], rotationY: rot, scale: [r3(sx), r3(Math.min(1.15, Math.max(0.85, (sx + sz) / 2))), r3(sz)] }];
      const front = kit.roof.fronts?.[String(best.nom[0])];
      const fp = front ? piece(front) : undefined;
      if (fp) for (const sgn of [-1, 1]) {
        // the gable ends sit on the wall line at either end of the ridge, facing out
        const th = rot + (sgn > 0 ? 0 : Math.PI), dist = d / 2;
        const fx = best.turn ? rect.x + sgn * dist : rect.x, fz = best.turn ? rect.z : rect.z + sgn * dist;
        out.push({ file: fp.file, position: [r3(fx), r3(y0), r3(fz)], rotationY: r3(th), scale: [r3(sx), out[0].scale[1], 1] });
      }
      const topY = y0 + p.max[1] * out[0].scale[1];
      // its footprint: the piece's own (eaves and gable overhangs included), scaled and turned
      const [hw, hd] = [Math.max(-p.min[0], p.max[0]) * sx, Math.max(-p.min[2], p.max[2]) * sz];
      const extent = extentOf({ x: rect.x, z: rect.z, w: 2 * (best.turn ? hd : hw), d: 2 * (best.turn ? hw : hd) });
      return { parts: [], pieces: out, top: topY, stand: [rect.x, r3(topY), rect.z], extent, warnings };
    }
    warnings.push(`kit-fit: no ${kit.name} roof fits a ${rect.w.toFixed(1)} × ${rect.d.toFixed(1)} m room (sizes ${Object.values(kit.roof.sizes).map(s => `${s[0]}×${s[1]}`).join(', ')} m to the wall line); it gets a generated gable roof in the kit's colours.`);
    kind = 'gable';
  }
  if (kind === 'kit' && kit.roof.tiles && kit.pack) {
    // flat-roof tiles over the room: centre tiles, edge tiles facing out, corner tiles
    const t = kit.roof.tiles, c = piece(t.center), sd = piece(t.side), co = piece(t.corner);
    if (c && sd && co) {
      const tw = c.max[0] - c.min[0], nx = Math.max(1, Math.round(rect.w / tw)), nz = Math.max(1, Math.round(rect.d / tw));
      const sx = rect.w / (nx * tw), sz = rect.d / (nz * tw), out: Instance[] = [];
      for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
        const x = rect.x - rect.w / 2 + (i + 0.5) * tw * sx, z = rect.z - rect.d / 2 + (j + 0.5) * tw * sz;
        const ex = nx === 1 ? 0 : i === 0 ? -1 : i === nx - 1 ? 1 : 0, ez = nz === 1 ? 0 : j === 0 ? -1 : j === nz - 1 ? 1 : 0;
        // which piece and which way: side tiles have their edge at local +z; corners at local +z and -x
        let p = c, rot = 0;
        if (ex && ez) { p = co; rot = pickTurn([[0, 1], [-1, 0]], [[0, ez], [ex, 0]]); }
        else if (ex || ez) { p = sd; rot = pickTurn([[0, 1]], [[ex, ez]]); }
        const turned = Math.abs(Math.sin(rot)) > 0.5;
        out.push({ file: p.file, position: [r3(x), r3(y0), r3(z)], rotationY: r3(rot), scale: [r3(turned ? sz : sx), 1, r3(turned ? sx : sz)] });
      }
      return { parts: [], pieces: out, top: y0 + sd.max[1], stand: [rect.x, r3(y0 + c.max[1]), rect.z], extent: extentOf(rect), warnings };
    }
    kind = 'flat';
  }
  if (kind === 'kit') kind = kit.roof.default === 'kit' ? 'gable' : kit.roof.default;
  const ov = kit.roof.overhang ?? 0.5, pitch = kit.roof.pitch ?? 0.6;
  const parts: Part[] = [];
  const ax = rect.w / 2 + ov, az = rect.d / 2 + ov;
  if (kit.roof.curved && kind !== 'flat') {
    const ps = curvedRoofParts(ax, az, y0, kind as 'hip-and-gable' | 'gable' | 'hip', col).map(p => shiftPart(p, rect.x, rect.z));
    const topY = Math.max(...ps.flatMap(p => (p.kind === 'box' ? [p.max[1]] : p.kind === 'mesh' ? p.tris.filter((_, i) => i % 3 === 1) : [p.base[1] + p.height])));
    return { parts: ps, pieces: [], top: topY, stand: [rect.x, r3(topY), rect.z], extent: extentOf(rect, ov + 0.3), warnings };   // + the upturned corners
  }
  if (kind === 'flat') {
    // a slab with a low parapet round its edge
    const x0 = rect.x - rect.w / 2 - 0.1, x1 = rect.x + rect.w / 2 + 0.1, z0 = rect.z - rect.d / 2 - 0.1, z1 = rect.z + rect.d / 2 + 0.1, t = 0.18;
    parts.push(box(x0, y0, z0, x1, y0 + 0.2, z1, col.tile));
    parts.push(box(x0, y0 + 0.2, z0, x1, y0 + 0.55, z0 + t, col.edge), box(x0, y0 + 0.2, z1 - t, x1, y0 + 0.55, z1, col.edge));
    parts.push(box(x0, y0 + 0.2, z0 + t, x0 + t, y0 + 0.55, z1 - t, col.edge), box(x1 - t, y0 + 0.2, z0 + t, x1, y0 + 0.55, z1 - t, col.edge));
    return { parts, pieces: [], top: y0 + 0.55, stand: [rect.x, r3(y0 + 0.2), rect.z], extent: extentOf(rect, 0.1), warnings };
  }
  // straight gable or hip: the ridge along the longer side
  const longX = rect.w >= rect.d, A = longX ? ax : az, B = longX ? az : ax, Bw = B - ov;
  const P = (a: number, y: number, b: number): V3 => (longX ? [rect.x + a, y, rect.z + b] : [rect.x + b, y, rect.z + a]);
  const yr = y0 + Bw * pitch, ye = y0 - ov * pitch;
  const tiles: number[] = [], under: number[] = [], gable: number[] = [], fascia: number[] = [];
  const a1 = kind === 'hip' ? Math.max(0, A - B) : A;
  quad(tiles, P(-A, ye, B), P(A, ye, B), P(a1, yr, 0), P(-a1, yr, 0));
  quad(tiles, P(A, ye, -B), P(-A, ye, -B), P(-a1, yr, 0), P(a1, yr, 0));
  const dn = 0.12;
  quad(under, P(-A, ye - dn, B), P(-a1, yr - dn, 0), P(a1, yr - dn, 0), P(A, ye - dn, B));
  quad(under, P(A, ye - dn, -B), P(a1, yr - dn, 0), P(-a1, yr - dn, 0), P(-A, ye - dn, -B));
  if (kind === 'hip') {
    tiles.push(...P(A, ye, B), ...P(A, ye, -B), ...P(a1, yr, 0), ...P(-A, ye, -B), ...P(-A, ye, B), ...P(-a1, yr, 0));
    under.push(...P(A, ye - dn, B), ...P(a1, yr - dn, 0), ...P(A, ye - dn, -B), ...P(-A, ye - dn, -B), ...P(-a1, yr - dn, 0), ...P(-A, ye - dn, B));
  } else {
    // gable ends: triangles on the end walls up to the ridge
    const g = A - ov;
    for (const sgn of [-1, 1]) gable.push(...P(sgn * g, y0, Bw), ...P(sgn * g, y0, -Bw), ...P(sgn * g, yr - 0.02, 0));
  }
  for (const sgn of [-1, 1]) quad(fascia, P(-A, ye - dn, sgn * B), P(A, ye - dn, sgn * B), P(A, ye, sgn * B), P(-A, ye, sgn * B));
  parts.push(meshPart(tiles, col.tile), meshPart(under, col.under), meshPart(fascia, col.edge));
  if (gable.length) parts.push(meshPart(gable, col.gable === 'walls' ? wallColour : col.gable));
  if (a1 > 0.1) parts.push(cbox(...P(0, yr + 0.05, 0), longX ? 2 * a1 + 0.1 : 0.22, 0.14, longX ? 0.22 : 2 * a1 + 0.1, 0, col.ridge ?? col.edge));
  return { parts, pieces: [], top: yr + 0.12, stand: [rect.x, r3(yr), rect.z], extent: extentOf(rect, ov), warnings };
}

// ---- helpers ----

// the turn (multiple of 90°) that takes each local direction to the wanted world direction
function pickTurn(local: [number, number][], want: [number, number][]): number {
  for (const th of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const ok = local.every(([lx, lz], i) => { const wx = lx * Math.cos(th) + lz * Math.sin(th), wz = -lx * Math.sin(th) + lz * Math.cos(th); return Math.abs(wx - want[i][0]) < 0.01 && Math.abs(wz - want[i][1]) < 0.01; });
    if (ok) return th;
  }
  return 0;
}

export function shiftPart(p: Part, x: number, z: number): Part {
  if (p.kind === 'box') return { ...p, min: [p.min[0] + x, p.min[1], p.min[2] + z], max: [p.max[0] + x, p.max[1], p.max[2] + z] };
  if (p.kind === 'cyl') return { ...p, base: [p.base[0] + x, p.base[1], p.base[2] + z] };
  return { ...p, tris: p.tris.map((v, i) => r3(i % 3 === 0 ? v + x : i % 3 === 2 ? v + z : v)) };
}

// a rectangle minus others, as rectangles (grid cells merged along x)
interface Box2 { x0: number; x1: number; z0: number; z1: number }
function subtract(a: Box2, holes: Box2[]): Box2[] {
  const xs = [...new Set([a.x0, a.x1, ...holes.flatMap(h => [h.x0, h.x1])].map(r3).filter(v => v >= a.x0 - 1e-6 && v <= a.x1 + 1e-6))].sort((p, q) => p - q);
  const zs = [...new Set([a.z0, a.z1, ...holes.flatMap(h => [h.z0, h.z1])].map(r3).filter(v => v >= a.z0 - 1e-6 && v <= a.z1 + 1e-6))].sort((p, q) => p - q);
  const out: Box2[] = [];
  for (let j = 0; j < zs.length - 1; j++) {
    let run: Box2 | null = null;
    for (let i = 0; i < xs.length - 1; i++) {
      const cx = (xs[i] + xs[i + 1]) / 2, cz = (zs[j] + zs[j + 1]) / 2;
      const hole = holes.some(h => cx > h.x0 && cx < h.x1 && cz > h.z0 && cz < h.z1);
      if (!hole) { if (run) run.x1 = xs[i + 1]; else run = { x0: xs[i], x1: xs[i + 1], z0: zs[j], z1: zs[j + 1] }; }
      else if (run) { out.push(run); run = null; }
    }
    if (run) out.push(run);
  }
  return out;
}

const overlap = (a: Box2, b: Box2) => a.x0 < b.x1 - 1e-6 && b.x0 < a.x1 - 1e-6 && a.z0 < b.z1 - 1e-6 && b.z0 < a.z1 - 1e-6;
function hash(s: string): number { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; }

// ---- the floor plan's side: room sizes that suit a kit's roofs ----

// A kit with whole roofs in fixed sizes (the Medieval MegaKit) prefers rooms those roofs fit: the inner size for
// each roof size (wall line to wall line), so the floor plan can snap a room to the nearest. Returns null for kits
// whose roofs fit any size.
export function roofFitSizes(kit: KitDef, pieces: Pieces): [number, number][] | null {
  if (!kit.roof.sizes || kit.roof.default !== 'kit') return null;
  const off = wallLineOffset(kit, pieces);
  return Object.values(kit.roof.sizes).map(([w, d]) => [r3(w - 2 * off), r3(d - 2 * off)]);
}
