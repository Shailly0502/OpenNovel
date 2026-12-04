// Building kits (packages/assets/kits/<id>.json): the outside of a building, as data. A kit names ready-made
// wall, window, door, corner and roof pieces from a modular pack (assets:pull extracts and measures them), or
// generated pieces (posts and beams, a curved roof), plus the colours of what we generate for it (roofs that no
// pack piece fits, the plinth, the veranda). The compiler's shell builder (packages/compiler/shell.ts) walks the
// floor plan's outline and places them; changing the kit changes the style. Nothing in the code knows what a
// "house" or a "temple" is.
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const KITS_DIR = join(dirname(fileURLToPath(import.meta.url)), 'kits');

// Roofs: `kit` uses the pack's own roof pieces (fixed sizes, or tiles); the rest are generated from the outline.
// `hip-and-gable`: a hip roof below with a gable above (the Japanese irimoya). A kit with `roof.curved` draws its
// generated roofs with a concave sweep and upturned corners.
export const ROOF_KINDS = ['kit', 'gable', 'hip', 'hip-and-gable', 'flat'] as const;
export type RoofKind = (typeof ROOF_KINDS)[number];

// The modular packs kits draw from (assets:pull reads the zips; licence evidence in licenses/).
export const KIT_PACKS = {
  'kenney-building': {
    label: 'Kenney Building Kit', author: 'Kenney', url: 'https://kenney.nl/assets/building-kit',
    match: /^kenney_building-kit.*\.zip$/i, folder: /^Models\/GLB format\/([^/]+)\.glb$/i, evidence: 'kenney/building-kit.txt',
    bake: 'atlas' as const,
    // its walls run along z with x across; turned so they run along x (the shell builder's frame)
    turn: -90,
    // its greys are lavender (they'd snap to a blue swatch): made neutral grey, lightness kept (glass stays)
    neutral: true,
  },
  'medieval-village': {
    label: 'Quaternius Medieval Village MegaKit', author: 'Quaternius', url: 'https://quaternius.com/packs/medievalvillagemegakit.html',
    match: /^Medieval Village MegaKit.*\.zip$/i, folder: /\/glTF\/([^/]+)\.gltf$/i, evidence: 'quaternius/medieval-village-megakit.txt',
    bake: 'material' as const,
    turn: 0,
    neutral: false,
  },
} as const;
export type KitPack = keyof typeof KIT_PACKS;

export interface KitDef {
  id: string;
  name: string;
  about: string;                      // one line for the guide and build_world's notes
  pack?: KitPack;                     // where its pieces come from; none: everything generated
  module: number;                     // metres per wall piece along the wall
  // pack pieces by role (names inside the pack). Walls run along x, the outside faces +z after assets:pull.
  pieces?: {
    wall: string[];                   // plain stretches (several: picked in turn, seeded, for variety)
    window: string[];                 // with a window hole
    windowFill?: string;              // the window itself (frame and glass), set into the hole
    door: string;                     // with a door hole
    corner?: string;                  // stands at every outer corner
  };
  // generated timber frame instead of pieces: posts on the wall line every module and at the corners, a head beam
  posts?: { radius: number; colour: string; beam: { height: number; colour: string } };
  roof: {
    default: RoofKind;
    kinds: RoofKind[];                // what this kit offers
    curved?: boolean;                 // generated roofs sweep and turn up at the corners
    pitch?: number;                   // generated gable / hip: rise over half-span (default 0.6)
    overhang?: number;                // generated roofs: eaves past the walls (default 0.5)
    over?: 'walls' | 'platform';      // generated roofs cover the walls (default) or the whole platform (veranda included)
    colours: { tile: string; under: string; edge: string; gable: string; ridge?: string };
    // `kit` roofs: whole roofs of fixed sizes ([width, depth] of the walls they cover, ridge along depth) with
    // gable fronts by width; or flat-roof tiles (centre, edge, corner) laid over the outline
    sizes?: Record<string, [number, number]>;
    fronts?: Record<string, string>;
    tiles?: { center: string; side: string; corner: string };
  };
  plinth: { stone: string; deck: string; trim: string; rail?: string; posts?: boolean };   // posts: eave posts at the deck's edge
  defaults: { walls?: string; floor?: string; height?: number; plinth?: { height: number; veranda: number } };
}

let cache: Map<string, KitDef> | null = null;
export function loadKits(): Map<string, KitDef> {
  if (cache) return cache;
  cache = new Map();
  for (const f of readdirSync(KITS_DIR).filter(n => n.endsWith('.json')).sort()) {
    const k = JSON.parse(readFileSync(join(KITS_DIR, f), 'utf8')) as KitDef & { _about?: string };
    delete k._about;
    if (`${k.id}.json` !== f) throw new Error(`kits/${f}: its id is "${k.id}"; the file must be named ${k.id}.json`);
    cache.set(k.id, k);
  }
  return cache;
}

// Every pack piece a kit uses, by pack (assets:pull extracts these).
export function kitPieces(k: KitDef): string[] {
  if (!k.pack) return [];
  const p = k.pieces;
  return [...new Set([...(p?.wall ?? []), ...(p?.window ?? []), ...(p?.windowFill ? [p.windowFill] : []), ...(p ? [p.door] : []), ...(p?.corner ? [p.corner] : []),
    ...Object.keys(k.roof.sizes ?? {}), ...Object.values(k.roof.fronts ?? {}), ...(k.roof.tiles ? Object.values(k.roof.tiles) : [])])];
}

export const pieceKey = (pack: KitPack, name: string) => `${pack}/${name}`;
export const pieceFile = (pack: KitPack, name: string) => `models/kit-${pack}-${name}.glb`;
