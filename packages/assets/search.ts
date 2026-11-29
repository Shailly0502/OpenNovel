// Asset catalogue: types, loading, the compact menu (list_assets), search (search_assets) and closest-name
// suggestions (build_world errors).
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export type Category = 'seating' | 'table' | 'storage' | 'bed' | 'lighting' | 'decor' | 'rug' | 'fireplace' | 'character' | 'animal';

export interface CatalogAsset {
  name: string;
  category: Category;
  aliases: string[];                  // words a book might use ("writing desk", "bureau")
  file: string;                       // models/<name>.glb, relative to packages/assets
  source: string;
  sourceFile: string;
  sourceUrl: string;
  author: string;
  licence: string;
  tags: string[];
  solid: boolean;
  surface: boolean;
  triangles: number;
  materials: string[];                // material names, kept so scene tints can recolour them
  model: { scale: [number, number, number]; rotationY: number; offset: [number, number, number] }; // per-axis scale to metres
  size: [number, number, number];     // metres after normalisation: width x, height y, depth z (front is +z)
  anchors?: Record<string, [number, number, number]>;
}

export interface CatalogBody {
  name: string;
  category: 'character' | 'animal';
  file: string;
  source: string;
  sourceFile: string;
  sourceUrl: string;
  author: string;
  licence: string;
  clips: string[];
  meshes: string[];
  triangles: number;
  height: number;                     // metres, before a scene's "scale"
  slim: [number, number, number];     // non-uniform scale applied to the frozen body (thinner, same height)
  footprint: [number, number];        // width, depth in metres after slimming
  species: 'human' | 'animal';
  aliases?: string[];                 // animals: words a book might use (dog: hound, terrier, mastiff…)
  size?: [number, number, number];    // animals: real width, height, length in metres (front is +z)
  rotationY?: number;                 // animals: turns the raw model to face +z (humans are turned by their arms)
  licenceEvidence?: string;           // where the CC0 licence is stated
  ageGroups?: Partial<Record<AgeGroup, { height: number; proportions?: Proportions }>>; // humans: per age group
  parts: BodyParts;                   // what each tint key (body, head, arms, legs) recolours
  bones?: Record<string, string>;     // canonical bone name -> this rig's bone name, when they differ
  proportions?: Proportions;          // bone scaling applied after the pose is frozen
  tintFloor?: number;                 // minimum HSL lightness for tints (faceless one-colour figures)
}

export type AgeGroup = 'child' | 'teen' | 'adult';
export type BodyParts =Partial<Record<'body' | 'head' | 'arms' | 'legs', { meshes?: string; materials?: string }>>;
export type Proportions = Record<string, { uniform?: number; length?: number; width?: number }>;

export interface Catalog {
  version: 1;
  generatedAt: string;
  kenney: boolean;
  assets: CatalogAsset[];
  bodies: CatalogBody[];
}

export const ASSETS_DIR = dirname(fileURLToPath(import.meta.url));

export function loadCatalog(path = join(ASSETS_DIR, 'catalog.json')): Catalog {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`No asset catalogue at ${path}. Run \`npm run assets:pull\` first.`);
  }
  return JSON.parse(text) as Catalog;
}

function levenshtein(a: string, b: string): number {
  const dp = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[b.length];
}

const words = (t: string) => t.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
// every word an asset answers to: its name, aliases and tags
const vocabulary = (a: CatalogAsset) => [...new Set([a.name, ...a.name.split('-'), ...a.aliases, ...a.aliases.flatMap(words), ...a.tags])];
// a query word matches a vocabulary word exactly (3), inside it (2) or with one typo for longer words (1)
const wordScore = (w: string, vocab: string[]) =>
  vocab.some(v => v === w) ? 3 : vocab.some(v => v.includes(w) || (w.length > 3 && w.includes(v) && v.length > 3)) ? 2
    : w.length > 4 && vocab.some(v => Math.abs(v.length - w.length) <= 1 && levenshtein(v, w) <= 1) ? 1 : 0;

// Closest catalogue names to an unknown one: shared words, aliases and tags first, then edit distance.
export function closestAssets(catalog: Catalog, name: string, limit = 3): string[] {
  const q = words(name);
  return catalog.assets
    .map(a => ({ name: a.name, score: q.reduce((s, w) => s + wordScore(w, vocabulary(a)), 0) * 10 - levenshtein(name.toLowerCase(), a.name) }))
    .sort((x, y) => y.score - x.score)
    .slice(0, limit)
    .map(x => x.name);
}

// search_assets: models matching by name, alias or tag (typo-tolerant).
export function searchAssets(catalog: Catalog, query: string, limit = 8) {
  const q = words(query);
  return catalog.assets
    .map(a => ({ a, score: q.reduce((s, w) => s + wordScore(w, vocabulary(a)), 0) }))
    .filter(x => x.score > 0)
    .sort((x, y) => y.score - x.score || x.a.name.localeCompare(y.a.name))
    .slice(0, limit)
    .map(({ a }) => ({ name: a.name, category: a.category, size: a.size, aliases: a.aliases, surface: a.surface, solid: a.solid, licence: a.licence }));
}

// list_assets: the whole catalogue as one compact line per model, so Claude can plan a room in one call.
export function listAssets(catalog: Catalog, category?: Category): string {
  const line = (name: string, cat: string, size: string, aliases: string[]) => `${name} | ${cat} | ${size} | ${aliases.slice(0, 4).join(', ')}`;
  const assets = catalog.assets.filter(a => !category || a.category === category)
    .map(a => line(a.name, a.category, `${a.size.map(v => v.toFixed(2)).join('×')} m`, a.aliases));
  const bodies = catalog.bodies.filter(b => !category || b.category === category)
    .map(b => line(b.name, b.category, b.category === 'animal' ? `${b.height.toFixed(2)} m tall` : 'adult 1.75 m, teen 1.6 m, child 1.25 m', b.aliases ?? ['body for any person']));
  return ['name | category | size (w×h×d) | aliases', ...assets, ...bodies].join('\n');
}
