// Scene graph (scene.json): what Claude writes and build_world resolves into a world.
// Either one `room`, or a `building`: several rooms joined by doors and openings, laid out by floorplan.ts.
// Placement is relational (against / leftOf / rightOf / near / on / at / around / row / grid); layout.ts turns it
// into positions, room by room.
// Each object or animal may carry `briefRef`: the brief item id it shows, or a `counts` key it counts towards.
import { z } from 'zod';
import type { Theme } from './brief.ts';
import type { Part } from '../assets/generate.ts';

export const Wall = z.enum(['north', 'south', 'east', 'west']);
export type Wall = z.infer<typeof Wall>;

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'ids are lowercase words joined by "-", e.g. "chair-1"');
const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'colours are "#rrggbb"');
const BriefRef = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'briefRef is a brief item id or a counts key, e.g. "table" or "chairs"');

// Places in the room you can stand at or look at besides an object id.
export const Landmark = z.enum(['center', 'door', 'window']);
// `facing` takes 'center', a wall, or an object/animal id.
const Facing = z.string().min(1);

// Surface finishes; every theme palette (packages/assets/palettes/<theme>.json) gives each one a colour.
export const WALL_FINISHES = ['plain', 'accent', 'wood', 'concrete'] as const;
export const FLOOR_FINISHES = ['wood', 'carpet', 'tile', 'concrete', 'stone', 'tatami'] as const;
// Lighting presets (runtime/lighting.js): four daylight presets, evening and night.
export const LIGHT_PRESETS = ['morning', 'noon', 'overcast', 'golden-hour', 'evening', 'night'] as const;
export const LIGHT_KINDS = ['wall-lamp', 'lamp', 'candle', 'fire', 'ceiling-panels'] as const;

// Room types: default size [width, depth] when a room gives none, sized from `capacity` where that makes sense.
export const ROOM_TYPES = ['conference-room', 'meeting-room', 'office', 'classroom', 'corridor', 'stairwell', 'hall', 'kitchen', 'bedroom', 'library', 'temple-hall', 'room'] as const;
export type RoomType = (typeof ROOM_TYPES)[number];
// Rows and columns for n desks (student-desk: 0.7 m wide, 1.05 m deep; 0.6 m aisles, 0.35 m between rows).
export function deskGrid(n: number) {
  const cols = Math.max(2, Math.ceil(Math.sqrt(n * 1.2))), rows = Math.ceil(n / cols);
  return { cols, rows, width: cols * 0.7 + (cols - 1) * 0.6, depth: rows * 1.05 + (rows - 1) * 0.35 };
}

export function defaultRoomSize(type: RoomType, capacity?: number): [number, number] {
  const half = (n: number) => Math.ceil(n * 2) / 2;
  switch (type) {
    case 'classroom': {
      // the desk grid plus 0.8 m side aisles, a 2 m front zone (teacher, board) and a 1.6 m back aisle; rows run
      // along the depth (z), so the board goes on the north or south wall
      const g = deskGrid(capacity ?? 25);
      return [half(g.width + 1.6), half(g.depth + 3.6)];
    }
    case 'conference-room': return capacity && capacity <= 6 ? [5.6, 4] : [10, 7];
    case 'meeting-room': return [5.6, 4];
    case 'office': return capacity && capacity > 2 ? [half(3 + capacity * 2), 5] : [4, 4];
    case 'corridor': return [12, 2.6];
    case 'stairwell': return [4, 6];
    case 'hall': return [half(Math.max(10, Math.sqrt((capacity ?? 60) * 1.2))), 10];
    case 'kitchen': return [5, 4];
    case 'bedroom': return [4, 4];
    case 'library': return [8, 6];
    case 'temple-hall': return [10, 8];
    default: return [6, 5];
  }
}

const Opening = z.strictObject({
  wall: Wall,
  kind: z.enum(['window', 'door', 'opening']),   // opening: a wide doorway with no door
  count: z.number().int().min(1).max(8).default(1),
  full: z.boolean().optional(),    // windows only: one glass wall from corner to corner, floor to ceiling
  center: z.number().optional(),   // offset along the wall from its middle (the floor plan sets it for connections)
  width: z.number().min(0.6).max(6).optional(),
  to: Id.optional(),               // set by the floor plan: the room this door or opening leads to
  // windows only: `open` (0–1) makes them windows that open (the `window` asset), `briefRef` makes them a brief
  // item ("open windows"); either turns each into a `window` object
  open: z.number().min(0).max(1).optional(),
  briefRef: z.string().regex(/^[a-z0-9][a-z0-9-]*$/).optional(),
  // windows and outside doors: interactive (the user asked); turns each into a `window` / `door` object
  interact: z.strictObject({ type: z.enum(['toggle', 'pickup', 'slider']), label: z.string().min(2).max(30).optional() }).optional(),
});
export type Opening = z.infer<typeof Opening>;
// The compiler's own fields on an opening: a window object that draws it (`piece`) and its own size.
export type PlanOpening = Opening & { piece?: string; sill?: number; height?: number };

const SceneObject = z.strictObject({
  id: Id,
  asset: z.string().min(1),
  room: Id.optional(),                // buildings: the room it's in
  // Exactly one anchor:
  grid: z.strictObject({              // copies in rows and columns (classroom desks), facing `facing`
    count: z.number().int().min(1).max(60).optional(),   // default: the room's capacity
    cols: z.number().int().min(1).max(12).optional(),
    aisle: z.number().min(0.4).max(2).optional(),        // gap between columns (default 0.6)
    rowGap: z.number().min(0.2).max(2).optional(),       // gap between rows (default 0.35)
  }).optional(),
  around: Id.optional(),              // `count` copies evenly around an object (at its seats if it has them)
  row: Wall.optional(),               // `count` copies evenly in a line against that wall
  against: Wall.optional(),           // back flush to that wall
  leftOf: Id.optional(),              // beside an object, on its left as seen from in front of it
  rightOf: Id.optional(),
  near: Id.optional(),                // next to an object, whichever side is free
  on: Id.optional(),                  // on top of an object's surface
  at: z.union([Landmark, Id]).optional(),
  facing: Facing.optional(),
  tint: Hex.optional(),               // accent colour for the model's main material
  briefRef: BriefRef.optional(),
  count: z.number().int().min(1).max(40).optional(),    // with around / row (or against, for windows): how many copies (ids become <id>-1 … <id>-n)
  spacing: z.number().min(0).max(10).optional(),         // with row: gap between copies in metres (default 0.1)
  // parametric tables: sized to seat this many. With on + arrangement "atSeats": which seats (1-based) get one.
  seats: z.union([z.number().int().min(1).max(40), z.array(z.number().int().min(1).max(40)).min(1).max(40)]).optional(),
  // with on: how copies (count) sit on the surface: row (default), scatter, atSeats (in front of each chair), cluster
  arrangement: z.enum(['row', 'scatter', 'atSeats', 'cluster']).optional(),
  anchor: z.enum(['left-end', 'right-end', 'front-edge', 'back-edge', 'center', 'front-left', 'front-right', 'back-left', 'back-right']).optional(),   // cluster: where
  size: z.tuple([z.number().positive(), z.number().positive()]).optional(), // parametric models that take a size
  params: z.record(z.string(), z.union([z.number(), z.string()])).optional(), // named settings (a window's open, a curtain's state)
  interact: z.strictObject({ type: z.enum(['toggle', 'pickup', 'slider']), label: z.string().min(2).max(30).optional() }).optional(),   // only when the user asked
});

const SceneAnimal = z.strictObject({
  id: Id,
  animal: z.string().min(1),          // a catalogue animal (dog, cat, horse…)
  room: Id.optional(),                // buildings: the room it's in
  clip: z.string().min(1).optional(), // the pose: one frame of this clip (default: its idle clip)
  t: z.number().min(0).max(1).default(0.4),
  // multiplies the animal's real size; build_world keeps it within ±30% unless the brief item says big or small
  scale: z.number().min(0.3).max(3).default(1),
  tint: Hex.optional(),               // fur or feather colour (one model, several breeds)
  at: z.union([Landmark, Id]).optional(),
  near: Id.optional(),
  facing: Facing.optional(),
  briefRef: BriefRef.optional(),
});

const LightSource = z.strictObject({
  kind: z.enum(LIGHT_KINDS),
  room: Id.optional(),                // buildings: which room (ceiling-panels without a room light every room)
  against: Wall.optional(),           // wall-mounted (wall-lamp)
  in: Id.optional(),                  // inside an object (fire in a fireplace)
  on: Id.optional(),                  // standing on an object (candle, lamp)
});

const BuildingRoom = z.strictObject({
  id: Id,
  type: z.enum(ROOM_TYPES).default('room'),
  size: z.tuple([z.number().min(1.8).max(30), z.number().min(1.8).max(30)]).optional(),   // [width, depth]; default from type
  capacity: z.number().int().min(1).max(200).optional(),
  walls: z.enum(WALL_FINISHES).optional(),     // default: the building's
  floor: z.enum(FLOOR_FINISHES).optional(),
  openings: z.array(Opening).default([]),      // windows and outside doors on its outer walls
  briefRef: BriefRef.optional(),               // the room itself is a brief item ("a corridor")
});

export const Scene = z.strictObject({
  room: z.strictObject({
    size: z.tuple([z.number().min(3).max(16), z.number().min(2.4).max(6), z.number().min(3).max(16)]).optional(),
    type: z.enum(ROOM_TYPES).optional(),       // with capacity, sets the size when size is left out
    capacity: z.number().int().min(1).max(200).optional(),
    height: z.number().min(2.4).max(6).optional(),
    walls: z.enum(WALL_FINISHES).default('plain'),
    floor: z.enum(FLOOR_FINISHES).default('wood'),
    openings: z.array(Opening).default([]),
  }).optional(),
  building: z.strictObject({
    height: z.number().min(2.4).max(6).default(3.0),   // ceiling height of every room
    walls: z.enum(WALL_FINISHES).default('plain'),
    floor: z.enum(FLOOR_FINISHES).default('wood'),
    rooms: z.array(BuildingRoom).min(2).max(12),
    connections: z.array(z.strictObject({ from: Id, to: Id, via: z.enum(['door', 'opening']).default('door') })).min(1),
  }).optional(),
  objects: z.array(SceneObject),
  animals: z.array(SceneAnimal).default([]),
  lights: z.strictObject({
    preset: z.enum(LIGHT_PRESETS),
    sources: z.array(LightSource).default([]),
  }),
  hero: z.strictObject({
    room: Id.optional(),              // buildings: the room the hero shot is in (default: the room of lookAt)
    along: Id.optional(),             // stand on this object's long axis, at the end away from lookAt ("down the table")
    behind: Id.optional(),
    from: z.union([Landmark, Id]).optional(),
    lookAt: z.union([Landmark, Id]),
    fov: z.number().min(30).max(80).default(60),
  }),
}).superRefine((scene, ctx) => {
  if (!scene.room === !scene.building) ctx.addIssue({ code: 'custom', path: [], message: 'give exactly one of `room` (one room) or `building` (several connected rooms)' });
  if (scene.room && !scene.room.size && !scene.room.type) ctx.addIssue({ code: 'custom', path: ['room'], message: 'give the room a size [width, height, depth], or a type (and capacity) to size it' });
  const roomIds = new Set((scene.building?.rooms ?? []).map(r => r.id));
  if (scene.building) {
    if (roomIds.size !== scene.building.rooms.length) ctx.addIssue({ code: 'custom', path: ['building', 'rooms'], message: 'room ids must be different' });
    scene.building.connections.forEach((c, i) => {
      for (const k of ['from', 'to'] as const) if (!roomIds.has(c[k])) ctx.addIssue({ code: 'custom', path: ['building', 'connections', i, k], message: `"${c[k]}" is not a room id` });
      if (c.from === c.to) ctx.addIssue({ code: 'custom', path: ['building', 'connections', i], message: 'a room cannot connect to itself' });
    });
    if (!scene.building.rooms.some(r => r.openings.some(o => o.kind === 'door' && !o.to))) {
      ctx.addIssue({ code: 'custom', path: ['building', 'rooms'], message: 'one room needs an outside door (openings: [{ "wall": …, "kind": "door" }]): the visitor enters through it' });
    }
    const inRoom = (r: string | undefined, path: (string | number)[]) => {
      if (!r) ctx.addIssue({ code: 'custom', path, message: 'in a building every object and animal needs `room`' });
      else if (!roomIds.has(r)) ctx.addIssue({ code: 'custom', path, message: `"${r}" is not a room id` });
    };
    scene.objects.forEach((o, i) => inRoom(o.room, ['objects', i, 'room']));
    scene.animals.forEach((a, i) => inRoom(a.room, ['animals', i, 'room']));
    if (scene.hero.room && !roomIds.has(scene.hero.room)) ctx.addIssue({ code: 'custom', path: ['hero', 'room'], message: `"${scene.hero.room}" is not a room id` });
  } else {
    scene.objects.forEach((o, i) => { if (o.room) ctx.addIssue({ code: 'custom', path: ['objects', i, 'room'], message: '`room` is only for buildings' }); });
  }
  const ids = new Set<string>();
  const add = (id: string, path: (string | number)[]) => {
    if (ids.has(id)) ctx.addIssue({ code: 'custom', path, message: `duplicate id "${id}"` });
    ids.add(id);
  };
  scene.objects.forEach((o, i) => add(o.id, ['objects', i, 'id']));
  scene.animals.forEach((a, i) => add(a.id, ['animals', i, 'id']));

  // copies made by around / row / grid (and windows with against + count) are real ids too: <id>-1 … <id>-n
  const onCopies = (o: (typeof scene.objects)[number]) => !!o.on && (o.count !== undefined || o.arrangement === 'atSeats');
  const copyCount = new Map(scene.objects.filter(o => o.around || o.row || o.grid || (o.against && o.count) || onCopies(o))
    .map(o => [o.id, o.grid ? Infinity : o.count ?? (Array.isArray(o.seats) ? o.seats.length : Infinity)]));
  const isCopy = (id: string) => { const m = /^(.+)-(\d+)$/.exec(id); return !!m && copyCount.has(m[1]) && +m[2] >= 1 && +m[2] <= copyCount.get(m[1])!; };
  const ref = (id: string | undefined, path: (string | number)[], allowLandmark = false) => {
    if (id === undefined) return;
    if (allowLandmark && (Landmark.options as readonly string[]).includes(id)) return;
    if (!ids.has(id) && !isCopy(id)) ctx.addIssue({ code: 'custom', path, message: `"${id}" is not an object or animal id in this scene` });
  };
  const facing = (f: string | undefined, path: (string | number)[]) => {
    if (f === undefined || f === 'center' || (Wall.options as readonly string[]).includes(f)) return;
    ref(f, path, true);
  };

  // copies made by around / row are named <id>-1 … <id>-n; nothing may point at the base id
  const copied = new Set(scene.objects.filter(o => o.around || o.row || o.grid || onCopies(o)).map(o => o.id));
  scene.objects.forEach(o => { if (o.count && o.around === undefined && o.row === undefined && o.against === undefined && o.on === undefined) ctx.addIssue({ code: 'custom', path: ['objects', scene.objects.indexOf(o), 'count'], message: `"${o.id}": count only goes with around, row or on (or against, for windows)` }); });
  scene.objects.forEach((o, i) => {
    if (o.arrangement && !o.on) ctx.addIssue({ code: 'custom', path: ['objects', i, 'arrangement'], message: `"${o.id}": arrangement only goes with on` });
    if (o.anchor && o.arrangement !== 'cluster') ctx.addIssue({ code: 'custom', path: ['objects', i, 'anchor'], message: `"${o.id}": anchor only goes with arrangement "cluster"` });
    if (Array.isArray(o.seats) && o.arrangement !== 'atSeats') ctx.addIssue({ code: 'custom', path: ['objects', i, 'seats'], message: `"${o.id}": a list of seats only goes with arrangement "atSeats" (a table takes seats: <number>)` });
  });
  scene.objects.forEach((o, i) => {
    if (o.row !== undefined && !o.count) ctx.addIssue({ code: 'custom', path: ['objects', i, 'count'], message: `"${o.id}": a row needs count` });
    if (o.spacing !== undefined && o.row === undefined) ctx.addIssue({ code: 'custom', path: ['objects', i, 'spacing'], message: `"${o.id}": spacing only goes with row` });
    for (const k of ['leftOf', 'rightOf', 'near', 'on', 'at', 'around', 'facing'] as const) {
      const v = o[k];
      if (typeof v === 'string' && copied.has(v)) ctx.addIssue({ code: 'custom', path: ['objects', i, k], message: `"${v}" is made of copies (${v}-1, ${v}-2 …); point at one of those` });
    }
  });
  for (const k of ['along', 'behind', 'from', 'lookAt'] as const) {
    const v = scene.hero[k];
    if (v && copied.has(v)) ctx.addIssue({ code: 'custom', path: ['hero', k], message: `"${v}" is made of copies; point at "${v}-1"` });
  }

  const allOpenings = [...(scene.room?.openings ?? []).map((o, i) => ({ o, path: ['room', 'openings', i] })),
    ...(scene.building?.rooms ?? []).flatMap((r, ri) => r.openings.map((o, i) => ({ o, path: ['building', 'rooms', ri, 'openings', i] })))];
  for (const { o, path } of allOpenings) {
    if (o.kind === 'opening' && (o.open !== undefined || o.briefRef || o.interact)) ctx.addIssue({ code: 'custom', path, message: 'open, briefRef and interact go on windows and doors, not on an opening' });
    if (o.kind === 'door' && o.to) ctx.addIssue({ code: 'custom', path, message: 'only outside doors are in openings' });
  }
  (scene.room?.openings ?? []).forEach((o, i) => {
    if (o.full && o.kind !== 'window') ctx.addIssue({ code: 'custom', path: ['room', 'openings', i, 'full'], message: 'only windows can be full' });
    if (o.full && scene.room!.openings.some((x, j) => j !== i && x.wall === o.wall)) ctx.addIssue({ code: 'custom', path: ['room', 'openings', i], message: `a full window wall (${o.wall}) can't have other openings on it` });
  });
  if (scene.room && !scene.room.openings.some(o => o.kind === 'door')) {
    ctx.addIssue({ code: 'custom', path: ['room', 'openings'], message: 'the room needs a door (the visitor enters through it)' });
  }
  scene.objects.forEach((o, i) => {
    const anchors = (['grid', 'around', 'row', 'against', 'leftOf', 'rightOf', 'near', 'on', 'at'] as const).filter(k => o[k] !== undefined);
    if (anchors.length !== 1) {
      ctx.addIssue({ code: 'custom', path: ['objects', i], message: `"${o.id}" needs exactly one of grid / around / row / against / leftOf / rightOf / near / on / at (has ${anchors.length ? anchors.join(', ') : 'none'})` });
    }
    for (const k of ['leftOf', 'rightOf', 'near', 'on', 'around'] as const) {
      ref(o[k], ['objects', i, k]);
      if (o[k] === o.id) ctx.addIssue({ code: 'custom', path: ['objects', i, k], message: `"${o.id}" can't be placed relative to itself` });
    }
    ref(o.at, ['objects', i, 'at'], true);
    facing(o.facing, ['objects', i, 'facing']);
  });
  scene.animals.forEach((a, i) => {
    const anchors = (['at', 'near'] as const).filter(k => a[k] !== undefined);
    if (anchors.length !== 1) ctx.addIssue({ code: 'custom', path: ['animals', i], message: `"${a.id}" needs exactly one of at / near` });
    ref(a.at, ['animals', i, 'at'], true);
    ref(a.near, ['animals', i, 'near']);
    facing(a.facing, ['animals', i, 'facing']);
  });
  scene.lights.sources.forEach((s, i) => {
    const anchors = (['against', 'in', 'on'] as const).filter(k => s[k] !== undefined);
    if (s.kind === 'ceiling-panels') {
      if (anchors.length) ctx.addIssue({ code: 'custom', path: ['lights', 'sources', i], message: 'ceiling-panels take no anchor: they are spread over the whole ceiling' });
      return;
    }
    if (anchors.length !== 1) ctx.addIssue({ code: 'custom', path: ['lights', 'sources', i], message: 'a light source needs exactly one of against / in / on' });
    ref(s.in, ['lights', 'sources', i, 'in']);
    ref(s.on, ['lights', 'sources', i, 'on']);
  });
  if ([scene.hero.along, scene.hero.behind, scene.hero.from].filter(Boolean).length !== 1) {
    ctx.addIssue({ code: 'custom', path: ['hero'], message: 'hero needs exactly one of `along` (an object id: look down its length), `behind` (an object id) or `from` (a landmark or id)' });
  }
  ref(scene.hero.behind, ['hero', 'behind']);
  ref(scene.hero.along, ['hero', 'along']);
  ref(scene.hero.from, ['hero', 'from'], true);
  ref(scene.hero.lookAt, ['hero', 'lookAt'], true);
});

export type Scene = z.infer<typeof Scene>;
export type SceneObject = Scene['objects'][number];
export type SceneAnimal = Scene['animals'][number];

// ---- Resolved scene (scene.resolved.json): what build_world writes and the runtime reads. ----

export type Vec3 = [number, number, number];

export interface ResolvedObject {
  id: string;
  asset: string;
  file: string;              // models/<file>.glb, relative to the world folder
  position: Vec3;            // base centre of the footprint, y = bottom
  rotationY: number;         // radians; local +z is the object's front
  model: { scale: Vec3; rotationY: number; offset: Vec3 }; // normalises the raw .glb to metres, front +z, base centre at origin
  size: Vec3;                // normalised width (x), height (y), depth (z) in metres
  solid: boolean;            // blocks walking and counts for noOverlap
  surfaceY: number | null;   // world height of the top surface others can stand `on`
  parent: string | null;     // id of the object it stands on
  tint?: string;
  briefRef?: string;
  room: string;              // the room it's in
  parts?: Part[];            // parametric models: built in the browser from these (no file)
  mounted?: boolean;         // hangs on the wall it's against (position y is its bottom edge)
  interact?: { type: 'toggle' | 'pickup' | 'slider'; label?: string };   // the user asked for it (runtime/interact.js)
  generator?: string;        // interactive parametric pieces: rebuilt in the browser as `open` changes
  params?: Record<string, number | string>;   // with generator: the settings it was built with
}

export interface ResolvedAnimal {
  id: string;
  animal: string;
  file: string;
  clip: string;
  t: number;
  height: number;            // metres, after scale
  footprint: [number, number]; // width, depth in metres (rotates with rotationY); blocks walking
  modelRotationY: number;    // turns the raw model to face +z
  catalogSize: Vec3;         // the catalogue's real width, height, length
  sizeFromBrief: boolean;    // the brief item says it's big or small, so animalSize allows the scene's scale
  tintFloor?: number;
  position: Vec3;
  rotationY: number;
  tint?: string;
  briefRef?: string;
  room: string;
}

export interface ResolvedOpening {
  wall: Wall;
  kind: 'window' | 'door' | 'opening';
  to?: string;               // a door or opening into this room (inside a building), not to the outside
  piece?: string;            // windows: the `window` object that draws its frame and glass (the wall only has the hole)
  center: number;            // offset along the wall from its midpoint, metres
  width: number;
  bottom: number;
  height: number;
}

export interface ResolvedLight {
  kind: (typeof LIGHT_KINDS)[number];
  position: Vec3;            // ceiling-panels: the centre of the first panel; `panels` has them all
  panels?: Vec3[];
  wall?: Wall;
  host?: string;             // object id it sits in or on
  room: string;
}

export interface ResolvedCamera { position: Vec3; target: Vec3; fov: number; cutaway?: boolean }   // cutaway: ceilings hidden (building overview)

export interface ResolvedRoom {
  id: string;
  type: string;
  position: Vec3;            // centre of the floor, in world coordinates (rooms are never rotated)
  size: Vec3;                // inner width, height, depth
  walls: (typeof WALL_FINISHES)[number];
  floor: (typeof FLOOR_FINISHES)[number];
  openings: ResolvedOpening[];   // `center` is along the wall in the room's own frame
  briefRef?: string;
}

// The theme palette (packages/assets/palettes/<theme>.json), inlined so the world needs no extra file.
export interface Palette {
  theme: Theme;
  roughness: number;
  swatches: Record<string, string>;            // every model material snaps to the nearest of these
  walls: Record<(typeof WALL_FINISHES)[number], string>;
  floor: Record<(typeof FLOOR_FINISHES)[number], string>;
  ceiling: string;
  trim: string;
  door: string;
  frame: string;
}

export interface ResolvedScene {
  version: 3;
  style: { theme: Theme; palette: Palette };
  outside: string;           // what the windows look out on (the brief's `outside`): city, garden, none…
  rooms: ResolvedRoom[];      // one room, or a building's rooms (world coordinates)
  connections: { from: string; to: string; via: 'door' | 'opening'; position: Vec3; width: number; axis: 'x' | 'z' }[];   // axis: the doorway runs along x (north/south wall) or z
  objects: ResolvedObject[];
  animals: ResolvedAnimal[];
  lights: { preset: (typeof LIGHT_PRESETS)[number]; sources: ResolvedLight[] };
  cameras: Record<'spawn' | 'hero' | 'orbit-1' | 'orbit-2' | 'walk', ResolvedCamera>;
  mustShow: Record<string, string[]>;          // brief item id -> ids of the objects/animals that show it
  // the catalogue things a mustShow item names ("laptops, notepads and pens"): each needs one of these ids
  mustShowParts?: Record<string, { thing: string; ids: string[] }[]>;
  door: { position: Vec3; wall: Wall; room: string };   // the outside door the visitor comes in by
  eyeHeight: number;
}
