// Asset catalogue: types, loading, the compact menu (list_assets), search (search_assets) and closest-name
// suggestions (build_world errors). Catalogue models carry theme tags; animals fit every theme.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Theme } from '../schema/brief.ts';

export type Category = 'seating' | 'table' | 'storage' | 'bed' | 'lighting' | 'decor' | 'rug' | 'fireplace' | 'fixture' | 'nature' | 'animal';

export interface CatalogAsset {
  name: string;
  category: Category;
  themes: Theme[];                    // which theme palettes offer it; 'generic' means every theme
  aliases: string[];                  // other words people use ("writing desk", "bureau")
  file: string;                       // models/<name>.glb, relative to packages/assets
  source: string;
  sourceFile: string;
  sourceUrl: string;
  author: string;
  licence: string;
  licenceEvidence?: string;           // where the CC0 licence is stated
  tags: string[];                     // 'stylized-toy' hides a model from list_assets and search_assets
  solid: boolean;
  surface: boolean;
  surfaceHeight?: number;             // where things `on` it rest, when lower than its top (a counter's raised back lip)
  triangles: number;
  materials: string[];                // material names
  colours?: string[];                 // their base colours (sRGB hex), same order
  model: { scale: [number, number, number]; rotationY: number; offset: [number, number, number] }; // per-axis scale to metres
  size: [number, number, number];     // metres after normalisation: width x, height y, depth z (front is +z)
  anchors?: Record<string, [number, number, number]>;
  generator?: string;                 // a parametric model from generate.ts (no file; built per scene)
  params?: string[];                  // the scene parameters it takes: 'seats', 'size', or names in `params` (open, state…)
  paramInfo?: string[];               // the named ones with their ranges: "state open|half|closed"
  mount?: number;                     // wall-mounted: height of its bottom edge above the floor
  wallPiece?: 'window' | 'opening';   // hangs over a window (curtains, blinds) / is a window or door (cuts its own hole)
  openingKind?: 'window' | 'door';    // for wallPiece 'opening': the hole it cuts
  interactions?: ('toggle' | 'slider' | 'pickup')[];   // what a visitor can do with it when the user asks for it
  trunk?: number;                     // trees: trunk diameter in metres; only the trunk is solid, the canopy overhangs
}

export interface CatalogAnimal {
  name: string;
  category: 'animal';
  file: string;
  source: string;
  sourceFile: string;
  sourceUrl: string;
  author: string;
  licence: string;
  licenceEvidence?: string;
  aliases: string[];                  // breeds and other words (dog: hound, terrier, mastiff…)
  clips: string[];
  meshes: string[];
  triangles: number;
  height: number;                     // metres, before a scene's "scale"
  size: [number, number, number];     // real width, height, length in metres (front is +z)
  footprint: [number, number];        // width, depth in metres
  rotationY: number;                  // turns the raw model to face +z
  tintFloor?: number;                 // minimum HSL lightness for tints
}

// A building kit's piece (packages/assets/kits.ts), extracted by assets:pull: walls run along x, the outside faces
// +z. min / max: its bounds in that frame; hole: the window or door opening it leaves (centre along x, bottom,
// width, height), which the compiler cuts into the room's wall behind it.
export interface CatalogKitPiece {
  pack: string;
  name: string;
  file: string;
  min: [number, number, number];
  max: [number, number, number];
  hole?: { center: number; bottom: number; width: number; height: number };
  triangles: number;
  colours: string[];
  source: string;
  sourceFile: string;
  sourceUrl: string;
  author: string;
  licence: string;
  licenceEvidence?: string;
}

export interface Catalog {
  version: 2;
  generatedAt: string;
  kenney: boolean;
  assets: CatalogAsset[];
  animals: CatalogAnimal[];
  kitPieces?: Record<string, CatalogKitPiece>;   // "<pack>/<name>"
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

// A model is offered for a theme when it carries that theme or 'generic', and never when it looks toy-like.
export function offered(a: CatalogAsset, theme?: Theme): boolean {
  if (a.tags.includes('stylized-toy')) return false;
  return !theme || a.themes.includes(theme) || a.themes.includes('generic');
}

// The catalogue things a brief item's words name ("laptops, notepads and pens" -> laptop, notepad, pen), so each
// one can be checked for, not just the item as a whole. A phrase counts when it is a model's full name (dashes as
// spaces) or one of its full aliases, plural or singular, longest first; single generic words that would match
// everywhere are left out. Each thing lists the models that satisfy it: those it names, plus any whose name
// contains its head word ("table" is satisfied by conference-table).
const GENERIC = new Set(['table', 'chair', 'seat', 'board', 'display', 'computer', 'screen', 'light', 'lamp', 'clock', 'bin', 'bar', 'form', 'press', 'chest', 'settle', 'mat', 'page', 'note', 'letter', 'document', 'cup', 'counter', 'sink', 'shelf', 'shelves', 'cabinet', 'cupboard', 'plant', 'carpet', 'rug', 'stairs', 'bench', 'stool', 'desk', 'window', 'windows', 'sofa', 'couch', 'bed', 'cot', 'library', 'divider', 'glazing', 'coffee', 'sugar', 'box', 'papers', 'documents']);
export function namedThings(catalog: Catalog, text: string, theme?: Theme): { thing: string; assets: string[] }[] {
  const sing = (w: string) => w.replace(/(ies)$/, 'y').replace(/(ches|shes|xes|sses)$/, m => m.slice(0, -2)).replace(/([^s])s$/, '$1');
  const norm = (t: string) => t.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(sing).join(' ');
  const phrases = new Map<string, Set<string>>();
  for (const a of catalog.assets.filter(x => offered(x, theme))) {
    for (const p of [a.name.replace(/-/g, ' '), ...a.aliases].map(norm)) {
      if (!p || (!p.includes(' ') && (GENERIC.has(p) || p.length < 2))) continue;
      if (!phrases.has(p)) phrases.set(p, new Set());
      phrases.get(p)!.add(a.name);
    }
  }
  // only the things themselves: where they are ("on the conference table", "next to the coffee machine") isn't asked for
  const what = text.toLowerCase().split(/\b(?:on|in|at|next to|beside|around|near|by|under|over|above|against|inside|outside|overlooking|for|from|along|behind|between|lying|left|placed|scattered|standing)\b/)[0];
  let words = ` ${norm(what)} `;
  const out: { thing: string; assets: string[] }[] = [];
  for (const p of [...phrases.keys()].sort((x, y) => y.length - x.length)) {
    if (!words.includes(` ${p} `)) continue;
    words = words.split(` ${p} `).join(' | ');            // each word belongs to one thing
    const head = p.split(' ').pop()!;
    const satisfy = new Set(phrases.get(p));
    for (const a of catalog.assets) {
      if (a.name.split('-').map(sing).includes(head)) satisfy.add(a.name);
      if (a.tags.some(t => t === `contains:${p}` || t === `contains:${head}`)) satisfy.add(a.name);   // a sugar caddy holds spoons
    }
    out.push({ thing: p, assets: [...satisfy] });
  }
  return out;
}

// search_assets: models matching by name, alias or tag (typo-tolerant).
export function searchAssets(catalog: Catalog, query: string, opts: { theme?: Theme; limit?: number } = {}) {
  const q = words(query);
  const assets = catalog.assets
    .filter(a => offered(a, opts.theme))
    .map(a => ({ a, score: q.reduce((s, w) => s + wordScore(w, vocabulary(a)), 0) }))
    .filter(x => x.score > 0)
    .sort((x, y) => y.score - x.score || x.a.name.localeCompare(y.a.name))
    .map(({ a }) => ({ name: a.name, category: a.category as string, size: a.size, aliases: a.aliases, themes: a.themes as string[] }));
  const animals = catalog.animals
    .filter(b => q.some(w => wordScore(w, [b.name, ...b.aliases, ...b.aliases.flatMap(words)]) > 0))
    .map(b => ({ name: b.name, category: 'animal', size: b.size, aliases: b.aliases, themes: ['any'] }));
  return [...assets, ...animals].slice(0, opts.limit ?? 8);
}

// list_assets: the catalogue for a theme as one compact line per model, so Claude can plan in one call. Grouped
// by category (one header each) to save repeating it; animals only when asked for (category 'animal' or
// animals: true), since most worlds have none.
export function listAssets(catalog: Catalog, opts: { theme?: Theme; category?: Category; animals?: boolean } = {}): string {
  const fmt = (s: number[]) => s.map(v => +v.toFixed(2)).join('×');
  const notes = (a: CatalogAsset) => [
    a.params?.includes('seats') ? 'seats' : '', a.params?.includes('size') ? 'size' : '', ...(a.paramInfo ?? []),
    a.wallPiece === 'window' ? 'covers each window of its wall' : a.wallPiece === 'opening' ? `a ${a.openingKind ?? 'window'}: cuts its own hole` : a.mount !== undefined ? `wall ${a.mount} m` : '',
  ].filter(Boolean);
  const assets = catalog.assets.filter(a => offered(a, opts.theme) && (!opts.category || a.category === opts.category));
  const out: string[] = ['name size(w×h×d m) aliases [takes]'];
  for (const cat of [...new Set(assets.map(a => a.category))]) {
    out.push(`# ${cat}`);
    for (const a of assets.filter(x => x.category === cat)) {
      const n = notes(a);
      out.push(`${a.name} ${fmt(a.size)} ${a.aliases.slice(0, 2).join(', ')}${n.length ? ` [${n.join('; ')}]` : ''}`);
    }
  }
  // what visitors can do with things, only used when the user asks for interactivity: one summary, not per line
  const can = (t: string) => assets.filter(a => a.interactions?.includes(t as 'toggle')).map(a => a.name);
  const groups = [['toggle, slider', assets.filter(a => a.interactions?.includes('slider')).map(a => a.name)], ['toggle', can('toggle').filter(n => !can('slider').includes(n))], ['pickup', can('pickup')]] as const;
  if (groups.some(([, list]) => list.length)) out.push('# interactions (only if the user asks)', ...groups.filter(([, list]) => list.length).map(([t, list]) => `${t}: ${list.join(', ')}`));
  if (opts.animals || opts.category === 'animal') {
    out.push('# animal');
    for (const b of catalog.animals) out.push(`${b.name} ${fmt(b.size)} ${b.aliases.slice(0, 2).join(', ')}`);
  } else if (!opts.category) out.push(`(${catalog.animals.length} animals: list_assets with animals: true)`);
  return out.join('\n');
}
