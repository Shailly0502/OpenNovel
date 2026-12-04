// Scene graph (scene.json): what Claude writes and build_world resolves into a world.
// Either one `room`, or a `building`: several rooms joined by doors and openings, laid out by floorplan.ts, or an
// `exterior`: a limited walkable outdoor area (with natural edges and a backdrop beyond) that may hold one
// `building` (one or more rooms) whose outside comes from a building kit (packages/assets/kits/), set on a plinth
// with steps up to its doors (packages/compiler/shell.ts).
// Placement is relational (against / leftOf / rightOf / near / on / at / around / row / grid); layout.ts turns it
// into positions, room by room.
// Each object or animal may carry `briefRef`: the brief item id it shows, or a `counts` key it counts towards.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import type { Theme } from './brief.ts';
import type { Part } from '../assets/generate.ts';
import { ROOF_KINDS } from '../assets/kits.ts';

export const Wall = z.enum(['north', 'south', 'east', 'west']);
export type Wall = z.infer<typeof Wall>;

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'ids are lowercase words joined by "-", e.g. "chair-1"');
const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'colours are "#rrggbb"');
const BriefRef = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'briefRef is a brief item id or a counts key, e.g. "table" or "chairs"');

// Places in the room you can stand at or look at besides an object id. In an exterior, `entrance` is the gate in
// the edge the visitor comes in by (the same place as `door`).
export const Landmark = z.enum(['center', 'door', 'window', 'entrance']);
// `facing` takes 'center', a wall, or an object/animal id.
const Facing = z.string().min(1);

// Surface finishes; every theme palette (packages/assets/palettes/<theme>.json) gives each one a colour.
export const WALL_FINISHES = ['plain', 'accent', 'wood', 'concrete', 'shoji'] as const;
export const FLOOR_FINISHES = ['wood', 'carpet', 'tile', 'concrete', 'stone', 'tatami'] as const;
// Exteriors (docs/ARCHITECTURE.md, "Exteriors: limited worlds"): the ground of the walkable area, what visibly
// stops the visitor all the way round, what is seen beyond, and paths across the area.
export const GROUND_FINISHES = ['gravel', 'grass', 'moss', 'stone', 'dirt', 'sand'] as const;
export const EDGE_KINDS = ['garden-wall', 'hedge', 'fence', 'water', 'rocks', 'tree-line'] as const;
export const VISTAS = ['mountains', 'countryside', 'town', 'forest', 'sea'] as const;
export const PATH_SURFACES = ['stepping-stones', 'gravel', 'stone'] as const;
// Lighting presets (runtime/lighting.js): four daylight presets, evening and night.
export const LIGHT_PRESETS = ['morning', 'noon', 'overcast', 'golden-hour', 'evening', 'night'] as const;
export const LIGHT_KINDS = ['wall-lamp', 'lamp', 'candle', 'fire', 'ceiling-panels'] as const;

// Room types are free text ("kitchen", "nave", "ward"); packages/schema/room-types.json gives the known ones a
// default size [width, depth], sized from `capacity` where that makes sense. Anything else gets the default.
type ByCapacity = 'desk-grid' | { upTo: number; size: [number, number] } | { over: number; width: [number, number]; depth: number } | { sqrtArea: number; minWidth: number; depth: number; capacity: number };
const ROOM_TYPES_DATA = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'room-types.json'), 'utf8')) as { default: [number, number]; types: Record<string, { size: [number, number]; byCapacity?: ByCapacity }> };
export const KNOWN_ROOM_TYPES = Object.keys(ROOM_TYPES_DATA.types).filter(t => t !== 'yard');
// (the compiler's own room type for an exterior's walkable area: no walls, no ceiling)
export type ResolvedRoomType = string;
const RoomTypeText = z.string().regex(/^[a-z][a-z0-9-]*$/, 'a room type is lowercase words joined by "-", e.g. "kitchen" or "waiting-room"').max(40);
// Rows and columns for n desks (student-desk: 0.7 m wide, 1.05 m deep; 0.6 m aisles, 0.35 m between rows).
export function deskGrid(n: number) {
  const cols = Math.max(2, Math.ceil(Math.sqrt(n * 1.2))), rows = Math.ceil(n / cols);
  return { cols, rows, width: cols * 0.7 + (cols - 1) * 0.6, depth: rows * 1.05 + (rows - 1) * 0.35 };
}

export function defaultRoomSize(type: string, capacity?: number): [number, number] {
  const half = (n: number) => Math.ceil(n * 2) / 2;
  const t = ROOM_TYPES_DATA.types[type];
  if (!t) return ROOM_TYPES_DATA.default;
  const by = t.byCapacity;
  if (by === 'desk-grid') {
    // the desk grid plus 0.8 m side aisles, a 2 m front zone (teacher, board) and a 1.6 m back aisle; rows run
    // along the depth (z), so the board goes on the north or south wall
    const g = deskGrid(capacity ?? 25);
    return [half(g.width + 1.6), half(g.depth + 3.6)];
  }
  if (by && 'upTo' in by) return capacity && capacity <= by.upTo ? by.size : t.size;
  if (by && 'over' in by) return capacity && capacity > by.over ? [half(by.width[0] + capacity * by.width[1]), by.depth] : t.size;
  if (by && 'sqrtArea' in by) return [half(Math.max(by.minWidth, Math.sqrt((capacity ?? by.capacity) * by.sqrtArea))), by.depth];
  return t.size;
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
  // exteriors: `count` copies along a path (both sides, facing it) or an edge side; beneath a tree's canopy;
  // seeded random placement of `count` copies in an area (near the edge, the centre, anywhere, or round an object)
  along: Id.optional(),               // a path id, or north / south / east / west (the edge on that side)
  under: Id.optional(),
  scatter: z.strictObject({
    count: z.number().int().min(1).max(60),
    area: z.string().min(1).default('anywhere'),          // 'anywhere' | 'edge' | 'center' | an object id
    radius: z.number().min(0.5).max(20).optional(),       // round an object: how far out (default 3 m)
  }).optional(),
  facing: Facing.optional(),
  tint: Hex.optional(),               // accent colour for the model's main material
  briefRef: BriefRef.optional(),
  count: z.number().int().min(1).max(40).optional(),    // with around / row / along (or against, for windows): how many copies (ids become <id>-1 … <id>-n)
  spacing: z.number().min(0).max(10).optional(),         // with row: gap between copies in metres (default 0.1); with along: centre to centre (default: spread over the path)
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

const ROOF = z.enum(ROOF_KINDS);
export const MAX_LEVEL = 2;                    // up to three storeys
const BuildingRoom = z.strictObject({
  id: Id,
  type: RoomTypeText.default('room'),
  size: z.tuple([z.number().min(1.8).max(30), z.number().min(1.8).max(30)]).optional(),   // [width, depth]; default from type
  capacity: z.number().int().min(1).max(200).optional(),
  walls: z.enum(WALL_FINISHES).optional(),     // default: the building's
  floor: z.enum(FLOOR_FINISHES).optional(),
  openings: z.array(Opening).default([]),      // windows and outside doors on its outer walls
  briefRef: BriefRef.optional(),               // the room itself is a brief item ("a corridor")
  roof: ROOF.optional(),                       // exteriors: this room's roof, when not the building's (a tower's flat top)
  level: z.number().int().min(0).max(MAX_LEVEL).default(0),   // storey: 0 ground, 1 first floor, 2 second floor
});

export const Scene = z.strictObject({
  room: z.strictObject({
    size: z.tuple([z.number().min(3).max(16), z.number().min(2.4).max(6), z.number().min(3).max(16)]).optional(),
    type: RoomTypeText.optional(),             // with capacity, sets the size when size is left out
    capacity: z.number().int().min(1).max(200).optional(),
    height: z.number().min(2.4).max(6).optional(),
    walls: z.enum(WALL_FINISHES).default('plain'),
    floor: z.enum(FLOOR_FINISHES).default('wood'),
    openings: z.array(Opening).default([]),
  }).optional(),
  exterior: z.strictObject({
    walkable: z.strictObject({
      shape: z.enum(['rectangle', 'round']).default('rectangle'),
      size: z.tuple([z.number().min(8).max(60), z.number().min(8).max(60)]),   // [width, depth] in metres
    }),
    ground: z.enum(GROUND_FINISHES).default('grass'),
    edge: z.strictObject({
      kind: z.enum(EDGE_KINDS),
      entrance: Wall.default('south'),                      // the side with the gate the visitor comes in by
    }),
    vista: z.enum(VISTAS).default('mountains'),
    paths: z.array(z.strictObject({
      id: Id,
      from: z.string().min(1).default('entrance'),          // 'entrance', 'center', an object id, or the room id
      to: z.string().min(1),
      width: z.number().min(0.6).max(4).default(1.5),
      surface: z.enum(PATH_SURFACES).default('gravel'),
    })).default([]),
  }).optional(),
  building: z.strictObject({
    height: z.number().min(2.4).max(6).optional(),     // ceiling height of every room (default 3.0, or the kit's)
    walls: z.enum(WALL_FINISHES).optional(),           // default plain (or the kit's)
    floor: z.enum(FLOOR_FINISHES).optional(),          // default wood (or the kit's)
    // exteriors: the building standing in the walkable area. `id` names it (hero.lookAt, paths, `on`); its outside
    // comes from `kit`; `roof` and `plinth` override the kit's; `at` is where it stands.
    id: Id.optional(),
    kit: z.string().min(1).optional(),
    roof: ROOF.optional(),
    plinth: z.strictObject({
      height: z.number().min(0.1).max(1.5).optional(),    // floor height above the ground; steps lead up to each door
      veranda: z.number().min(0).max(3).optional(),       // deck width round the walls
    }).optional(),
    at: z.enum(['north', 'south', 'east', 'west', 'center']).default('north'),
    briefRef: BriefRef.optional(),                        // the building itself is a brief item ("the main hall")
    rooms: z.array(BuildingRoom).min(1).max(12),
    // a connection is a plain doorway by default; `door` hangs a generated hinged door in it (briefRef / interact
    // directly on the connection mean the same)
    connections: z.array(z.strictObject({
      // `stairs` joins rooms on neighbouring levels: the flight stands in the lower room, under a hole in the upper's floor
      from: Id, to: Id, via: z.enum(['door', 'opening', 'stairs']).default('door'),
      door: z.strictObject({
        style: z.enum(['plain', 'glass']).optional(),
        briefRef: BriefRef.optional(),
        interact: z.strictObject({ type: z.enum(['toggle', 'pickup', 'slider']), label: z.string().min(2).max(30).optional() }).optional(),
        open: z.number().min(0).max(1).optional(),
      }).optional(),
      briefRef: BriefRef.optional(),
      interact: z.strictObject({ type: z.enum(['toggle', 'pickup', 'slider']), label: z.string().min(2).max(30).optional() }).optional(),
    })).default([]),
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
  const ext = scene.exterior, b = scene.building;
  if (ext) {
    if (scene.room) ctx.addIssue({ code: 'custom', path: ['room'], message: 'a building in an exterior goes in `building` (its rooms, a `kit` for its outside, an `id`), not `room`; see get_guide("exterior-layout")' });
    if (b && !b.id) ctx.addIssue({ code: 'custom', path: ['building', 'id'], message: 'a building in an exterior needs an `id` (e.g. "hall" or "house"): hero.lookAt, paths and `on` name it' });
    if (b && !b.kit) ctx.addIssue({ code: 'custom', path: ['building', 'kit'], message: 'a building in an exterior needs a `kit` for its outside (get_guide("exterior-layout") lists them; "plain" fits any style)' });
    if (b && b.rooms.length > 1 && !b.connections.length) ctx.addIssue({ code: 'custom', path: ['building', 'connections'], message: 'rooms of one building connect: add connections' });
  } else {
    if (!scene.room === !b) ctx.addIssue({ code: 'custom', path: [], message: 'give exactly one of `room` (one room), `building` (several connected rooms) or `exterior` (an outdoor area)' });
    if (b && b.rooms.length < 2) ctx.addIssue({ code: 'custom', path: ['building', 'rooms'], message: 'a building has 2 or more rooms (one room: use `room`)' });
    if (b && !b.connections.length) ctx.addIssue({ code: 'custom', path: ['building', 'connections'], message: 'connect the rooms: add connections' });
    for (const k of ['id', 'kit', 'roof', 'plinth', 'briefRef'] as const) if (b?.[k] !== undefined) ctx.addIssue({ code: 'custom', path: ['building', k], message: `${k} is for a building standing in an exterior (whose outside shows)` });
    for (const [i, r] of (b?.rooms ?? []).entries()) if (r.roof) ctx.addIssue({ code: 'custom', path: ['building', 'rooms', i, 'roof'], message: 'roof is for a building standing in an exterior' });
  }
  if (scene.room && !scene.room.size && !scene.room.type) ctx.addIssue({ code: 'custom', path: ['room'], message: 'give the room a size [width, height, depth], or a type (and capacity) to size it' });
  const roomIds = new Set((b?.rooms ?? []).map(r => r.id));
  if (b?.id && roomIds.has(b.id)) ctx.addIssue({ code: 'custom', path: ['building', 'id'], message: `the building and its rooms need different ids ("${b.id}")` });
  const pathIds = new Set((ext?.paths ?? []).map(p => p.id));
  if (ext && pathIds.size !== ext.paths.length) ctx.addIssue({ code: 'custom', path: ['exterior', 'paths'], message: 'path ids must be different' });
  if (scene.building) {
    if (roomIds.size !== scene.building.rooms.length) ctx.addIssue({ code: 'custom', path: ['building', 'rooms'], message: 'room ids must be different' });
    scene.building.connections.forEach((c, i) => {
      for (const k of ['from', 'to'] as const) if (!roomIds.has(c[k])) ctx.addIssue({ code: 'custom', path: ['building', 'connections', i, k], message: `"${c[k]}" is not a room id` });
      if (c.from === c.to) ctx.addIssue({ code: 'custom', path: ['building', 'connections', i], message: 'a room cannot connect to itself' });
      if ((c.door || c.briefRef || c.interact) && c.via === 'opening') ctx.addIssue({ code: 'custom', path: ['building', 'connections', i], message: 'a door hangs in a doorway: use via "door" (an opening has no door)' });
      const lf = scene.building!.rooms.find(r => r.id === c.from)?.level ?? 0, lt = scene.building!.rooms.find(r => r.id === c.to)?.level ?? 0;
      if (c.via === 'stairs') {
        if (Math.abs(lf - lt) !== 1) ctx.addIssue({ code: 'custom', path: ['building', 'connections', i], message: `stairs join rooms one level apart ("${c.from}" is on level ${lf}, "${c.to}" on level ${lt})` });
        if (c.door || c.briefRef || c.interact) ctx.addIssue({ code: 'custom', path: ['building', 'connections', i], message: 'stairs have no door' });
      } else if (lf !== lt) ctx.addIssue({ code: 'custom', path: ['building', 'connections', i, 'via'], message: `"${c.from}" (level ${lf}) and "${c.to}" (level ${lt}) are on different levels: join them with via "stairs"` });
    });
    scene.building.rooms.forEach((r, i) => {
      if (r.level > 0 && r.openings.some(o => o.kind === 'door' && !o.to)) ctx.addIssue({ code: 'custom', path: ['building', 'rooms', i, 'openings'], message: `"${r.id}" is on level ${r.level}: outside doors go on level 0 (the visitor walks in at the ground)` });
    });
    for (let lv = 1; lv <= MAX_LEVEL; lv++) {
      if (scene.building.rooms.some(r => r.level === lv) && !scene.building.rooms.some(r => r.level === lv - 1)) ctx.addIssue({ code: 'custom', path: ['building', 'rooms'], message: `there are rooms on level ${lv} but none on level ${lv - 1}: upper floors stand on the one below` });
    }
    if ((!ext || scene.building.rooms.length > 1) && !scene.building.rooms.some(r => r.level === 0 && r.openings.some(o => o.kind === 'door' && !o.to))) {
      ctx.addIssue({ code: 'custom', path: ['building', 'rooms'], message: 'one room needs an outside door (openings: [{ "wall": …, "kind": "door" }]): the visitor enters through it' });
    }
    const inRoom = (r: string | undefined, path: (string | number)[]) => {
      if (!r && !ext) ctx.addIssue({ code: 'custom', path, message: 'in a building every object and animal needs `room`' });
      else if (!r) return;                       // an exterior: things without a room stand outside
      else if (!roomIds.has(r)) ctx.addIssue({ code: 'custom', path, message: `"${r}" is not a room id` });
    };
    scene.objects.forEach((o, i) => inRoom(o.room, ['objects', i, 'room']));
    scene.animals.forEach((a, i) => inRoom(a.room, ['animals', i, 'room']));
    if (scene.hero.room && !roomIds.has(scene.hero.room)) ctx.addIssue({ code: 'custom', path: ['hero', 'room'], message: `"${scene.hero.room}" is not a room id` });
  } else if (ext) {
    const none = (r: string | undefined, path: (string | number)[]) => { if (r) ctx.addIssue({ code: 'custom', path, message: 'this exterior has no building; leave room out' }); };
    scene.objects.forEach((o, i) => none(o.room, ['objects', i, 'room']));
    scene.animals.forEach((a, i) => none(a.room, ['animals', i, 'room']));
    if (scene.hero.room) none(scene.hero.room, ['hero', 'room']);
  } else {
    scene.objects.forEach((o, i) => { if (o.room) ctx.addIssue({ code: 'custom', path: ['objects', i, 'room'], message: '`room` is only for buildings and the room of an exterior' }); });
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
  const copyCount = new Map(scene.objects.filter(o => o.around || o.row || o.grid || o.along || o.scatter || (o.against && o.count) || onCopies(o))
    .map(o => [o.id, o.grid ? Infinity : o.scatter ? o.scatter.count : o.count ?? (Array.isArray(o.seats) ? o.seats.length : Infinity)]));
  const isCopy = (id: string) => { const m = /^(.+)-(\d+)$/.exec(id); return !!m && copyCount.has(m[1]) && +m[2] >= 1 && +m[2] <= copyCount.get(m[1])!; };
  const ref = (id: string | undefined, path: (string | number)[], allowLandmark = false) => {
    if (id === undefined) return;
    if (allowLandmark && (Landmark.options as readonly string[]).includes(id)) return;
    if (allowLandmark && ext && (pathIds.has(id) || id === b?.id || roomIds.has(id))) return;   // exteriors: a path, the building or one of its rooms
    if (!ids.has(id) && !isCopy(id)) ctx.addIssue({ code: 'custom', path, message: `"${id}" is not an object or animal id in this scene` });
  };
  const facing = (f: string | undefined, path: (string | number)[]) => {
    if (f === undefined || f === 'center' || (Wall.options as readonly string[]).includes(f)) return;
    ref(f, path, true);
  };

  // copies made by around / row are named <id>-1 … <id>-n; nothing may point at the base id
  const copied = new Set(scene.objects.filter(o => o.around || o.row || o.grid || o.along || o.scatter || onCopies(o)).map(o => o.id));
  scene.objects.forEach(o => { if (o.count && o.around === undefined && o.row === undefined && o.against === undefined && o.on === undefined && o.along === undefined) ctx.addIssue({ code: 'custom', path: ['objects', scene.objects.indexOf(o), 'count'], message: `"${o.id}": count only goes with around, row, along or on (or against, for windows)` }); });
  scene.objects.forEach((o, i) => {
    if (o.arrangement && !o.on) ctx.addIssue({ code: 'custom', path: ['objects', i, 'arrangement'], message: `"${o.id}": arrangement only goes with on` });
    if (o.anchor && o.arrangement !== 'cluster') ctx.addIssue({ code: 'custom', path: ['objects', i, 'anchor'], message: `"${o.id}": anchor only goes with arrangement "cluster"` });
    if (Array.isArray(o.seats) && o.arrangement !== 'atSeats') ctx.addIssue({ code: 'custom', path: ['objects', i, 'seats'], message: `"${o.id}": a list of seats only goes with arrangement "atSeats" (a table takes seats: <number>)` });
  });
  scene.objects.forEach((o, i) => {
    if (o.row !== undefined && !o.count) ctx.addIssue({ code: 'custom', path: ['objects', i, 'count'], message: `"${o.id}": a row needs count` });
    if (o.spacing !== undefined && o.row === undefined && o.along === undefined) ctx.addIssue({ code: 'custom', path: ['objects', i, 'spacing'], message: `"${o.id}": spacing only goes with row or along` });
    if (o.along !== undefined && !o.count) ctx.addIssue({ code: 'custom', path: ['objects', i, 'count'], message: `"${o.id}": along needs count` });
    if ((o.along || o.under || o.scatter) && !ext) ctx.addIssue({ code: 'custom', path: ['objects', i], message: `"${o.id}": along, under and scatter are for exteriors (outdoor areas)` });
    if ((o.along || o.under || o.scatter) && o.room) ctx.addIssue({ code: 'custom', path: ['objects', i], message: `"${o.id}": along, under and scatter place things outside; leave room out` });
    if (o.along !== undefined && !pathIds.has(o.along) && !(Wall.options as readonly string[]).includes(o.along)) ctx.addIssue({ code: 'custom', path: ['objects', i, 'along'], message: `"${o.along}" is not a path id (${[...pathIds].join(', ') || 'no paths'}) or an edge side (north, south, east, west)` });
    if (o.scatter && !['anywhere', 'edge', 'center'].includes(o.scatter.area)) ref(o.scatter.area, ['objects', i, 'scatter', 'area']);
    if (o.scatter?.radius !== undefined && ['anywhere', 'edge', 'center'].includes(o.scatter.area)) ctx.addIssue({ code: 'custom', path: ['objects', i, 'scatter', 'radius'], message: 'radius goes with an object as the area' });
    for (const k of ['leftOf', 'rightOf', 'near', 'on', 'at', 'around', 'under', 'facing'] as const) {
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
  for (const [i, p] of (ext?.paths ?? []).entries()) {
    for (const k of ['from', 'to'] as const) {
      const v = p[k];
      if (v === 'entrance' || v === 'center' || v === b?.id || roomIds.has(v)) continue;
      if (!ids.has(v) && !isCopy(v)) ctx.addIssue({ code: 'custom', path: ['exterior', 'paths', i, k], message: `"${v}" is not "entrance", "center", the building or room id, or an object id` });
    }
  }
  // (a one-room building in an exterior gets its door on the side facing the yard when none is given)
  if (scene.room && !ext && !scene.room.openings.some(o => o.kind === 'door')) {
    ctx.addIssue({ code: 'custom', path: ['room', 'openings'], message: 'the room needs a door (the visitor enters through it)' });
  }
  scene.objects.forEach((o, i) => {
    const anchors = (['grid', 'around', 'row', 'against', 'leftOf', 'rightOf', 'near', 'on', 'at', 'along', 'under', 'scatter'] as const).filter(k => o[k] !== undefined);
    if (anchors.length !== 1) {
      ctx.addIssue({ code: 'custom', path: ['objects', i], message: `"${o.id}" needs exactly one of grid / around / row / against / leftOf / rightOf / near / on / at${ext ? ' / along / under / scatter' : ''} (has ${anchors.length ? anchors.join(', ') : 'none'})` });
    }
    // exteriors: on a building (or one of its rooms) stands on its roof
    const onRoof = !!ext && !!o.on && (o.on === b?.id || roomIds.has(o.on));
    if (onRoof && o.room) ctx.addIssue({ code: 'custom', path: ['objects', i, 'room'], message: `"${o.id}" stands on the roof (on: "${o.on}"): leave room out` });
    for (const k of ['leftOf', 'rightOf', 'near', 'on', 'around', 'under'] as const) {
      if (k === 'on' && onRoof) continue;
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
  footprint?: [number, number];   // the solid footprint when smaller than the model (a tree's trunk), width × depth
  structure?: boolean;       // architecture drawn as a model (a building's outside): not furniture, so grounded,
                             // noOverlap, heroClearance and hotspots leave it out; its footprint is in the exterior
  // kit pieces (a building's walls and roof from a modular pack), each a model placed in this object's frame
  pieces?: { file: string; position: Vec3; rotationY: number; scale: Vec3 }[];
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

export interface ResolvedCamera { position: Vec3; target: Vec3; fov: number; cutaway?: boolean; clipY?: number }   // cutaway: ceilings hidden (building overview); clipY: everything above cut away (one storey of several)

export interface ResolvedRoom {
  id: string;
  type: string;
  outdoor?: boolean;         // an exterior's walkable area: no walls or ceiling; the edge is drawn by terrain.js
  shape?: 'rectangle' | 'round';   // outdoor: round is the ellipse inside size
  position: Vec3;            // centre of the floor, in world coordinates (rooms are never rotated)
  size: Vec3;                // inner width, height, depth
  walls: (typeof WALL_FINISHES)[number];
  floor: (typeof FLOOR_FINISHES)[number] | (typeof GROUND_FINISHES)[number];
  openings: ResolvedOpening[];   // `center` is along the wall in the room's own frame
  briefRef?: string;
  level?: number;            // storey (0, the ground, when left out); position[1] is its floor height
}

// Stairs between storeys: the flight stands in `lower`, under a hole (`box`) in `upper`'s floor. `parts` are what you
// walk on, in climbing order: flights rise from y0 to y1 heading `dir`, landings are flat (dir null). `foot` and `top`
// are the floor kept clear where you step on and off; `entry` / `exit` the box's sides you step on and off at.
export interface ResolvedStair {
  id: string; lower: string; upper: string; kind: 'straight' | 'dog-leg';
  box: ResolvedRect; parts: (ResolvedRect & { y0: number; y1: number; dir: Wall | null })[];
  foot: ResolvedRect; top: ResolvedRect; entry: Wall; exit: Wall; wall: Wall;
  risers: number; rise: number; going: number; width: number; y0: number; y1: number;
}

// An exterior (scene.json `exterior`), resolved: world coordinates, the yard centred on the origin.
export interface ResolvedRect { x: number; z: number; w: number; d: number }       // axis-aligned, centre and size
export interface ResolvedExterior {
  ground: (typeof GROUND_FINISHES)[number];
  shape: 'rectangle' | 'round';
  size: [number, number];                       // the walkable area [width, depth]
  edge: { kind: (typeof EDGE_KINDS)[number]; entrance: Wall; gate: { center: number; width: number } };   // gate: along the entrance side
  vista: (typeof VISTAS)[number];
  paths: { id: string; points: [number, number][]; width: number; surface: (typeof PATH_SURFACES)[number] }[];
  // raised decks you walk on (a building's plinth and veranda: `room` is the building's id), less its solid wall
  // bands (`walls`), the steps up to them (`dir` is the way up), and doorways through a room's wall (the strip
  // you walk through)
  platforms: (ResolvedRect & { y: number; room: string; walls: ResolvedRect[] })[];
  steps: (ResolvedRect & { y0: number; y1: number; dir: Wall })[];
  passages: (ResolvedRect & { room: string; axis?: 'x' | 'z' })[];
}

// The theme palette (packages/assets/palettes/<theme>.json), inlined so the world needs no extra file.
export interface Palette {
  theme: Theme;
  roughness: number;
  swatches: Record<string, string>;            // every model material snaps to the nearest of these
  walls: Record<(typeof WALL_FINISHES)[number], string>;
  floor: Record<(typeof FLOOR_FINISHES)[number], string>;
  ground?: Partial<Record<(typeof GROUND_FINISHES)[number], string>>;   // exteriors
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
  stairs?: ResolvedStair[];
  objects: ResolvedObject[];
  animals: ResolvedAnimal[];
  lights: { preset: (typeof LIGHT_PRESETS)[number]; sources: ResolvedLight[] };
  cameras: Record<'spawn' | 'hero' | 'orbit-1' | 'orbit-2' | 'walk', ResolvedCamera> & { inside?: ResolvedCamera; 'floor-1'?: ResolvedCamera; 'floor-2'?: ResolvedCamera };   // inside: an exterior's hall, seen from its doorway; floor-N: the upper storeys' cutaways
  mustShow: Record<string, string[]>;          // brief item id -> ids of the objects/animals that show it
  // the catalogue things a mustShow item names ("laptops, notepads and pens"): each needs one of these ids
  mustShowParts?: Record<string, { thing: string; ids: string[] }[]>;
  door: { position: Vec3; wall: Wall; room: string };   // the outside door the visitor comes in by (an exterior's gate)
  eyeHeight: number;
  exterior?: ResolvedExterior;
}
