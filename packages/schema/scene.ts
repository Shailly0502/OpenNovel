// Scene graph (scene.json): what the agent writes and build_world resolves into a world.
// Placement is relational (against / leftOf / rightOf / near / on / at); layout.ts turns it into positions.
import { z } from 'zod';

export const Wall = z.enum(['north', 'south', 'east', 'west']);
export type Wall = z.infer<typeof Wall>;

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'ids are lowercase words joined by "-", e.g. "armchair-holmes"');
const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'colours are "#rrggbb"');
const CanonRef = z.string().regex(/^(props|characters)\.[a-z0-9-]+$/, 'canonRef looks like "props.letter" or "characters.king"');

// Places in the room you can stand at or look at besides an object id.
export const Landmark = z.enum(['center', 'door', 'window']);
// `facing` takes 'center', a wall, or an object/character id.
const Facing = z.string().min(1);

export const WALL_PRESETS = ['wallpaper-dark-green', 'wallpaper-red', 'wallpaper-cream', 'panelled-oak', 'plaster-white'] as const;
export const FLOOR_PRESETS = ['boards', 'dark-boards', 'flagstone', 'carpet-red'] as const;
export const LIGHT_PRESETS = ['gaslit-night', 'candlelit', 'overcast-day'] as const;
export const LIGHT_KINDS = ['gas-lamp', 'fire', 'candle', 'oil-lamp'] as const;
export const AGE_GROUPS = ['child', 'teen', 'adult'] as const;
// characterHeight limits per age group (metres, in the world) and the headRatio guard
export const AGE_LIMITS = {
  child: { height: [1.0, 1.45], headRatio: 0.42 },
  teen: { height: [1.45, 1.75], headRatio: 0.36 },
  adult: { height: [1.55, 1.95], headRatio: 0.36 },
} as const;
export const ACCESSORIES = ['mask', 'hat', 'cloak', 'coat', 'cane', 'book', 'letter', 'glasses'] as const;

const SceneObject = z.strictObject({
  id: Id,
  asset: z.string().min(1),
  // Exactly one anchor:
  against: Wall.optional(),           // back flush to that wall
  leftOf: Id.optional(),              // beside an object, on its left as seen from in front of it
  rightOf: Id.optional(),
  near: Id.optional(),                // next to an object, whichever side is free
  on: Id.optional(),                  // on top of an object's surface
  at: z.union([Landmark, Id]).optional(),
  facing: Facing.optional(),
  tint: Hex.optional(),
  canonRef: CanonRef.optional(),
});

const SceneCharacter = z.strictObject({
  id: Id,
  body: z.string().min(1),           // a catalogue body: a person (knight, mage…) or an animal (dog, horse…)
  clip: z.string().min(1),
  t: z.number().min(0).max(1).default(0.4),
  // multiplies the body's real height; build_world checks people stay inside their age group's heights,
  // and animals within ±30% of their catalogue size unless the canon says they're big or small
  scale: z.number().min(0.3).max(3).default(1),
  ageGroup: z.enum(AGE_GROUPS).optional(),  // people only; default adult
  tints: z.record(z.string().min(1), Hex).default({}),
  accessories: z.array(z.enum(ACCESSORIES)).default([]),
  ghost: z.boolean().optional(),      // a pale, semi-transparent figure (Marley's ghost)
  at: z.union([Landmark, Id]),
  facing: Facing.optional(),
  canonRef: CanonRef.optional(),
});

const LightSource = z.strictObject({
  kind: z.enum(LIGHT_KINDS),
  against: Wall.optional(),           // wall-mounted (gas-lamp sconce)
  in: Id.optional(),                  // inside an object (fire in fireplace)
  on: Id.optional(),                  // standing on an object (candle, oil-lamp)
});

export const Scene = z.strictObject({
  room: z.strictObject({
    size: z.tuple([z.number().min(3).max(12), z.number().min(2.4).max(5), z.number().min(3).max(12)]),
    walls: z.enum(WALL_PRESETS),
    floor: z.enum(FLOOR_PRESETS),
    openings: z.array(z.strictObject({
      wall: Wall,
      kind: z.enum(['window', 'door']),
      count: z.number().int().min(1).max(4).default(1),
    })).default([]),
  }),
  objects: z.array(SceneObject),
  characters: z.array(SceneCharacter).default([]),
  lights: z.strictObject({
    preset: z.enum(LIGHT_PRESETS),
    sources: z.array(LightSource).default([]),
  }),
  hero: z.strictObject({
    behind: Id.optional(),
    from: z.union([Landmark, Id]).optional(),
    lookAt: z.union([Landmark, Id]),
    fov: z.number().min(30).max(80).default(60),
  }),
}).superRefine((scene, ctx) => {
  const ids = new Set<string>();
  const add = (id: string, path: (string | number)[]) => {
    if (ids.has(id)) ctx.addIssue({ code: 'custom', path, message: `duplicate id "${id}"` });
    ids.add(id);
  };
  scene.objects.forEach((o, i) => add(o.id, ['objects', i, 'id']));
  scene.characters.forEach((c, i) => add(c.id, ['characters', i, 'id']));

  const ref = (id: string | undefined, path: (string | number)[], allowLandmark = false) => {
    if (id === undefined) return;
    if (allowLandmark && (Landmark.options as readonly string[]).includes(id)) return;
    if (!ids.has(id)) ctx.addIssue({ code: 'custom', path, message: `"${id}" is not an object or character id in this scene` });
  };
  const facing = (f: string | undefined, path: (string | number)[]) => {
    if (f === undefined || f === 'center' || (Wall.options as readonly string[]).includes(f)) return;
    ref(f, path, true);
  };

  if (!scene.room.openings.some(o => o.kind === 'door')) {
    ctx.addIssue({ code: 'custom', path: ['room', 'openings'], message: 'the room needs a door (the reader enters through it)' });
  }
  scene.objects.forEach((o, i) => {
    const anchors = (['against', 'leftOf', 'rightOf', 'near', 'on', 'at'] as const).filter(k => o[k] !== undefined);
    if (anchors.length !== 1) {
      ctx.addIssue({ code: 'custom', path: ['objects', i], message: `"${o.id}" needs exactly one of against / leftOf / rightOf / near / on / at (has ${anchors.length ? anchors.join(', ') : 'none'})` });
    }
    for (const k of ['leftOf', 'rightOf', 'near', 'on'] as const) {
      ref(o[k], ['objects', i, k]);
      if (o[k] === o.id) ctx.addIssue({ code: 'custom', path: ['objects', i, k], message: `"${o.id}" can't be placed relative to itself` });
    }
    ref(o.at, ['objects', i, 'at'], true);
    facing(o.facing, ['objects', i, 'facing']);
  });
  scene.characters.forEach((c, i) => {
    ref(c.at, ['characters', i, 'at'], true);
    facing(c.facing, ['characters', i, 'facing']);
  });
  scene.lights.sources.forEach((s, i) => {
    const anchors = (['against', 'in', 'on'] as const).filter(k => s[k] !== undefined);
    if (anchors.length !== 1) ctx.addIssue({ code: 'custom', path: ['lights', 'sources', i], message: 'a light source needs exactly one of against / in / on' });
    ref(s.in, ['lights', 'sources', i, 'in']);
    ref(s.on, ['lights', 'sources', i, 'on']);
  });
  if (!scene.hero.behind && !scene.hero.from) {
    ctx.addIssue({ code: 'custom', path: ['hero'], message: 'hero needs `behind` (an object id) or `from` (a landmark or id)' });
  }
  ref(scene.hero.behind, ['hero', 'behind']);
  ref(scene.hero.from, ['hero', 'from'], true);
  ref(scene.hero.lookAt, ['hero', 'lookAt'], true);
});

export type Scene = z.infer<typeof Scene>;
export type SceneObject = Scene['objects'][number];
export type SceneCharacter = Scene['characters'][number];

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
  canonRef?: string;
}

export interface ResolvedCharacter {
  id: string;
  body: string;
  file: string;
  clip: string;
  t: number;
  height: number;            // metres, after scale
  slim: Vec3;                // non-uniform body scale (width, height, depth)
  footprint: [number, number]; // width, depth in metres (rotates with rotationY); blocks walking
  species: 'human' | 'animal';
  ageGroup?: 'child' | 'teen' | 'adult';
  heightRange?: [number, number]; // people: characterHeight limits for their age group
  headRatioMax?: number;          // people: headRatio guard for their age group
  modelRotationY?: number;   // animals: turns the raw model to face +z
  catalogSize?: Vec3;        // animals: the catalogue's real width, height, length
  sizeFromCanon?: boolean;   // animals: the canon gives a size, so animalSize allows the scene's scale
  parts: Partial<Record<'body' | 'head' | 'arms' | 'legs', { meshes?: string; materials?: string }>>;
  bones?: Record<string, string>;  // canonical -> rig bone names
  proportions?: Record<string, { uniform?: number; length?: number; width?: number }> | null;
  tintFloor?: number;
  ghost?: boolean;
  position: Vec3;
  rotationY: number;
  tints: Record<string, string>;
  accessories: string[];
  canonRef?: string;
}

export interface ResolvedOpening {
  wall: Wall;
  kind: 'window' | 'door';
  center: number;            // offset along the wall from its midpoint, metres
  width: number;
  bottom: number;
  height: number;
}

export interface ResolvedLight {
  kind: (typeof LIGHT_KINDS)[number];
  position: Vec3;
  wall?: Wall;
  host?: string;             // object id it sits in or on
}

export interface ResolvedCamera { position: Vec3; target: Vec3; fov: number }

export interface ResolvedScene {
  version: 1;
  room: { size: Vec3; walls: string; floor: string; openings: ResolvedOpening[] };
  objects: ResolvedObject[];
  characters: ResolvedCharacter[];
  lights: { preset: string; sources: ResolvedLight[] };
  cameras: Record<'spawn' | 'hero' | 'orbit-1' | 'orbit-2' | 'walk', ResolvedCamera>;
  door: { position: Vec3; wall: Wall };
  eyeHeight: number;
}
