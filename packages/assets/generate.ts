// Our own procedural models (docs/ARCHITECTURE.md, "Assets"): things that must fit exact sizes or that free packs
// don't cover well. Ours, CC0.
//
// Two kinds:
//  - PARAMETRIC: described as simple parts (boxes, cylinders, and free-form triangles for curves). The compiler resolves them with the scene's
//    parameters (a table's `seats`, a carpet's `size`) into scene.resolved.json, and runtime/props.js assembles
//    them in the browser. Nothing here is a file; that keeps @gltf-transform setup-only.
//  - GENERATORS: a few fixed models written to .glb once by assets:pull (fireplace, paper sheet, mantel clock).
//
// Every model's base centre is at the origin, its front faces +z, sizes are metres. Colours are sRGB hex; the
// runtime snaps them to the theme palette like any other model.

// ---------------- parts ----------------

export type V3 = [number, number, number];
export type PartFlag = 'glass' | 'glow' | 'screen';   // screen: a display that's on (a soft glow, never near-black)
export type Part =
  | { kind: 'box'; min: V3; max: V3; color: string; rotY?: number; flag?: PartFlag; tint?: true }        // rotY turns it about its own centre
  | { kind: 'cyl'; base: V3; radius: number; radiusTop?: number; height: number; color: string; segments?: number; flag?: PartFlag; tint?: true; axis?: 'y' | 'z' }   // axis z: lies along +z from base (a clock face)
  // free-form triangles (x, y, z per corner, three corners a triangle), drawn from both sides: curved roofs and
  // beams that boxes can't make
  | { kind: 'mesh'; tris: number[]; color: string; flag?: PartFlag; tint?: true };
// `tint: true` marks the parts a scene's `tint` recolours (a chair's upholstery, a curtain's fabric); a model
// with no marked parts gets the tint on its dominant material.

export interface Seat { x: number; z: number; rot: number }   // a place to sit: position and the way a chair faces
export interface Generated {
  parts: Part[];
  size: V3;                        // width (x), height (y), depth (z) of the footprint box
  seats?: Seat[];                  // where `around` puts chairs, in the model's frame
}

// Named settings a model takes in scene.json's `params` (a window's `open`, a curtain's `state`).
export type NamedParam =
  | { kind: 'number'; min: number; max: number; default: number; unit?: string; optional?: true }   // optional: no default filled in
  | { kind: 'enum'; values: string[]; default: string };
export type ParamValues = Record<string, number | string>;

export interface ParamSpec {
  seats?: { min: number; max: number; default: number };
  size?: { min: [number, number]; max: [number, number]; default: [number, number] };   // [width, depth] or [width, height] for panels
  named?: Record<string, NamedParam>;
}

export interface ParametricDef {
  category: 'seating' | 'table' | 'storage' | 'lighting' | 'decor' | 'rug' | 'fixture';
  themes: ('modern-office' | 'school' | 'japanese-traditional' | 'nature' | 'generic')[];
  aliases: string[];
  tags: string[];
  solid: boolean;
  surface: boolean;
  mount?: number;                  // wall-mounted: height of its bottom edge above the floor
  // 'window': hangs over a window of the wall it's against (curtains, blinds), one per window, sized to it.
  // 'opening': is a window itself; the compiler cuts its hole in the wall.
  wallPiece?: 'window' | 'opening';
  openingKind?: 'window' | 'door';  // a wall piece that is an opening: which kind of hole it cuts (default window)
  // what a visitor can do with it when the user asks for it to be interactive (scene `interact`); toggle and
  // slider drive the numeric `open` setting (0 shut / covered / off, 1 open / on)
  interactions?: ('toggle' | 'slider' | 'pickup')[];
  params: ParamSpec;
  build: (p: { seats?: number; size?: [number, number]; named: ParamValues }) => Generated;
}

export const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: string, extra: Partial<Extract<Part, { kind: 'box' }>> = {}): Part =>
  ({ kind: 'box', min: [x0, y0, z0], max: [x1, y1, z1], color, ...extra });
// A box centred at (cx, cy, cz) with the given dimensions, turned by rotY about its centre.
export const cbox = (cx: number, cy: number, cz: number, w: number, h: number, d: number, rotY: number, color: string, extra: Partial<Extract<Part, { kind: 'box' }>> = {}): Part =>
  ({ kind: 'box', min: [cx - w / 2, cy - h / 2, cz - d / 2], max: [cx + w / 2, cy + h / 2, cz + d / 2], color, ...(rotY ? { rotY } : {}), ...extra });
export const cyl = (x: number, y: number, z: number, radius: number, height: number, color: string, extra: Partial<Extract<Part, { kind: 'cyl' }>> = {}): Part =>
  ({ kind: 'cyl', base: [x, y, z], radius, height, color, ...extra });
const r3 = (n: number) => Math.round(n * 1000) / 1000;

const OAK = '#ddc9a8',   // pale oak: light wood tops, as offices have them
 WHITE = '#efeeea', STEEL = '#aab0b5', CHARCOAL = '#45484c', BLACK = '#2b2c2e', GLASS = '#cfe0e6', PANEL = '#f7f6f1';

// Conference table sized by seats: 0.75 m per seat along each long side, one seat at each end from 8 seats up.
// Light oak top on two slim steel pedestals (a white top with `tint`).
function conferenceTable({ seats = 8 }: { seats?: number }): Generated {
  const ends = seats >= 8 ? 2 : 0;
  const perSide = Math.ceil((seats - ends) / 2);
  const L = r3(Math.max(1.6, perSide * 0.75 + 0.5));
  const W = seats >= 8 ? 1.3 : seats >= 6 ? 1.15 : 1.0;
  const H = 0.74, top = 0.04;
  const parts: Part[] = [
    box(-L / 2, H - top, -W / 2, L / 2, H, W / 2, OAK, { tint: true }),
    // pedestals: a slab foot, a column and a top rail, a quarter in from each end
    ...[-1, 1].flatMap(s => {
      const x = s * (L / 2 - Math.min(0.5, L / 4));
      return [
        box(x - 0.04, 0, -W / 2 + 0.15, x + 0.04, 0.03, W / 2 - 0.15, STEEL),
        box(x - 0.03, 0.03, -0.12, x + 0.03, H - top, 0.12, STEEL),
        box(x - 0.04, H - top - 0.03, -W / 2 + 0.12, x + 0.04, H - top, W / 2 - 0.12, STEEL),
      ];
    }),
  ];
  // seats: chairs face the table (rot points a chair's front, +z, at the table)
  const seatsOut: Seat[] = [];
  const along = (i: number) => -L / 2 + 0.25 + 0.375 + i * 0.75 + ((L - 0.5) - perSide * 0.75) / 2;
  let left = seats - ends;
  for (let i = 0; i < perSide && left > 0; i++, left--) seatsOut.push({ x: r3(along(i)), z: r3(-W / 2), rot: 0 });          // north side faces +z
  for (let i = 0; i < perSide && left > 0; i++, left--) seatsOut.push({ x: r3(along(i)), z: r3(W / 2), rot: Math.PI });      // south side faces -z
  if (ends) { seatsOut.push({ x: r3(-L / 2), z: 0, rot: Math.PI / 2 }, { x: r3(L / 2), z: 0, rot: -Math.PI / 2 }); }
  return { parts, size: [L, H, W], seats: seatsOut };
}

// Office chair: five-star base on castors, gas column, seat, slim back and arms. About 0.62 × 0.95 × 0.62 m.
function officeChair(): Generated {
  const parts: Part[] = [];
  for (let k = 0; k < 5; k++) {
    const a = (k / 5) * Math.PI * 2;
    const cx = Math.sin(a) * 0.15, cz = Math.cos(a) * 0.15;
    parts.push(box(cx - 0.15, 0.05, cz - 0.02, cx + 0.15, 0.08, cz + 0.02, BLACK, { rotY: a - Math.PI / 2 }));   // long axis pointing out along the spoke
    parts.push(cyl(Math.sin(a) * 0.29, 0, Math.cos(a) * 0.29, 0.025, 0.05, BLACK, { segments: 8 }));
  }
  parts.push(cyl(0, 0.08, 0, 0.03, 0.35, BLACK, { segments: 12 }));     // two materials only: frame and upholstery
  parts.push(box(-0.25, 0.43, -0.23, 0.25, 0.5, 0.25, CHARCOAL, { tint: true }));        // seat
  parts.push(box(-0.22, 0.56, -0.27, 0.22, 0.95, -0.22, CHARCOAL, { tint: true }));       // back
  parts.push(box(-0.03, 0.5, -0.26, 0.03, 0.58, -0.22, BLACK));                          // back stem
  for (const s of [-1, 1]) {
    parts.push(box(s * 0.27 - 0.015, 0.5, -0.02, s * 0.27 + 0.015, 0.66, 0.02, BLACK));  // arm post
    parts.push(box(s * 0.27 - 0.03, 0.66, -0.12, s * 0.27 + 0.03, 0.685, 0.14, BLACK));  // arm pad
  }
  return { parts, size: [0.62, 0.95, 0.62] };
}

// Slim credenza: low sideboard on slim legs, four doors with shadow gaps.
function credenza({ size = [1.8, 0.45] }: { size?: [number, number] }): Generated {
  const [L, D] = size, H = 0.72, leg = 0.12;
  const parts: Part[] = [
    box(-L / 2, leg, -D / 2, L / 2, H, D / 2, WHITE, { tint: true }),
    ...[-1, 1].flatMap(sx => [-1, 1].map(sz => box(sx * (L / 2 - 0.06) - 0.015, 0, sz * (D / 2 - 0.06) - 0.015, sx * (L / 2 - 0.06) + 0.015, leg, sz * (D / 2 - 0.06) + 0.015, OAK))),
    box(-L / 2 + 0.02, H, -D / 2 + 0.02, L / 2 - 0.02, H + 0.02, D / 2 - 0.02, OAK),   // oak top
  ];
  for (let i = 1; i < 4; i++) parts.push(box(-L / 2 + (L * i) / 4 - 0.004, leg + 0.03, D / 2, -L / 2 + (L * i) / 4 + 0.004, H - 0.03, D / 2 + 0.002, CHARCOAL));
  return { parts, size: [L, H + 0.02, D] };
}

// Wall screen: a large flat display on the wall (bottom at 1.0 m). size = [width, height].
function wallScreen({ size = [1.9, 1.07] }: { size?: [number, number] }): Generated {
  const [W, H] = size, D = 0.05;
  return {
    parts: [box(-W / 2, 0, -D / 2, W / 2, H, D / 2 - 0.003, BLACK), box(-W / 2 + 0.02, 0.02, D / 2 - 0.003, W / 2 - 0.02, H - 0.02, D / 2, '#1e2a36', { flag: 'screen' })],
    size: [W, H, D],
  };
}

// Whiteboard: white panel in a thin aluminium frame with a marker tray (bottom at 0.9 m). size = [width, height].
function whiteboard({ size = [1.8, 1.2] }: { size?: [number, number] }): Generated {
  const [W, H] = size, D = 0.03, f = 0.025, tray = 0.06, z0 = -(D + tray) / 2;   // centred front to back, back at z0
  return {
    parts: [
      box(-W / 2, 0, z0, W / 2, H, z0 + D, STEEL),
      box(-W / 2 + f, f, z0 + D, W / 2 - f, H - f, z0 + D + 0.002, PANEL),
      box(-W / 2 + 0.2, 0, z0 + D, W / 2 - 0.2, 0.025, z0 + D + tray, STEEL),
    ],
    size: [W, H, D + tray],
  };
}

// Free-standing glass partition: clear panels in a slim black frame. size = [length, height].
function glassPartition({ size = [3, 2.4] }: { size?: [number, number] }): Generated {
  const [L, H] = size, D = 0.06, f = 0.03;
  const panels = Math.max(1, Math.round(L / 1.2));
  const parts: Part[] = [
    box(-L / 2, 0, -D / 2, L / 2, f, D / 2, BLACK),
    box(-L / 2, H - f, -D / 2, L / 2, H, D / 2, BLACK),
    box(-L / 2 + f, f, -0.006, L / 2 - f, H - f, 0.006, GLASS, { flag: 'glass' }),
  ];
  for (let i = 0; i <= panels; i++) { const x = -L / 2 + (L * i) / panels; parts.push(box(Math.max(-L / 2, x - f / 2), f, -D / 2, Math.min(L / 2, x + f / 2), H - f, D / 2, BLACK)); }
  return { parts, size: [L, H, D] };
}

// Carpet: a flat rectangle, 1 cm thick. size = [width, depth].
function carpet({ size = [3, 2] }: { size?: [number, number] }): Generated {
  const [W, D] = size;
  return { parts: [box(-W / 2, 0, -D / 2, W / 2, 0.01, D / 2, '#8b8e91')], size: [W, 0.01, D] };
}

// Ceiling light panel (also placed automatically by the `ceiling-panels` light source): 1.2 × 0.3 m, glowing face.
function ceilingPanel(): Generated {
  return { parts: [box(-0.6, 0, -0.15, 0.6, 0.04, 0.15, STEEL), box(-0.58, -0.002, -0.13, 0.58, 0.0, 0.13, '#ffffff', { flag: 'glow' })], size: [1.2, 0.04, 0.3] };
}

// ---- school (phase 2) ----
const BEECH = '#d3ad7c', BOARD = '#3f5f4c', LOCKER = '#4f73a0', CUBBY = '#d9c4a3';

// Student desk set: a single desk with a chair tucked behind it, as one piece for `grid`. Front (+z) is where
// the pupil looks. 0.7 m wide, 1.05 m deep.
function studentDesk(): Generated {
  const parts: Part[] = [];
  const W = 0.7, deskD = 0.5, H = 0.72;
  // desk at the front (z from 0.0 to 0.5 of the 1.05 depth, centred: -0.525 … +0.525)
  const z0 = 0.025, z1 = z0 + deskD;
  parts.push(box(-W / 2, H - 0.03, z0, W / 2, H, z1, BEECH));
  for (const sx of [-1, 1]) {
    parts.push(box(sx * (W / 2 - 0.03) - 0.015, 0, z0 + 0.03, sx * (W / 2 - 0.03) + 0.015, H - 0.03, z0 + 0.06, STEEL));
    parts.push(box(sx * (W / 2 - 0.03) - 0.015, 0, z1 - 0.06, sx * (W / 2 - 0.03) + 0.015, H - 0.03, z1 - 0.03, STEEL));
  }
  parts.push(box(-W / 2 + 0.04, H - 0.18, z0 + 0.05, W / 2 - 0.04, H - 0.17, z1 - 0.05, STEEL));    // book shelf under the top
  // chair behind it, facing the desk
  const cz = -0.3, seat = 0.42;
  parts.push(box(-0.2, seat - 0.03, cz - 0.2, 0.2, seat, cz + 0.18, BEECH));
  parts.push(box(-0.2, seat + 0.18, cz - 0.24, 0.2, seat + 0.42, cz - 0.21, BEECH));
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) parts.push(box(sx * 0.18 - 0.012, 0, cz + sz * 0.17 - 0.012, sx * 0.18 + 0.012, seat - 0.03, cz + sz * 0.17 + 0.012, STEEL));
  for (const sx of [-1, 1]) parts.push(box(sx * 0.18 - 0.012, seat, cz - 0.235, sx * 0.18 + 0.012, seat + 0.42, cz - 0.215, STEEL));
  return { parts, size: [W, H, 1.05] };
}

// Blackboard (a green chalkboard) in a wooden frame with a chalk ledge; wall-mounted at 0.85 m. size = [width, height].
function blackboard({ size = [3.6, 1.2] }: { size?: [number, number] }): Generated {
  const [W, H] = size, D = 0.03, f = 0.04, ledge = 0.07, z0 = -(D + ledge) / 2;
  return {
    parts: [
      box(-W / 2, 0, z0, W / 2, H, z0 + D, BEECH),
      box(-W / 2 + f, f, z0 + D, W / 2 - f, H - f, z0 + D + 0.002, BOARD),
      box(-W / 2 + 0.1, 0, z0 + D, W / 2 - 0.1, 0.03, z0 + D + ledge, BEECH),
    ],
    size: [W, H, D + ledge],
  };
}

// A bank of lockers: tall steel doors 0.3 m wide with vents and handles, on a plinth. size = [width, depth];
// the number of doors follows from the width.
function lockers({ size = [1.8, 0.45] }: { size?: [number, number] }): Generated {
  const [W, D] = size, H = 1.8, n = Math.max(1, Math.round(W / 0.3)), dw = W / n;
  const parts: Part[] = [box(-W / 2, 0, -D / 2, W / 2, 0.08, D / 2 - 0.02, CHARCOAL), box(-W / 2, 0.08, -D / 2, W / 2, H, D / 2 - 0.01, LOCKER)];
  for (let i = 0; i < n; i++) {
    const x0 = -W / 2 + i * dw;
    if (i > 0) parts.push(box(x0 - 0.004, 0.1, D / 2 - 0.01, x0 + 0.004, H - 0.02, D / 2, CHARCOAL));      // door gap
    for (let k = 0; k < 3; k++) parts.push(box(x0 + dw * 0.25, H - 0.18 - k * 0.04, D / 2 - 0.01, x0 + dw * 0.75, H - 0.165 - k * 0.04, D / 2, CHARCOAL));   // vents
    parts.push(box(x0 + dw - 0.06, 1.0, D / 2 - 0.01, x0 + dw - 0.04, 1.12, D / 2 + 0.015, STEEL));       // handle
  }
  return { parts, size: [W, H, D] };
}

// Cubbies: a low open shelf unit of square pigeonholes for bags and books. size = [width, depth].
function cubbies({ size = [1.6, 0.4] }: { size?: [number, number] }): Generated {
  const [W, D] = size, H = 0.9, t = 0.02, cols = Math.max(2, Math.round(W / 0.4)), rows = 2;
  const parts: Part[] = [box(-W / 2, 0, -D / 2, W / 2, 0.06, D / 2, CUBBY), box(-W / 2, H - t, -D / 2, W / 2, H, D / 2, CUBBY), box(-W / 2, 0.06, -D / 2, W / 2, H - t, -D / 2 + t, CUBBY)];
  for (let i = 0; i <= cols; i++) { const x = -W / 2 + (W * i) / cols; parts.push(box(Math.max(-W / 2, x - t / 2), 0.06, -D / 2, Math.min(W / 2, x + t / 2), H - t, D / 2, CUBBY)); }
  for (let k = 1; k < rows; k++) { const y = 0.06 + ((H - 0.06) * k) / rows; parts.push(box(-W / 2, y - t / 2, -D / 2, W / 2, y + t / 2, D / 2, CUBBY)); }
  return { parts, size: [W, H, D] };
}

// Staircase: a straight flight up to a landing at the far end, with a handrail on each side, rising to `rise`
// (the next floor, which isn't built). It's solid: visitors can't climb it. size = [width, length].
function staircase({ size = [1.4, 4.2] }: { size?: [number, number] }): Generated {
  const [W, L] = size, rise = 2.9, landing = 1.0, steps = Math.round(rise / 0.17);
  const run = (L - landing) / steps, h = rise / steps;
  const parts: Part[] = [];
  // the flight climbs away from the front (+z), so you walk up it from the front edge towards -z
  for (let i = 0; i < steps; i++) {
    const zf = L / 2 - i * run;
    parts.push(box(-W / 2, 0, zf - run, W / 2, (i + 1) * h, zf, i % 2 ? '#c9c4b8' : '#bdb8ac'));
  }
  parts.push(box(-W / 2, 0, -L / 2, W / 2, rise, -L / 2 + landing, '#bdb8ac'));
  for (const sx of [-1, 1]) {
    // a solid stringer wall on each side and a handrail along it
    for (let i = 0; i < steps; i++) { const zf = L / 2 - i * run; parts.push(box(sx * W / 2 - (sx > 0 ? 0 : 0.05), 0, zf - run, sx * W / 2 + (sx > 0 ? 0.05 : 0), (i + 1) * h + 0.05, zf, '#a9a59b')); }
    for (let i = 0; i <= steps; i += 3) { const zf = L / 2 - i * run - run / 2; parts.push(box(sx * (W / 2 - 0.04) - 0.012, (i + 1) * h, zf - 0.012, sx * (W / 2 - 0.04) + 0.012, (i + 1) * h + 0.9, zf + 0.012, STEEL)); }
  }
  return { parts, size: [W + 0.1, rise, L] };
}

// Wall clock: a round white face in a dark rim, facing out from the wall; wall-mounted at 2.1 m.
function wallClock(): Generated {
  const c = 0.17, z0 = -0.029;
  return {
    parts: [
      cyl(0, c, z0, 0.17, 0.05, BLACK, { segments: 24, axis: 'z' }),
      cyl(0, c, z0 + 0.05, 0.15, 0.004, '#f7f6f1', { segments: 24, axis: 'z' }),
      box(-0.006, c - 0.005, z0 + 0.054, 0.006, c + 0.11, z0 + 0.058, BLACK),
      box(-0.005, c - 0.005, z0 + 0.054, 0.08, c + 0.005, z0 + 0.058, BLACK),
    ],
    size: [0.34, 0.34, 0.058],
  };
}

// ---- windows and window coverings ----
// These three are placed by the compiler at a window, not by the usual mounting search: their origin is on the
// wall's inner face (z = 0; the 12 cm wall runs back to z = -0.12) at the bottom edge, and the room is +z.
const FABRIC = '#d8d0c2', RAIL = '#5c5f63';
const num = (v: number | string | undefined, d: number) => (typeof v === 'number' ? v : d);
const str = (v: number | string | undefined, d: string) => (typeof v === 'string' ? v : d);

// One leaf of a casement (or the sash of a sash window): frame members and a pane, as boxes in leaf space (u
// from the hinge along the leaf, v up, t towards the room), turned about the hinge by `angle` into the room.
function leaf(parts: Part[], hingeX: number, hingeZ: number, y0: number, s: 1 | -1, angle: number, lw: number, lh: number, color: string) {
  const ux = s * Math.cos(angle), uz = Math.sin(angle);          // along the leaf
  const tx = -s * Math.sin(angle), tz = Math.cos(angle);         // its face normal (towards the room when shut)
  const rot = s === 1 ? -angle : angle;
  const put = (u0: number, u1: number, v0: number, v1: number, t0: number, t1: number, c: string, flag?: PartFlag) => {
    const uc = (u0 + u1) / 2, tc = (t0 + t1) / 2;
    parts.push(cbox(hingeX + ux * uc + tx * tc, y0 + (v0 + v1) / 2, hingeZ + uz * uc + tz * tc, u1 - u0, v1 - v0, t1 - t0, rot, c, flag ? { flag } : {}));
  };
  const m = 0.045, T = 0.05;
  put(0, m, 0, lh, -T, 0, color); put(lw - m, lw, 0, lh, -T, 0, color);
  put(m, lw - m, 0, m, -T, 0, color); put(m, lw - m, lh - m, lh, -T, 0, color);
  put(m, lw - m, m, lh - m, -T / 2 - 0.004, -T / 2 + 0.004, '#dfeaf0', 'glass');
}

// Window: a frame set into the wall, an inner sill board, and glazed leaves. `open` 0–1 swings casement leaves
// into the room (0 shut, 1 at 90°) or slides the lower sash of a sash window up. Two leaves from 0.9 m wide.
function windowPiece({ named: p }: { named: ParamValues }): Generated {
  const W = num(p.width, 1.2), H = num(p.height, 1.5), open = Math.min(1, Math.max(0, num(p.open, 0))), type = str(p.type, 'casement');
  const F = 0.05, zF0 = -0.09, zF1 = -0.03, frame = WHITE;
  const parts: Part[] = [
    box(-W / 2, 0, zF0, -W / 2 + F, H, zF1, frame), box(W / 2 - F, 0, zF0, W / 2, H, zF1, frame),
    box(-W / 2 + F, H - F, zF0, W / 2 - F, H, zF1, frame), box(-W / 2 + F, 0, zF0, W / 2 - F, F, zF1, frame),
    box(-W / 2 - 0.05, -0.03, -0.03, W / 2 + 0.05, 0, 0.14, frame),                // inner sill board
  ];
  const lh = H - 2 * F, inner = W - 2 * F;
  if (type === 'sash') {
    // upper sash fixed at the back, lower sash in front sliding up by `open`
    const sh = lh / 2 + 0.02;
    leaf(parts, -W / 2 + F, zF0 + 0.035, F + lh - sh, 1, 0, inner, sh, frame);
    leaf(parts, -W / 2 + F, zF1, F + open * (lh - sh), 1, 0, inner, sh, frame);
  } else {
    const n = W > 0.9 ? 2 : 1, lw = inner / n, angle = open * Math.PI * 0.475;
    leaf(parts, -W / 2 + F, zF1, F, 1, angle, lw, lh, frame);
    if (n === 2) leaf(parts, W / 2 - F, zF1, F, -1, angle, lw, lh, frame);
  }
  return { parts, size: [W + 0.1, H, 0.17] };
}

// Door: architrave and lining set in the wall, a leaf hinged on one jamb that swings into the room as `open`
// goes 0 → 1 (0 shut, 1 at 95°), and a lever handle. `swing` is the hinge side seen from inside the room.
// The origin is the bottom middle of the doorway on the wall's inner face, like a window's.
function doorPiece({ named: p }: { named: ParamValues }): Generated {
  const W = num(p.width, 0.9), H = num(p.height, 2.1), open = Math.min(1, Math.max(0, num(p.open, 0)));
  const s = str(p.swing, 'left') === 'left' ? -1 : 1, T = 0.04, F = 0.07;
  const parts: Part[] = [
    // architrave on the room face, lining through the 12 cm wall
    box(-W / 2 - F, 0, 0, -W / 2, H + F, 0.02, WHITE), box(W / 2, 0, 0, W / 2 + F, H + F, 0.02, WHITE), box(-W / 2 - F, H, 0, W / 2 + F, H + F, 0.02, WHITE),
    box(-W / 2 - 0.02, 0, -0.12, -W / 2, H, 0, WHITE), box(W / 2, 0, -0.12, W / 2 + 0.02, H, 0, WHITE), box(-W / 2, H, -0.12, W / 2, H + 0.02, 0, WHITE),
  ];
  // leaf in hinge space: u from the hinge across the doorway, turned about the hinge (at the jamb, on the room face)
  const angle = open * Math.PI * (95 / 180), hx = s * W / 2, hz = -0.005;
  const ux = -s * Math.cos(angle), uz = Math.sin(angle);          // across the leaf, from the hinge
  const tx = s * Math.sin(angle), tz = Math.cos(angle);           // its face normal (towards the room when shut)
  const rot = s === -1 ? -angle : angle;
  const at = (u0: number, u1: number, y0: number, y1: number, t0: number, t1: number, c: string, extra: Partial<Extract<Part, { kind: 'box' }>> = {}) => {
    const uc = (u0 + u1) / 2, tc = (t0 + t1) / 2;
    parts.push(cbox(hx + ux * uc + tx * tc, (y0 + y1) / 2, hz + uz * uc + tz * tc, u1 - u0, y1 - y0, t1 - t0, rot, c, extra));
  };
  // beyond the door, a short dead-end hallway (floor, walls, ceiling), so an open door shows a corridor, not the
  // sky; it's outside the room, so the visitor can't walk into it
  // (`hall: no` for a door between two rooms, which opens onto the next room instead)
  const hall = 1.4, hw = W / 2 + 0.6, hh = H + 0.45, z0 = -0.12, z1 = -0.12 - hall, HALL = '#dcd7cd';
  if (str(p.hall, 'yes') === 'yes') parts.push(
    box(-W / 2, -0.02, z1, W / 2, 0.001, 0, '#a39d93'), box(-hw, -0.02, z1, hw, 0, z0, '#a39d93'),   // floor, through the doorway too
    box(-hw, hh, z1, hw, hh + 0.04, z0, '#efece6'),
    box(-hw, 0, z1 - 0.04, hw, hh, z1, HALL),
    box(-hw - 0.04, 0, z1, -hw, hh, z0, HALL), box(hw, 0, z1, hw + 0.04, hh, z0, HALL),
  );
  const lw = W - 0.01;
  if (str(p.style, 'plain') === 'glass') {
    // a frame of rails and stiles round a tall glass panel
    const m = 0.11;
    at(0.005, 0.005 + m, 0.01, H - 0.005, -T, 0, '#e9e4da', { tint: true }); at(lw - m, lw, 0.01, H - 0.005, -T, 0, '#e9e4da', { tint: true });
    at(0.005 + m, lw - m, 0.01, 0.01 + 0.25, -T, 0, '#e9e4da', { tint: true }); at(0.005 + m, lw - m, H - 0.005 - m, H - 0.005, -T, 0, '#e9e4da', { tint: true });
    at(0.005 + m, lw - m, 0.26, H - 0.005 - m, -T / 2 - 0.004, -T / 2 + 0.004, '#dfeaf0', { flag: 'glass' });
  } else at(0.005, lw, 0.01, H - 0.005, -T, 0, '#e9e4da', { tint: true });               // the leaf
  at(lw - 0.12, lw - 0.1, 0.98, 1.02, 0, 0.05, STEEL);                              // lever, room side
  at(lw - 0.2, lw - 0.1, 0.98, 1.02, 0.05, 0.065, STEEL);
  return { parts, size: [W + 2 * F, H + F, 0.12] };
}

// Curtains: a rod on wall brackets and two pleated panels. state: closed (meeting in the middle), half, or open
// (gathered at the sides). `drop` is the fabric's length; the rod sits just above it. The fabric takes `tint`.
function curtains({ named: p }: { named: ParamValues }): Generated {
  const W = num(p.width, 2.2), drop = num(p.drop, 2.5), state = str(p.state, 'open');
  const rodY = drop + 0.05, zRod = 0.1;
  const parts: Part[] = [
    box(-W / 2 - 0.08, rodY - 0.013, zRod - 0.013, W / 2 + 0.08, rodY + 0.013, zRod + 0.013, RAIL),
    ...[-1, 1].flatMap(s => [
      box(s * (W / 2) - 0.015, rodY - 0.03, 0, s * (W / 2) + 0.015, rodY + 0.03, 0.02, RAIL),     // wall plate
      box(s * (W / 2) - 0.008, rodY - 0.008, 0.02, s * (W / 2) + 0.008, rodY + 0.008, zRod, RAIL),   // bracket arm
      cbox(s * (W / 2 + 0.07), rodY, zRod, 0.03, 0.04, 0.04, 0, RAIL),                               // finial
    ]),
  ];
  // each panel covers `cover` metres from its side; the fabric is 1.4× fuller than it is wide when closed
  // `open` (0–1, the interactive setting) wins over `state`: 0 drawn shut, 1 gathered at the sides
  const half = W / 2, gathered = Math.max(0.16, Math.min(0.32, W * 0.11));
  const openness = typeof p.open === 'number' ? p.open : state === 'closed' ? 0 : state === 'half' ? 0.5 : 1;
  const cover = half + (gathered - half) * openness;
  const fabric = half * 1.4, L = 0.08, n = Math.max(3, Math.round(fabric / L));
  const fw = cover / n, phi = Math.acos(Math.min(1, fw / L)), seg = Math.max(fw, L);
  for (const s of [-1, 1] as const) {
    const x0 = s * half;                                           // the panel's outer edge
    for (let k = 0; k < n; k++) {
      const cx = x0 - s * (k + 0.5) * fw;
      const up = k % 2 === 0;
      const rot = (up ? -phi : phi) * s;
      parts.push(cbox(cx, drop / 2, zRod, seg, drop, 0.012, rot, FABRIC, { tint: true }));
    }
  }
  return { parts, size: [W + 0.2, rodY + 0.03, 0.14] };
}

// Blinds: a headrail and either venetian slats or a roller fabric, lowered fully (closed), halfway (half) or
// raised (open: the slats stack under the headrail). Hung on the wall face over the window. Slats take `tint`.
function blinds({ named: p }: { named: ParamValues }): Generated {
  const W = num(p.width, 1.3), drop = num(p.drop, 1.6), state = str(p.state, 'closed'), type = str(p.type, 'venetian');
  const z0 = 0.005, z1 = 0.045, head = 0.05, SLAT = '#e9e4da';
  const top = drop - head;                                         // underside of the headrail
  const parts: Part[] = [box(-W / 2, top, z0, W / 2, drop, z1, WHITE)];
  const full = top - 0.02;
  // `open` (0–1) wins over `state`: 0 lowered all the way, 1 raised
  const shown = full * (1 - (typeof p.open === 'number' ? p.open : state === 'closed' ? 0 : state === 'half' ? 0.5 : 1));
  let bottom: number;                                              // top of the bottom bar
  if (type === 'roller') {
    bottom = top - shown;
    if (shown > 0.01) parts.push(box(-W / 2 + 0.01, bottom, (z0 + z1) / 2 - 0.002, W / 2 - 0.01, top, (z0 + z1) / 2 + 0.002, SLAT, { tint: true }));
  } else {
    const pitch = 0.035, total = Math.max(1, Math.round(full / pitch));
    const lowered = Math.min(total, Math.floor(shown / pitch));
    const stack = (total - lowered) * 0.0045;                      // raised slats bunch up under the headrail
    if (stack > 0.002) parts.push(box(-W / 2 + 0.01, top - stack, z0 + 0.004, W / 2 - 0.01, top, z1 - 0.004, SLAT, { tint: true }));
    for (let k = 0; k < lowered; k++) {
      const y = top - stack - (k + 1) * pitch;
      parts.push(box(-W / 2 + 0.01, y, z0 + 0.004, W / 2 - 0.01, y + 0.004, z1 - 0.004, SLAT, { tint: true }));
    }
    bottom = top - stack - lowered * pitch;
  }
  parts.push(box(-W / 2 + 0.005, bottom - 0.02, z0 + 0.002, W / 2 - 0.005, bottom, z1 - 0.002, WHITE));   // bottom bar
  return { parts, size: [W, drop, z1] };
}

// ---- small props: desk and coffee-point things, real sizes, lying or standing as they would ----
const CERAMIC = '#f1eee8', COFFEE = '#3b2416', INK = '#2c3e66', KRAFT = '#b48a5a', PAPER = '#f6f3ea';

// Pen: a slim barrel lying along z, with a darker cap and a clip. 14 cm.
function pen(): Generated {
  return { parts: [
    cyl(0, 0.006, -0.07, 0.0045, 0.105, INK, { axis: 'z', segments: 10, tint: true }),
    cyl(0, 0.006, 0.035, 0.005, 0.035, '#1f2430', { axis: 'z', segments: 10 }),
    box(-0.0015, 0.0105, 0.04, 0.0015, 0.0125, 0.068, STEEL),
  ], size: [0.012, 0.013, 0.14] };
}
// Pencil: hexagonal yellow body, sharpened wooden tip, pink eraser. 17.5 cm.
function pencil(): Generated {
  return { parts: [
    cyl(0, 0.0045, -0.0875, 0.0042, 0.012, '#d98f9a', { axis: 'z', segments: 8 }),
    cyl(0, 0.0045, -0.0755, 0.0045, 0.14, '#e3b23c', { axis: 'z', segments: 6, tint: true }),
    cyl(0, 0.0045, 0.0645, 0.0045, 0.023, '#d8b88a', { axis: 'z', segments: 6, radiusTop: 0.0007 }),
  ], size: [0.009, 0.009, 0.175] };
}
// Teaspoon: a flat handle and a shallow bowl. 14 cm.
function spoon(): Generated {
  return { parts: [
    box(-0.004, 0, -0.07, 0.004, 0.003, 0.03, STEEL),
    cyl(0, 0, 0.045, 0.016, 0.005, STEEL, { segments: 14 }),
  ], size: [0.032, 0.005, 0.14] };
}
// Sugar packet: a small paper sachet with a coloured band. 7 × 4 cm.
function sugarPacket(): Generated {
  return { parts: [box(-0.035, 0, -0.02, 0.035, 0.005, 0.02, PAPER), box(-0.035, 0.005, -0.006, 0.035, 0.0055, 0.006, KRAFT, { tint: true })], size: [0.07, 0.0055, 0.04] };
}
// Sugar caddy: a small open box of sugar packets standing on end, with a cup of teaspoons beside them.
function sugarCaddy(): Generated {
  const parts: Part[] = [
    box(-0.08, 0, -0.045, 0.08, 0.004, 0.045, KRAFT, { tint: true }),                         // floor
    box(-0.08, 0, -0.045, 0.08, 0.06, -0.041, KRAFT, { tint: true }), box(-0.08, 0, 0.041, 0.08, 0.06, 0.045, KRAFT, { tint: true }),
    box(-0.08, 0, -0.045, -0.076, 0.06, 0.045, KRAFT, { tint: true }), box(0.076, 0, -0.045, 0.08, 0.06, 0.045, KRAFT, { tint: true }),
    box(-0.003, 0, -0.045, 0.003, 0.06, 0.045, KRAFT, { tint: true }),                        // divider
  ];
  for (let i = 0; i < 9; i++) { const x = -0.072 + i * 0.008; parts.push(box(x, 0.004, -0.035, x + 0.005, 0.072, 0.035, i % 3 ? PAPER : '#e8d7b8')); }   // packets on end
  parts.push(cyl(0.04, 0.004, 0, 0.026, 0.07, CERAMIC, { segments: 14 }));                     // cup for spoons
  for (const [dx, dz] of [[-0.008, -0.006], [0.007, 0.004], [0, 0.009]]) parts.push(box(0.04 + dx - 0.003, 0.05, dz - 0.0015, 0.04 + dx + 0.003, 0.125, dz + 0.0015, STEEL));
  return { parts, size: [0.16, 0.125, 0.09] };
}
// A mug with coffee in it: white mug, handle, dark coffee just below the rim.
function mugCoffee(): Generated {
  return { parts: [
    cyl(0, 0, 0, 0.041, 0.095, CERAMIC, { segments: 18, tint: true }),
    cyl(0, 0.0952, 0, 0.035, 0.0015, COFFEE, { segments: 18 }),
    box(0.041, 0.022, -0.005, 0.05, 0.03, 0.005, CERAMIC), box(0.041, 0.068, -0.005, 0.05, 0.076, 0.005, CERAMIC), box(0.05, 0.022, -0.005, 0.058, 0.076, 0.005, CERAMIC),
  ], size: [0.116, 0.097, 0.082] };
}
// Coffee cup on a saucer, with coffee in it.
function cupSaucer(): Generated {
  return { parts: [
    cyl(0, 0, 0, 0.072, 0.008, CERAMIC, { segments: 22 }),
    cyl(0, 0.008, 0, 0.034, 0.058, CERAMIC, { segments: 18, radiusTop: 0.042, tint: true }),
    cyl(0, 0.0662, 0, 0.038, 0.0015, COFFEE, { segments: 18 }),
    box(0.04, 0.025, -0.004, 0.056, 0.031, 0.004, CERAMIC), box(0.05, 0.031, -0.004, 0.056, 0.052, 0.004, CERAMIC),
  ], size: [0.144, 0.068, 0.144] };
}
// Mug tree: a wooden base and post with 6 pegs in three tiers, each with a mug hanging on it (`mugs` 0–6).
function mugRack({ named: p }: { named: ParamValues }): Generated {
  const mugs = Math.round(num(p.mugs, 6));
  const parts: Part[] = [cyl(0, 0, 0, 0.08, 0.022, KRAFT, { segments: 18 }), cyl(0, 0.022, 0, 0.011, 0.34, KRAFT, { segments: 10 })];
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2 + (k % 2) * 0.5, y = 0.16 + Math.floor(k / 2) * 0.07;
    const ux = Math.sin(a), uz = Math.cos(a);
    parts.push(cbox(ux * 0.045, y, uz * 0.045, 0.07, 0.01, 0.01, a - Math.PI / 2, KRAFT));     // peg pointing out
    if (k < mugs) parts.push(cyl(ux * 0.11, y - 0.085, uz * 0.11, 0.038, 0.09, CERAMIC, { segments: 14, tint: true }));
  }
  return { parts, size: [0.3, 0.362, 0.3] };
}
// A stack of A4 papers, each sheet a little askew.
function paperStack(): Generated {
  const parts: Part[] = [];
  const rot = [0, 0.05, -0.03, 0.08, -0.06, 0.02, -0.04];
  rot.forEach((r, i) => parts.push(cbox(0, 0.0015 + i * 0.003, 0, 0.21, 0.003, 0.297, r, i === rot.length - 1 ? PAPER : '#ece7da')));
  return { parts, size: [0.24, 0.021, 0.32] };
}
// Notepad: a pad of lined paper with a dark binding strip along its top edge.
function notepad(): Generated {
  return { parts: [
    box(-0.075, 0, -0.105, 0.075, 0.01, 0.105, PAPER),
    box(-0.075, 0, -0.105, 0.075, 0.013, -0.088, '#33363d', { tint: true }),
    ...[0, 1, 2, 3, 4, 5].map(i => box(-0.06, 0.0101, -0.07 + i * 0.03, 0.06, 0.0103, -0.068 + i * 0.03, '#b9c3cf')),
  ], size: [0.15, 0.013, 0.21] };
}


// ---- Japanese temple (phase 3): torii, stone lanterns, water basin, incense burner, offering box, raked gravel;
// in the hall: altar, cushions, floor lanterns, posts, a singing bowl. (The hall itself is a building kit.) ----
const VERMILION = '#c4462f', SUMI = '#262422', STONE = '#a29d93', STONE_DARK = '#8f8a80', HINOKI = '#d8b98d', CEDAR = '#a5774f', DARK_WOOD = '#5b3f2c', BRONZE = '#7b6a4c', WASHI = '#f1ebdc', WATER = '#6f9bb0', BAMBOO = '#b9a868', ROOF_TILE = '#4a4a4c', SOFFIT = '#c9a77a';

// A quad (four corners in order round it) as two triangles.
export function quad(out: number[], a: V3, b: V3, c: V3, d: V3) { out.push(...a, ...b, ...c, ...a, ...c, ...d); }
export const meshPart = (tris: number[], color: string, extra: Partial<Extract<Part, { kind: 'mesh' }>> = {}): Part => ({ kind: 'mesh', tris: tris.map(r3), color, ...extra });

// A beam along x whose underside follows yb(x) (an upswept torii top beam), as a closed prism of `n` segments.
function sweptBeam(x0: number, x1: number, yb: (x: number) => number, h: number, d: number, n = 12): number[] {
  const t: number[] = [];
  for (let i = 0; i < n; i++) {
    const xa = x0 + ((x1 - x0) * i) / n, xb = x0 + ((x1 - x0) * (i + 1)) / n;
    const ya = yb(xa), yc = yb(xb);
    quad(t, [xa, ya + h, d / 2], [xb, yc + h, d / 2], [xb, yc + h, -d / 2], [xa, ya + h, -d / 2]);   // top
    quad(t, [xa, ya, -d / 2], [xb, yc, -d / 2], [xb, yc, d / 2], [xa, ya, d / 2]);                   // bottom
    quad(t, [xa, ya, d / 2], [xb, yc, d / 2], [xb, yc + h, d / 2], [xa, ya + h, d / 2]);             // front
    quad(t, [xb, yc, -d / 2], [xa, ya, -d / 2], [xa, ya + h, -d / 2], [xb, yc + h, -d / 2]);         // back
  }
  for (const x of [x0, x1]) quad(t, [x, yb(x), -d / 2], [x, yb(x), d / 2], [x, yb(x) + h, d / 2], [x, yb(x) + h, -d / 2]);
  return t;
}

// Myōjin torii: two slightly tapered vermilion posts on black footings, the nuki tie beam through them, and the
// upswept black kasagi on top. size: [width of the top beam, height].
function torii({ size = [3.6, 3.9] }: { size?: [number, number] }): Generated {
  const [W, H] = size;
  const half = (W * 0.72) / 2, r = Math.max(0.1, W * 0.042);
  const parts: Part[] = [];
  for (const s of [-1, 1]) {
    parts.push(cyl(s * half, 0, 0, r * 1.3, 0.35, SUMI, { segments: 16 }));
    parts.push(cyl(s * half, 0.35, 0, r, H - 0.35 - 0.42, VERMILION, { radiusTop: r * 0.88, segments: 16 }));
  }
  const nukiY = H - 1.05;
  parts.push(box(-half - r * 2.2, nukiY, -0.07, half + r * 2.2, nukiY + 0.2, 0.07, VERMILION));
  parts.push(cbox(0, (nukiY + 0.2 + H - 0.55) / 2, 0, 0.22, H - 0.55 - nukiY - 0.2, 0.12, 0, VERMILION));   // gakuzuka
  parts.push(box(-W * 0.47, H - 0.55, -0.15, W * 0.47, H - 0.38, 0.15, VERMILION));                            // shimaki
  const hw = W / 2;
  parts.push(meshPart(sweptBeam(-hw, hw, x => H - 0.38 + 0.2 * (x / hw) ** 2, 0.2, 0.36), SUMI));            // kasagi
  return { parts, size: [r3(W), r3(H + 0.22), 0.4] };
}

// Kasuga-style stone lantern (tōrō): hexagonal base, round post, platform, the light box with its paper screen,
// a flared hexagonal cap and the jewel finial. About 1.8 m.
function stoneLantern(): Generated {
  const parts: Part[] = [];
  parts.push(cyl(0, 0, 0, 0.34, 0.16, STONE_DARK, { segments: 6 }));
  parts.push(cyl(0, 0.16, 0, 0.24, 0.1, STONE, { radiusTop: 0.17, segments: 6 }));
  parts.push(cyl(0, 0.26, 0, 0.1, 0.62, STONE, { segments: 12 }));
  parts.push(cyl(0, 0.88, 0, 0.17, 0.1, STONE, { radiusTop: 0.29, segments: 6 }));
  parts.push(box(-0.2, 0.98, -0.2, 0.2, 1.02, 0.2, STONE));
  for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) parts.push(cbox(x * 0.16, 1.17, z * 0.16, 0.08, 0.3, 0.08, 0, STONE));
  parts.push(box(-0.13, 1.02, -0.13, 0.13, 1.3, 0.13, WASHI));
  parts.push(box(-0.2, 1.3, -0.2, 0.2, 1.34, 0.2, STONE));
  const t: number[] = [], R = 0.46, y0 = 1.38, y1 = 1.62;
  parts.push(cyl(0, 1.34, 0, R, 0.05, STONE_DARK, { segments: 6 }));
  const ring = (rad: number, y: number, ang: number): V3 => [Math.sin(ang) * rad, y, Math.cos(ang) * rad];
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2, b = ((k + 1) / 6) * Math.PI * 2;
    quad(t, ring(R, y0 + 0.01, a), ring(R, y0 + 0.01, b), ring(0.22, y0 + 0.16, b), ring(0.22, y0 + 0.16, a));
    quad(t, ring(0.22, y0 + 0.16, a), ring(0.22, y0 + 0.16, b), ring(0.06, y1, b), ring(0.06, y1, a));
    parts.push(cbox(Math.sin(a) * (R - 0.03), y0 + 0.05, Math.cos(a) * (R - 0.03), 0.07, 0.07, 0.07, a, STONE_DARK));   // upturned tips
  }
  parts.push(meshPart(t, STONE_DARK));
  parts.push(cyl(0, y1, 0, 0.07, 0.08, STONE, { segments: 10 }));
  parts.push(cyl(0, y1 + 0.08, 0, 0.08, 0.12, STONE, { radiusTop: 0.02, segments: 10 }));
  return { parts, size: [0.92, 1.82, 0.92] };
}

// Tsukubai: a low rough stone basin with water, a bamboo spout on a post behind it and a ladle across the top.
function waterBasin(): Generated {
  const parts: Part[] = [
    cyl(0, 0, 0.1, 0.4, 0.42, STONE_DARK, { radiusTop: 0.36, segments: 7 }),
    cyl(0, 0.418, 0.1, 0.26, 0.004, WATER, { segments: 16 }),
    cyl(0, 0, -0.42, 0.045, 0.85, BAMBOO, { segments: 8 }),
    cyl(0, 0.78, -0.42, 0.028, 0.42, BAMBOO, { segments: 8, axis: 'z' }),
    box(-0.012, 0.42, -0.2, 0.012, 0.44, 0.38, BAMBOO),
    cyl(0, 0.42, 0.33, 0.04, 0.05, BAMBOO, { segments: 10 }),
  ];
  for (const [x, z, rr] of [[-0.42, 0.38, 0.12], [0.4, 0.42, 0.1], [0.05, 0.6, 0.14]]) parts.push(cyl(x, 0, z, rr, 0.07, STONE, { radiusTop: rr * 0.7, segments: 7 }));
  return { parts, size: [1.0, 0.87, 1.24] };
}

// Jōkōro incense burner: a stone plinth, a bronze bowl on three legs, and a little hipped bronze roof over it.
function incenseBurner(): Generated {
  const parts: Part[] = [box(-0.38, 0, -0.38, 0.38, 0.3, 0.38, STONE), box(-0.32, 0.3, -0.32, 0.32, 0.36, 0.32, STONE_DARK)];
  for (let k = 0; k < 3; k++) { const a = (k / 3) * Math.PI * 2; parts.push(cyl(Math.sin(a) * 0.2, 0.36, Math.cos(a) * 0.2, 0.035, 0.16, BRONZE, { segments: 8 })); }
  parts.push(cyl(0, 0.5, 0, 0.24, 0.24, BRONZE, { radiusTop: 0.32, segments: 16 }));
  parts.push(cyl(0, 0.74, 0, 0.3, 0.02, '#cfc6b4', { segments: 16 }));   // ash
  for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) parts.push(cyl(x * 0.22, 0.74, z * 0.22, 0.025, 0.36, BRONZE, { segments: 6 }));
  const t: number[] = [], y0 = 1.1, R = 0.42, q = 0.06, yt = y0 + 0.3;
  quad(t, [-R, y0, R], [R, y0, R], [q, yt, q], [-q, yt, q]);
  quad(t, [R, y0, -R], [-R, y0, -R], [-q, yt, -q], [q, yt, -q]);
  quad(t, [R, y0, R], [R, y0, -R], [q, yt, -q], [q, yt, q]);
  quad(t, [-R, y0, -R], [-R, y0, R], [-q, yt, q], [-q, yt, -q]);
  parts.push(meshPart(t, BRONZE), cyl(0, yt, 0, 0.05, 0.14, BRONZE, { radiusTop: 0.015, segments: 8 }));
  return { parts, size: [0.84, 1.54, 0.84] };
}

// Saisen-bako: the wooden offering box in front of a hall, with a slatted top.
function offeringBox(): Generated {
  const parts: Part[] = [box(-0.6, 0, -0.28, 0.6, 0.5, 0.28, CEDAR), box(-0.62, 0.5, -0.3, 0.62, 0.53, 0.3, DARK_WOOD)];
  for (let k = 0; k < 7; k++) parts.push(cbox(-0.48 + k * 0.16, 0.56, 0, 0.05, 0.06, 0.5, 0, DARK_WOOD));
  parts.push(box(-0.62, 0, -0.3, -0.56, 0.5, 0.3, DARK_WOOD), box(0.56, 0, -0.3, 0.62, 0.5, 0.3, DARK_WOOD));
  return { parts, size: [1.24, 0.59, 0.6] };
}

// Karesansui: a raked gravel bed edged with a low stone kerb. size: [width, depth].
function gravelBed({ size = [4, 3] }: { size?: [number, number] }): Generated {
  const [W, D] = size;
  const parts: Part[] = [box(-W / 2, 0, -D / 2, W / 2, 0.025, D / 2, '#d9d4c7')];
  for (let z = -D / 2 + 0.16; z < D / 2 - 0.14; z += 0.12) parts.push(box(-W / 2 + 0.12, 0.025, z, W / 2 - 0.12, 0.035, z + 0.03, '#e6e1d4'));
  parts.push(box(-W / 2, 0, -D / 2, W / 2, 0.06, -D / 2 + 0.1, STONE_DARK), box(-W / 2, 0, D / 2 - 0.1, W / 2, 0.06, D / 2, STONE_DARK));
  parts.push(box(-W / 2, 0, -D / 2, -W / 2 + 0.1, 0.06, D / 2, STONE_DARK), box(W / 2 - 0.1, 0, -D / 2, W / 2, 0.06, D / 2, STONE_DARK));
  return { parts, size: [r3(W), 0.06, r3(D)] };
}

// Shumidan altar: two dark-wood tiers with gold trim and a cloth hanging in front; its top takes candles and the
// rest. size: [width, depth].
function altar({ size = [2.4, 1.2] }: { size?: [number, number] }): Generated {
  const [W, D] = size;
  const parts: Part[] = [
    box(-W / 2, 0, -D / 2, W / 2, 0.42, D / 2, DARK_WOOD),
    box(-W / 2 - 0.04, 0.42, -D / 2 - 0.04, W / 2 + 0.04, 0.47, D / 2 + 0.04, '#b8923a'),
    box(-W / 2 + 0.12, 0.47, -D / 2 + 0.1, W / 2 - 0.12, 0.84, D / 2 - 0.1, DARK_WOOD),
    box(-W / 2 + 0.08, 0.84, -D / 2 + 0.06, W / 2 - 0.08, 0.9, D / 2 - 0.06, '#b8923a'),
    box(-W / 2 + 0.25, 0.08, D / 2, W / 2 - 0.25, 0.4, D / 2 + 0.012, VERMILION, { tint: true }),
  ];
  return { parts, size: [r3(W + 0.08), 0.9, r3(D + 0.08)] };
}

// Zabuton: a floor cushion.
function zabuton(): Generated {
  return { parts: [box(-0.27, 0, -0.29, 0.27, 0.07, 0.29, '#3d4f7a', { tint: true }), box(-0.03, 0.07, -0.03, 0.03, 0.08, 0.03, '#3d4f7a', { tint: true })], size: [0.54, 0.08, 0.58] };
}

// Andon: a floor lantern, a wooden frame round a glowing paper shade.
function andon(): Generated {
  const parts: Part[] = [box(-0.17, 0, -0.17, 0.17, 0.05, 0.17, DARK_WOOD), box(-0.14, 0.12, -0.14, 0.14, 0.7, 0.14, WASHI, { flag: 'glow' })];
  for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) parts.push(cbox(x * 0.155, 0.4, z * 0.155, 0.025, 0.8, 0.025, 0, DARK_WOOD));
  parts.push(box(-0.17, 0.78, -0.17, 0.17, 0.8, 0.17, DARK_WOOD));
  return { parts, size: [0.34, 0.8, 0.34] };
}

// A round wooden post on a stone footing, floor to ceiling (named height).
function templePost({ named: p }: { named: ParamValues }): Generated {
  const h = num(p.height, 3.2);
  return { parts: [cyl(0, 0, 0, 0.2, 0.12, STONE, { segments: 8 }), cyl(0, 0.12, 0, 0.13, h - 0.12, CEDAR, { segments: 16 })], size: [0.4, r3(h), 0.4] };
}

// Rin: a bronze singing bowl on its cushion, with the striker.
function singingBowl(): Generated {
  return {
    parts: [box(-0.16, 0, -0.16, 0.16, 0.05, 0.16, VERMILION, { tint: true }), cyl(0, 0.05, 0, 0.09, 0.12, BRONZE, { radiusTop: 0.14, segments: 20 }), cyl(0.14, 0.05, -0.12, 0.012, 0.25, DARK_WOOD, { axis: 'z', segments: 6 })],
    size: [0.36, 0.17, 0.32],
  };
}

// The curved roof over eaves of half-size ax × az at height y0 (centred on the origin), for buildings whose kit
// has curved roofs (packages/compiler/shell.ts): a concave (sori) lower slope on all four sides with upturned
// corners, then for hip-and-gable a steeper gable roof above with wooden gable ends; for gable, two slopes only;
// for hip, four slopes up to a short ridge. Tiles on top, boards underneath, a fascia round the edge, a ridge.
export interface RoofColours { tile: string; under: string; edge: string; gable: string; ridge?: string }
export function curvedRoofParts(ax: number, az: number, y0: number, kind: 'hip-and-gable' | 'gable' | 'hip', col: RoofColours): Part[] {
  const longX = ax >= az;
  // work in a frame where the long axis is a: half-sizes (A, B); P swaps back to x/z
  const A = longX ? ax : az, B = longX ? az : ax;
  const P = (a: number, y: number, b: number): V3 => (longX ? [a, y, b] : [b, y, a]);
  const tiles: number[] = [], under: number[] = [], wood: number[] = [];
  const lift = (a: number, b: number) => { const u = Math.min(1, Math.max(0, (Math.abs(a) / A + Math.abs(b) / B - 1.55) / 0.45)); return 0.32 * u * u; };
  const nu = 10, nv = 6;
  const slope = (e0: [number, number], e1: [number, number], t0: [number, number], t1: [number, number], yBot: number, yTop: number, curve: number, withLift: boolean, fascia = true) => {
    const pt = (u: number, v: number, dy = 0): V3 => {
      const ea = e0[0] + (e1[0] - e0[0]) * u, eb = e0[1] + (e1[1] - e0[1]) * u;
      const ta = t0[0] + (t1[0] - t0[0]) * u, tb = t0[1] + (t1[1] - t0[1]) * u;
      const y = yBot + (yTop - yBot) * v ** curve + (withLift ? lift(ea, eb) * (1 - v) ** 2 : 0) + dy;
      return P(ea + (ta - ea) * v, y, eb + (tb - eb) * v);
    };
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
      const u0 = i / nu, u1 = (i + 1) / nu, v0 = j / nv, v1 = (j + 1) / nv;
      quad(tiles, pt(u0, v0), pt(u1, v0), pt(u1, v1), pt(u0, v1));
      quad(under, pt(u0, v0, -0.1), pt(u0, v1, -0.1), pt(u1, v1, -0.1), pt(u1, v0, -0.1));
    }
    if (fascia) for (let i = 0; i < nu; i++) quad(wood, pt(i / nu, 0, -0.1), pt((i + 1) / nu, 0, -0.1), pt((i + 1) / nu, 0), pt(i / nu, 0));
  };
  // a vertical gable end at a = x from b = -half to half, between y = yLow and the roof line rising to yTop
  const gable = (x: number, half: number, yLow: number, yBase: number, yTop: number, curve: number) => {
    const k = 8;
    for (let i = 0; i < k; i++) {
      const ba = -half + (2 * half * i) / k, bb = -half + (2 * half * (i + 1)) / k;
      const ya = yBase + (yTop - yBase) * (1 - Math.abs(ba) / half) ** curve - 0.12, yb = yBase + (yTop - yBase) * (1 - Math.abs(bb) / half) ** curve - 0.12;
      quad(wood, P(x, yLow, ba), P(x, yLow, bb), P(x, Math.max(yLow, yb), bb), P(x, Math.max(yLow, ya), ba));
    }
  };
  const parts: Part[] = [];
  const cb = (c: V3, w: number, h: number, d: number) => cbox(c[0], c[1], c[2], w, h, d, 0, col.ridge ?? col.edge);
  if (kind === 'hip') {
    const a1 = Math.max(0, A - B), yr = y0 + B * 0.75;
    slope([-A, B], [A, B], [-a1, 0], [a1, 0], y0, yr, 1.5, true);
    slope([A, -B], [-A, -B], [a1, 0], [-a1, 0], y0, yr, 1.5, true);
    slope([A, B], [A, -B], [a1, 0], [a1, 0], y0, yr, 1.5, true);
    slope([-A, -B], [-A, B], [-a1, 0], [-a1, 0], y0, yr, 1.5, true);
    if (a1 > 0.2) parts.push(cb(P(0, yr + 0.08, 0), longX ? 2 * a1 + 0.3 : 0.32, 0.26, longX ? 0.32 : 2 * a1 + 0.3));
  } else if (kind === 'hip-and-gable') {
    const r1 = B * 0.55, a1 = A - r1, b1 = B - r1, y1 = y0 + r1 * 0.5, yr = y1 + b1 * 0.95;
    slope([-A, B], [A, B], [-a1, b1], [a1, b1], y0, y1, 1.6, true);
    slope([A, -B], [-A, -B], [a1, -b1], [-a1, -b1], y0, y1, 1.6, true);
    slope([A, B], [A, -B], [a1, b1], [a1, -b1], y0, y1, 1.6, true);
    slope([-A, -B], [-A, B], [-a1, -b1], [-a1, b1], y0, y1, 1.6, true);
    const g = a1 + 0.25, hb = b1 + 0.15;           // the upper roof overhangs its gables a little
    slope([-g, hb], [g, hb], [-g, 0], [g, 0], y1 - 0.08, yr, 1.25, false);
    slope([g, -hb], [-g, -hb], [g, 0], [-g, 0], y1 - 0.08, yr, 1.25, false);
    for (const sgn of [-1, 1]) gable(sgn * a1, hb, y1 - 0.06, y1 - 0.08, yr, 1.25);
    parts.push(cb(P(0, yr + 0.08, 0), longX ? 2 * g + 0.2 : 0.32, 0.26, longX ? 0.32 : 2 * g + 0.2));
    for (const sgn of [-1, 1]) parts.push(cb(P(sgn * (g + 0.12), yr + 0.18, 0), longX ? 0.22 : 0.4, 0.5, longX ? 0.4 : 0.22));
  } else {
    const yr = y0 + B * 0.7;
    slope([-A, B], [A, B], [-A, 0], [A, 0], y0, yr, 1.5, true);
    slope([A, -B], [-A, -B], [A, 0], [-A, 0], y0, yr, 1.5, true);
    for (const sgn of [-1, 1]) gable(sgn * (A - 0.6), B - 0.6, y0 - 0.3, y0, yr - (yr - y0) * 0.08, 1.5);
    parts.push(cb(P(0, yr + 0.08, 0), longX ? 2 * A : 0.32, 0.26, longX ? 0.32 : 2 * A));
  }
  parts.push(meshPart(tiles, col.tile), meshPart(under, col.under), meshPart(wood, col.gable));
  return parts;
}

// A church spire to stand on a tower's flat roof (scene.json: `on: "<tower room id>"`): a belfry with an
// opening on each side, a cornice, then a steep pyramid with a ball finial. size: [width, total height].
const SPIRE_STONE = '#a39d93', SPIRE_DARK = '#3d3a36', SPIRE_ROOF = '#5f6a70';
function churchSpire({ size = [3, 8] }: { size?: [number, number] }): Generated {
  const [w, H] = size, h = w / 2, bel = Math.min(H * 0.38, w * 1.1), parts: Part[] = [];
  parts.push(box(-h, 0, -h, h, bel, h, SPIRE_STONE));
  // the openings: dark arches set into each face
  const ow = w * 0.36, oy0 = bel * 0.3, oy1 = bel * 0.82;
  for (const [nx, nz] of [[0, 1], [0, -1], [1, 0], [-1, 0]]) {
    const cx = nx * (h + 0.005), cz = nz * (h + 0.005);
    parts.push(cbox(cx, (oy0 + oy1) / 2, cz, nx ? 0.02 : ow, oy1 - oy0, nx ? ow : 0.02, 0, SPIRE_DARK));
    parts.push(cbox(cx, oy1 + ow * 0.12, cz, nx ? 0.02 : ow * 0.7, ow * 0.24, nx ? ow * 0.7 : 0.02, 0, SPIRE_DARK));   // a stepped head, read as an arch
  }
  parts.push(box(-h - 0.12, bel, -h - 0.12, h + 0.12, bel + 0.18, h + 0.12, SPIRE_STONE));
  const y0 = bel + 0.18, apex = H - 0.25, t: number[] = [], e = h + 0.05;
  const c: V3[] = [[-e, y0, -e], [e, y0, -e], [e, y0, e], [-e, y0, e]];
  for (let i = 0; i < 4; i++) t.push(...c[i], ...c[(i + 1) % 4], 0, apex, 0);
  parts.push(meshPart(t, SPIRE_ROOF));
  parts.push(cyl(0, apex - 0.05, 0, 0.04, 0.12, SPIRE_DARK, { segments: 6 }), cyl(0, apex + 0.05, 0, 0.11, 0.2, SPIRE_DARK, { segments: 8 }));
  return { parts, size: [r3(w + 0.24), r3(H), r3(w + 0.24)] };
}

const smallProp = (aliases: string[], tags: string[], build: ParametricDef['build'], themes: ParametricDef['themes'] = ['generic']): ParametricDef =>
  ({ category: 'decor', themes, aliases, tags: ['clutter', 'small', ...tags], solid: false, surface: false, params: {}, build });

export const PARAMETRIC: Record<string, ParametricDef> = {
  'church-spire': {
    category: 'fixture', themes: ['generic'], aliases: ['spire', 'steeple', 'church steeple', 'bell tower', 'belfry', 'church tower top'], tags: ['church', 'roof', 'tall', 'outdoor'],
    solid: false, surface: false, params: { size: { min: [1.5, 4], max: [6, 16], default: [3, 8] } }, build: churchSpire,   // stands on a tower's roof: on: "<room id>"
  },
  torii: {
    category: 'fixture', themes: ['japanese-traditional'], aliases: ['torii gate', 'shrine gate', 'japanese gate', 'red gate'], tags: ['gate', 'temple', 'outdoor', 'tall'],
    solid: false, surface: false, params: { size: { min: [2.4, 2.8], max: [8, 8], default: [3.6, 3.9] } }, build: torii,   // walk-through: it stands over a path
  },
  'stone-lantern': {
    category: 'lighting', themes: ['japanese-traditional', 'nature'], aliases: ['toro', 'tōrō', 'stone lamp', 'garden lantern', 'kasuga lantern', 'stone lanterns'], tags: ['lantern', 'stone', 'temple', 'outdoor'],
    solid: true, surface: false, params: {}, build: stoneLantern,
  },
  'water-basin': {
    category: 'decor', themes: ['japanese-traditional', 'nature'], aliases: ['tsukubai', 'chozubachi', 'purification basin', 'stone basin', 'water bowl', 'wash basin'], tags: ['water', 'stone', 'temple', 'outdoor'],
    solid: true, surface: false, params: {}, build: waterBasin,
  },
  'incense-burner': {
    category: 'decor', themes: ['japanese-traditional'], aliases: ['jokoro', 'censer', 'incense', 'incense pot', 'koro'], tags: ['temple', 'bronze', 'outdoor'],
    solid: true, surface: false, params: {}, build: incenseBurner,
  },
  'offering-box': {
    category: 'decor', themes: ['japanese-traditional'], aliases: ['saisen-bako', 'saisen box', 'donation box', 'offertory box'], tags: ['temple', 'wood'],
    solid: true, surface: true, params: {}, build: offeringBox,
  },
  'gravel-bed': {
    category: 'rug', themes: ['japanese-traditional', 'nature'], aliases: ['raked gravel', 'zen garden', 'karesansui', 'dry garden', 'rock garden bed', 'gravel garden'], tags: ['garden', 'gravel', 'outdoor', 'floor'],
    solid: false, surface: false, params: { size: { min: [1, 1], max: [20, 20], default: [4, 3] } }, build: gravelBed,
  },
  altar: {
    category: 'table', themes: ['japanese-traditional'], aliases: ['shumidan', 'temple altar', 'buddhist altar', 'dais', 'altar platform'], tags: ['temple', 'altar', 'interior'],
    solid: true, surface: true, params: { size: { min: [1, 0.6], max: [6, 2.5], default: [2.4, 1.2] } }, build: altar,
  },
  zabuton: {
    category: 'seating', themes: ['japanese-traditional'], aliases: ['floor cushion', 'cushion', 'meditation cushion', 'seat cushion', 'cushions'], tags: ['seat', 'floor', 'textile'],
    solid: false, surface: false, params: {}, build: zabuton,
  },
  andon: {
    category: 'lighting', themes: ['japanese-traditional'], aliases: ['floor lantern', 'paper lantern', 'paper lamp', 'japanese lamp'], tags: ['lamp', 'paper'],
    solid: true, surface: false, params: {}, build: andon,
  },
  'temple-post': {
    category: 'fixture', themes: ['japanese-traditional'], aliases: ['pillar', 'wooden pillar', 'column', 'wooden column', 'pillars'], tags: ['post', 'wood', 'temple', 'tall'],
    solid: true, surface: false, build: templePost,
    params: { named: { height: { kind: 'number', min: 2, max: 6, default: 3.2, unit: 'm' } } },
  },
  'singing-bowl': smallProp(['rin', 'temple bell bowl', 'prayer bowl', 'bowl bell', 'standing bell'], ['temple'], singingBowl, ['japanese-traditional']),
  pen: smallProp(['pens', 'ballpoint', 'biro', 'ballpoint pen'], ['desk', 'stationery'], pen),
  pencil: smallProp(['pencils', 'lead pencil'], ['desk', 'stationery'], pencil),
  spoon: smallProp(['spoons', 'teaspoon', 'teaspoons', 'coffee spoon'], ['kitchen', 'cutlery'], spoon),
  'sugar-packet': smallProp(['sugar packets', 'sugar sachet', 'sugar sachets'], ['kitchen', 'coffee'], sugarPacket),
  'sugar-caddy': smallProp(['sugar box', 'sugar caddy', 'box with sugar packets', 'sugar and spoons', 'condiment box'], ['kitchen', 'coffee', 'contains:sugar packet', 'contains:spoon'], sugarCaddy),
  'mug-coffee': smallProp(['mug of coffee', 'coffee mug full', 'cup of coffee', 'filled mug'], ['kitchen', 'coffee'], mugCoffee),
  'cup-saucer': smallProp(['coffee cup', 'coffee cups', 'cup and saucer', 'espresso cup', 'teacup'], ['kitchen', 'coffee'], cupSaucer),
  'mug-rack': { ...smallProp(['mug tree', 'mug stand', 'cup rack', 'rack of mugs', 'mug holder'], ['kitchen', 'coffee', 'contains:mug'], mugRack),
    params: { named: { mugs: { kind: 'number', min: 0, max: 6, default: 6 } } } },
  'paper-stack': smallProp(['stack of papers', 'papers', 'documents', 'paperwork', 'pile of paper'], ['desk', 'stationery'], paperStack),
  notepad: smallProp(['notepads', 'notebook', 'note pad', 'writing pad', 'legal pad'], ['desk', 'stationery'], notepad),
  'conference-table': {
    category: 'table', themes: ['modern-office'], aliases: ['meeting table', 'boardroom table', 'long table'], tags: ['table', 'conference', 'parametric'],
    solid: true, surface: true, params: { seats: { min: 2, max: 24, default: 8 } }, build: conferenceTable,
  },
  'office-chair': {
    category: 'seating', themes: ['modern-office', 'school'], aliases: ['desk chair', 'swivel chair', 'task chair', 'meeting chair'], tags: ['seat', 'office'],
    solid: true, surface: false, params: {}, build: officeChair,
  },
  credenza: {
    category: 'storage', themes: ['modern-office'], aliases: ['sideboard', 'media unit', 'low cabinet', 'buffet'], tags: ['storage', 'low'],
    solid: true, surface: true, params: { size: { min: [0.8, 0.35], max: [3, 0.6], default: [1.8, 0.45] } }, build: credenza,
  },
  'wall-screen': {
    category: 'fixture', themes: ['modern-office', 'school'], aliases: ['tv', 'television', 'display', 'monitor wall', 'presentation screen'], tags: ['screen', 'wall-mounted'],
    solid: false, surface: false, mount: 1.0, params: { size: { min: [0.8, 0.45], max: [4, 2.2], default: [1.9, 1.07] } }, build: wallScreen,
  },
  whiteboard: {
    category: 'fixture', themes: ['modern-office', 'school'], aliases: ['white board', 'marker board', 'dry-erase board'], tags: ['board', 'wall-mounted'],
    solid: false, surface: false, mount: 0.9, params: { size: { min: [0.6, 0.5], max: [4, 1.5], default: [1.8, 1.2] } }, build: whiteboard,
  },
  'glass-partition': {
    category: 'fixture', themes: ['modern-office'], aliases: ['glass wall', 'screen wall', 'divider'], tags: ['partition', 'glass'],
    solid: true, surface: false, params: { size: { min: [1, 2], max: [12, 3.5], default: [3, 2.4] } }, build: glassPartition,
  },
  carpet: {
    category: 'rug', themes: ['generic'], aliases: ['area rug', 'floor covering', 'carpet tile area'], tags: ['rug', 'floor'],
    solid: false, surface: false, params: { size: { min: [1, 1], max: [12, 12], default: [3, 2] } }, build: carpet,
  },
  'student-desk': {
    category: 'table', themes: ['school'], aliases: ['school desk', 'pupil desk', 'desk and chair', 'classroom desk'], tags: ['desk', 'school', 'grid'],
    solid: true, surface: true, params: {}, build: studentDesk,
  },
  blackboard: {
    category: 'fixture', themes: ['school'], aliases: ['chalkboard', 'greenboard', 'board'], tags: ['board', 'wall-mounted', 'school'],
    solid: false, surface: false, mount: 0.85, params: { size: { min: [1, 0.8], max: [6, 1.5], default: [3.6, 1.2] } }, build: blackboard,
  },
  lockers: {
    category: 'storage', themes: ['school'], aliases: ['locker', 'locker bank', 'school lockers'], tags: ['storage', 'school', 'tall'],
    solid: true, surface: false, params: { size: { min: [0.3, 0.3], max: [6, 0.6], default: [1.8, 0.45] } }, build: lockers,
  },
  cubbies: {
    category: 'storage', themes: ['school'], aliases: ['cubby holes', 'pigeonholes', 'bag shelf', 'cubby shelf'], tags: ['storage', 'school', 'low'],
    solid: true, surface: true, params: { size: { min: [0.8, 0.3], max: [4, 0.6], default: [1.6, 0.4] } }, build: cubbies,
  },
  staircase: {
    category: 'fixture', themes: ['school', 'modern-office', 'generic'], aliases: ['stairs', 'stairway', 'flight of stairs'], tags: ['stairs', 'tall'],
    solid: true, surface: false, params: { size: { min: [0.9, 2.5], max: [3, 8], default: [1.4, 4.2] } }, build: staircase,
  },
  'wall-clock': {
    category: 'decor', themes: ['school', 'modern-office', 'generic'], aliases: ['clock', 'school clock'], tags: ['clock', 'wall-mounted'],
    solid: false, surface: false, mount: 2.1, params: {}, build: wallClock,
  },
  'ceiling-panel': {
    category: 'lighting', themes: ['modern-office', 'school'], aliases: ['light panel', 'office light', 'led panel'], tags: ['lamp', 'ceiling'],
    solid: false, surface: false, params: {}, build: ceilingPanel,
  },
  window: {
    category: 'fixture', themes: ['generic'], aliases: ['open window', 'windows', 'casement window', 'sash window', 'opening window', 'glazing'], tags: ['window', 'wall-mounted', 'opens'],
    solid: false, surface: false, mount: 0.9, wallPiece: 'opening', interactions: ['toggle', 'slider'], build: windowPiece,
    params: { named: {
      width: { kind: 'number', min: 0.5, max: 3, default: 1.2, unit: 'm' },
      height: { kind: 'number', min: 0.5, max: 2.6, default: 1.5, unit: 'm' },
      sill: { kind: 'number', min: 0, max: 1.5, default: 0.9, unit: 'm' },
      open: { kind: 'number', min: 0, max: 1, default: 0 },
      type: { kind: 'enum', values: ['casement', 'sash'], default: 'casement' },
    } },
  },
  door: {
    category: 'fixture', themes: ['generic'], aliases: ['doors', 'hinged door', 'interior door', 'opening door'], tags: ['door', 'opens'],
    solid: false, surface: false, mount: 0, wallPiece: 'opening', openingKind: 'door', interactions: ['toggle', 'slider'], build: doorPiece,
    params: { named: {
      width: { kind: 'number', min: 0.7, max: 1.2, default: 0.9, unit: 'm' },
      height: { kind: 'number', min: 1.9, max: 2.4, default: 2.1, unit: 'm' },
      open: { kind: 'number', min: 0, max: 1, default: 0 },
      swing: { kind: 'enum', values: ['left', 'right'], default: 'left' },
      style: { kind: 'enum', values: ['plain', 'glass'], default: 'plain' },
      hall: { kind: 'enum', values: ['yes', 'no'], default: 'yes' },
    } },
  },
  curtains: {
    category: 'fixture', themes: ['generic'], aliases: ['curtain', 'drapes', 'draperies', 'drape', 'window curtains'], tags: ['curtains', 'textile', 'window covering'],
    solid: false, surface: false, mount: 0.02, wallPiece: 'window', interactions: ['toggle', 'slider'], build: curtains,
    params: { named: {
      width: { kind: 'number', min: 0.6, max: 12, default: 2.2, unit: 'm' },
      drop: { kind: 'number', min: 0.5, max: 4, default: 2.5, unit: 'm' },
      state: { kind: 'enum', values: ['open', 'half', 'closed'], default: 'open' },
      open: { kind: 'number', min: 0, max: 1, default: 1, optional: true },
    } },
  },
  blinds: {
    category: 'fixture', themes: ['generic'], aliases: ['blind', 'window blinds', 'venetian blinds', 'roller blind', 'roller blinds', 'shades', 'window shades', 'rollable curtains', 'roller curtains'], tags: ['blinds', 'window covering'],
    solid: false, surface: false, mount: 0.8, wallPiece: 'window', interactions: ['toggle', 'slider'], build: blinds,
    params: { named: {
      width: { kind: 'number', min: 0.4, max: 6, default: 1.3, unit: 'm' },
      drop: { kind: 'number', min: 0.4, max: 3.5, default: 1.6, unit: 'm' },
      state: { kind: 'enum', values: ['open', 'half', 'closed'], default: 'closed' },
      open: { kind: 'number', min: 0, max: 1, default: 0, optional: true },
      type: { kind: 'enum', values: ['venetian', 'roller'], default: 'venetian' },
    } },
  },
};

// One line per named setting, for list_assets and error messages: "state open|half|closed", "open 0–1".
export function describeParams(spec: ParamSpec): string[] {
  return Object.entries(spec.named ?? {}).map(([k, v]) => v.kind === 'enum' ? `${k} ${v.values.join('|')}` : `${k} ${v.min}–${v.max}${v.unit ? ` ${v.unit}` : ''}`);
}

// Check a scene's `params` against a model's named settings: unknown names and bad values are errors, numbers
// out of range are clamped with a note.
export function checkParams(name: string, given: Record<string, unknown> | undefined): { values: ParamValues; errors: string[]; notes: string[] } {
  const spec = PARAMETRIC[name]?.params.named ?? {};
  const values: ParamValues = {}, errors: string[] = [], notes: string[] = [];
  for (const [k, v] of Object.entries(given ?? {})) {
    const p = spec[k];
    if (!p) { errors.push(`"${name}" has no setting "${k}"${Object.keys(spec).length ? ` (it takes ${describeParams({ named: spec }).join('; ')})` : ' (it takes none)'}`); continue; }
    if (p.kind === 'enum') {
      if (typeof v !== 'string' || !p.values.includes(v)) errors.push(`"${name}" ${k} must be one of ${p.values.join(', ')}`);
      else values[k] = v;
    } else if (typeof v !== 'number' || !Number.isFinite(v)) errors.push(`"${name}" ${k} must be a number (${p.min}–${p.max})`);
    else {
      const c = Math.min(p.max, Math.max(p.min, v));
      if (c !== v) notes.push(`${k} ${v} is outside ${p.min}–${p.max}; used ${c}`);
      values[k] = c;
    }
  }
  return { values, errors, notes };
}

// Resolve a parametric model with the scene's parameters (defaults filled in, values clamped).
export function buildParametric(name: string, p: { seats?: number; size?: [number, number]; named?: ParamValues } = {}): Generated {
  const def = PARAMETRIC[name];
  if (!def) throw new Error(`no parametric model "${name}"`);
  const seats = def.params.seats ? Math.min(def.params.seats.max, Math.max(def.params.seats.min, p.seats ?? def.params.seats.default)) : undefined;
  const size = def.params.size
    ? (p.size ?? def.params.size.default).map((v, i) => Math.min(def.params.size!.max[i], Math.max(def.params.size!.min[i], v))) as [number, number]
    : undefined;
  const named: ParamValues = {};
  for (const [k, spec] of Object.entries(def.params.named ?? {})) {
    const v = p.named?.[k];
    if (spec.kind === 'number' && spec.optional && typeof v !== 'number') continue;
    named[k] = spec.kind === 'enum' ? (typeof v === 'string' && spec.values.includes(v) ? v : spec.default)
      : typeof v === 'number' ? Math.min(spec.max, Math.max(spec.min, v)) : spec.default;
  }
  return def.build({ seats, size, named });
}

// ---------------- fixed generated models (.glb, written once by assets:pull) ----------------

type Box = { min: [number, number, number]; max: [number, number, number]; color: string };

// glTF colours are linear; hex values are sRGB.
export const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const hexToLinear = (hex: string): [number, number, number, number] => {
  const [r, g, b] = [1, 3, 5].map(i => srgbToLinear(parseInt(hex.slice(i, i + 2), 16) / 255));
  return [r, g, b, 1];
};

// One GLB from coloured boxes: one primitive per colour, flat-shaded. @gltf-transform is loaded only here, so
// the service (which imports PARAMETRIC) never needs it.
async function boxesToGlb(name: string, boxes: Box[]): Promise<Uint8Array> {
  const { Document, NodeIO } = await import('@gltf-transform/core');
  const doc = new Document();
  const buffer = doc.createBuffer();
  const mesh = doc.createMesh(name);
  const byColor = new Map<string, Box[]>();
  for (const b of boxes) byColor.set(b.color, [...(byColor.get(b.color) ?? []), b]);
  for (const [color, list] of byColor) {
    const pos: number[] = [], nor: number[] = [], idx: number[] = [];
    for (const { min: [x0, y0, z0], max: [x1, y1, z1] } of list) {
      const faces: [number[], number[][]][] = [
        [[0, 0, 1], [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]]],
        [[0, 0, -1], [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]]],
        [[1, 0, 0], [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]]],
        [[-1, 0, 0], [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]]],
        [[0, 1, 0], [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]]],
        [[0, -1, 0], [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]]],
      ];
      for (const [n, quad] of faces) {
        const base = pos.length / 3;
        for (const v of quad) { pos.push(...v); nor.push(...n); }
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    }
    const material = doc.createMaterial(`${name}-${color.slice(1)}`)
      .setBaseColorFactor(hexToLinear(color)).setRoughnessFactor(0.9).setMetallicFactor(0);
    mesh.addPrimitive(doc.createPrimitive()
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(new Float32Array(pos)).setBuffer(buffer))
      .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(new Float32Array(nor)).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(new Uint16Array(idx)).setBuffer(buffer))
      .setMaterial(material));
  }
  doc.createScene(name).addChild(doc.createNode(name).setMesh(mesh));
  return await new NodeIO().writeBinary(doc);
}

const gbox = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: string): Box =>
  ({ min: [x0, y0, z0], max: [x1, y1, z1], color });

// Chimneypiece: stone surround with an open firebox (0.76 m wide, 0.72 m tall) for a fire to sit in.
function fireplaceBoxes(): Box[] {
  const stone = '#cfc5b2', shelf = '#6a2e28', soot = '#2b221e', hearth = '#8c8174', iron = '#26221f';
  const W = 1.5, D = 0.42, open = 0.76, openH = 0.72, H = 1.2;
  const side = (W - open) / 2;
  return [
    gbox(-W / 2 - 0.1, 0, -D / 2, W / 2 + 0.1, 0.04, D / 2 + 0.38, hearth),
    gbox(-W / 2, 0.04, -D / 2, -W / 2 + side, H - 0.08, D / 2, stone),
    gbox(W / 2 - side, 0.04, -D / 2, W / 2, H - 0.08, D / 2, stone),
    gbox(-W / 2 + side, 0.04 + openH, -D / 2, W / 2 - side, H - 0.08, D / 2, stone),
    gbox(-W / 2 - 0.06, H - 0.08, -D / 2, W / 2 + 0.06, H, D / 2 + 0.08, shelf),
    gbox(-open / 2, 0.04, -D / 2, open / 2, 0.04 + openH, -D / 2 + 0.06, soot),
    gbox(-open / 2 + 0.08, 0.04, -D / 2 + 0.1, open / 2 - 0.08, 0.1, D / 2 - 0.08, iron),
  ];
}

function paperSheetBoxes(): Box[] {
  return [gbox(-0.105, 0, -0.1485, 0.105, 0.004, 0.1485, '#f1ead8')];
}

function mantelClockBoxes(): Box[] {
  const wood = '#5a2a22', face = '#f2ead6', brass = '#b8923a';
  return [
    gbox(-0.15, 0, -0.06, 0.15, 0.03, 0.06, wood),
    gbox(-0.12, 0.03, -0.05, 0.12, 0.22, 0.05, wood),
    gbox(-0.07, 0.07, 0.05, 0.07, 0.19, 0.06, face),
    gbox(-0.075, 0.065, 0.055, 0.075, 0.07, 0.065, brass),
    gbox(-0.06, 0.22, -0.04, 0.06, 0.27, 0.04, wood),
  ];
}

// `anchors` are in the raw model's frame; assets:pull converts them to the normalised frame.
export const GENERATORS: Record<string, { boxes: () => Box[]; anchors?: Record<string, [number, number, number]> }> = {
  fireplace: { boxes: fireplaceBoxes, anchors: { fire: [0, 0.1, 0] } },
  'paper-sheet': { boxes: paperSheetBoxes },
  'mantel-clock': { boxes: mantelClockBoxes },
};

export async function generate(name: string): Promise<Uint8Array> {
  const gen = GENERATORS[name];
  if (!gen) throw new Error(`no generator "${name}"`);
  return boxesToGlb(name, gen.boxes());
}
