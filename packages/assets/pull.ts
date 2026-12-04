// npm run assets:pull [-- --from-sources] [-- --push] [-- --kits]
//
// Builds packages/assets/models/*.glb and catalog.json.
//  1. If R2 is configured (R2_* env) and --from-sources isn't given, download the mirror at assets/v1/ and stop.
//  2. Otherwise build from the original CC0 sources:
//     - Quaternius animal packs (OpenGameArt; FBX converted with fbx2gltf)
//     - Quaternius Furniture Pack (OpenGameArt; OBJ only, coloured from palettes/quaternius.json, converted with obj2gltf)
//     - Kenney Furniture Kit (zip downloaded by hand into vendor-downloads/; skipped with a message if missing)
//     - Shapespark (GitHub) and Poly Pizza (single CC0 models), downloaded into .cache/
//     - KayKit Furniture Bits / Restaurant Bits (zips downloaded by hand into vendor-downloads/; skipped if missing)
//     - Kenney Nature Kit and Quaternius Stylized Nature MegaKit (zips by hand into vendor-downloads/; skipped if
//       missing): trees, shrubs and rocks for exteriors. Kenney's flat colours are reset per material name from
//       palettes/kenney-nature.json (its own are pastel: cyan leaves, white birch trunks)
//     - building kits (packages/assets/kits/*.json): the pieces they name from the Kenney Building Kit and the
//       Quaternius Medieval Village MegaKit (zips by hand into vendor-downloads/), flat-coloured, turned and
//       measured (bounds, window and door holes). --kits redoes only these (and the parametric entries), into
//       the existing catalogue.
//     Textured models (Shapespark, Poly Pizza, KayKit) are baked to flat colours per part by flatten.ts, so the
//     runtime's palette-by-material step can recolour them like everything else.
//     Every source needs its CC0 evidence in licenses/<source>/<pack>.txt; without it the pull fails.
//     - fireplace / paper-sheet / mantel-clock from generate.ts when no pack has one
//     - our parametric models (generate.ts PARAMETRIC): catalogue entries only, built per scene by the compiler
//  3. Every model is checked: it has materials and colours (inspect.ts), and it's normalised to real size with
//     its pivot at the bottom centre. A failing model fails the pull.
//  4. --push uploads models and catalog.json to the mirror so workers and Docker builds never redo this.
import { mkdir, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { NodeIO, Logger } from '@gltf-transform/core';
import type { Document as GltfDocument } from '@gltf-transform/core';
import { flatten } from './flatten.ts';
import { inspectGlb, assertColours, restPoints } from './inspect.ts';
import type { InspectReport } from './inspect.ts';
import { generate, GENERATORS, srgbToLinear, PARAMETRIC, buildParametric, describeParams } from './generate.ts';
import { r2ConfigFromEnv, createR2 } from '../storage/r2.ts';
import type { Catalog, CatalogAsset, CatalogAnimal, CatalogKitPiece, Category } from './search.ts';
import { loadKits, kitPieces, KIT_PACKS, pieceKey, pieceFile } from './kits.ts';
import type { KitPack } from './kits.ts';
import type { Theme } from '../schema/brief.ts';

const require = createRequire(import.meta.url);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const MODELS = join(HERE, 'models');
const CACHE = join(HERE, '.cache');
const CATALOG = join(HERE, 'catalog.json');
const MIRROR_PREFIX = 'assets/v1/';

// ---------- sources ----------

// Licence rule (docs/ARCHITECTURE.md): every source has its CC0 evidence in licenses/<source>/<pack>.txt, and a
// source without it is refused. `evidence` is that file, relative to licenses/.
const LICENSES = join(REPO, 'licenses');

const QUATERNIUS = {
  id: 'quaternius-furniture',
  author: 'Quaternius',
  url: 'https://opengameart.org/content/furniture-low-poly',
  zip: 'https://opengameart.org/sites/default/files/Furniture%20Pack%20by%20%40Quaternius.zip',
  evidence: 'quaternius/furniture-pack.txt',
};

const DOWNLOADS = join(REPO, 'vendor-downloads');
const KENNEY = {
  id: 'kenney-furniture-kit',
  author: 'Kenney',
  url: 'https://kenney.nl/assets/furniture-kit',
  dir: DOWNLOADS,
  evidence: 'kenney/furniture-kit.txt',
};

// Shapespark's free assets on GitHub (git-lfs, so fetched from GitHub's media host). Textured: baked by flatten.ts.
const SHAPESPARK = {
  id: 'shapespark-assets',
  author: 'Shapespark',
  url: 'https://github.com/shapespark/shapespark-assets',
  media: 'https://media.githubusercontent.com/media/shapespark/shapespark-assets/main/',
  packs: { plants: 'shapespark-interior-plants-kit/shapespark_interior-plants_kit.glb', textiles: 'shapespark-textiles-set/shapespark_textiles-set.glb' },
  evidence: 'shapespark/shapespark-assets.txt',
};

// Poly Pizza: single models, each checked CC0 on its page (CC-BY ones are never used); evidence per model.
const POLYPIZZA: Record<string, { title: string; author: string }> = {
  VtJh4Irl4w: { title: 'Houseplant', author: 'Quaternius' },
  bfLOqIV5uP: { title: 'Houseplant', author: 'Quaternius' },
  IBLX2Jz90O: { title: 'Houseplant', author: 'Quaternius' },
  XggUrd5f03: { title: 'Kettle', author: 'MilkAndBanana' },
  fis2ugeLbn: { title: 'Mug', author: 'Kenney' },
  '77K2TCL5Lz': { title: 'Printer', author: 'CreativeTrio' },
};
// the file URL is read from the model's evidence file ("File: …"), so the URL and the licence check stay together
const polyFile = (id: string) => /^File:\s+(\S+)/m.exec(readFileSync(join(LICENSES, 'polypizza', `${id}.txt`), 'utf8'))?.[1];

// KayKit packs (itch.io, downloaded by hand into vendor-downloads/). One gradient atlas per pack: flatten.ts
// bakes it per triangle so each part keeps its colour.
const KAYKIT = {
  furniture: { id: 'kaykit-furniture-bits', author: 'Kay Lousberg', url: 'https://kaylousberg.itch.io/furniture-bits', match: /furniture.?bits/i, evidence: 'kaykit/furniture-bits.txt' },
  restaurant: { id: 'kaykit-restaurant-bits', author: 'Kay Lousberg', url: 'https://kaylousberg.itch.io/restaurant-bits', match: /restaurant.?bits/i, evidence: 'kaykit/restaurant-bits.txt' },
} as const;

// Nature packs for exteriors (hand-downloaded zips in vendor-downloads/).
const KENNEY_NATURE = { id: 'kenney-nature-kit', author: 'Kenney', url: 'https://kenney.nl/assets/nature-kit', match: /^kenney_nature.*\.zip$/i, evidence: 'kenney/nature-kit.txt' };
// The MegaKit's trees and bushes draw leaves as alpha-masked cards, which the flat-colour bake can't keep: only
// its rocks are used (textured, baked to their mean colour).
const MEGAKIT = { id: 'quaternius-stylized-nature-megakit', author: 'Quaternius', url: 'https://quaternius.com/packs/stylizednaturemegakit.html', match: /^stylized_nature_megakit.*\.zip$/i, evidence: 'quaternius/stylized-nature-megakit.txt' };
const KENNEY_NATURE_COLOURS = (JSON.parse(readFileSync(join(HERE, 'palettes', 'kenney-nature.json'), 'utf8')) as { colours: Record<string, string> }).colours;

const PROCEDURAL = { id: 'openworld3d-generated', author: 'OpenWorld3D', url: 'packages/assets/generate.ts' };

const QUATERNIUS_PALETTE = (JSON.parse(readFileSync(join(HERE, 'palettes', 'quaternius.json'), 'utf8')) as { colours: Record<string, string> }).colours;
const ANIMAL_PALETTE = (JSON.parse(readFileSync(join(HERE, 'palettes', 'quaternius-animals.json'), 'utf8')) as { colours: Record<string, string> }).colours;

// ---------- animals (Quaternius, OpenGameArt; FBX converted with fbx2gltf) ----------
// Farm Animals ships License.txt; the other two packs only declare CC0 on their OpenGameArt page, which is
// recorded as the licence evidence.
const ANIMAL_PACKS = {
  farm: {
    id: 'quaternius-farm-animals', author: 'Quaternius', url: 'https://opengameart.org/content/lowpoly-animated-farm-animal-pack',
    zip: 'https://opengameart.org/sites/default/files/Farm%20Animals%20by%20%40Quaternius.zip', licenceFile: true, evidence: 'quaternius/farm-animals.txt',
  },
  vol2: {
    id: 'quaternius-animal-pack-vol2', author: 'Quaternius', url: 'https://opengameart.org/content/animated-animales-low-poly',
    zip: 'https://opengameart.org/sites/default/files/Animal%20Pack%20Vol.2%20by%20%40Quaternius.zip', licenceFile: false, evidence: 'quaternius/animal-pack-vol2.txt',
  },
  pack: {
    id: 'quaternius-animals-pack', author: 'Quaternius', url: 'https://opengameart.org/content/5-low-poly-animals',
    zip: 'https://opengameart.org/sites/default/files/Animals%20Pack%20by%20Quaternius.zip', licenceFile: false, evidence: 'quaternius/animals-pack.txt',
  },
} as const;

interface AnimalPick { name: string; pack: keyof typeof ANIMAL_PACKS; file: string; height: number; aliases: string[]; front?: Front }
// height: real standing height in metres, head included (a dog's shoulder is lower).
const ANIMALS: AnimalPick[] = [
  { name: 'dog', pack: 'vol2', file: 'Dog', height: 0.65, aliases: ['hound', 'terrier', 'mastiff', 'spaniel', 'newfoundland', 'retriever', 'cur'] },
  { name: 'pug', pack: 'farm', file: 'Pug', height: 0.35, aliases: ['lapdog', 'small dog', 'toy dog'] },
  { name: 'cat', pack: 'vol2', file: 'Cat', height: 0.35, aliases: ['kitten', 'tabby', 'mouser', 'puss'] },
  { name: 'wolf', pack: 'vol2', file: 'Wolf', height: 0.85, aliases: ['wolfhound', 'great dog', 'wild dog'] },
  { name: 'fox', pack: 'pack', file: 'Red Fox', height: 0.45, aliases: ['vixen', 'red fox'] },
  { name: 'bird', pack: 'pack', file: 'bird', height: 0.15, aliases: ['songbird', 'robin', 'sparrow', 'canary', 'finch'] },
  { name: 'eagle', pack: 'vol2', file: 'Eagle', height: 0.8, aliases: ['crow', 'raven', 'parrot', 'hawk', 'large bird'] },
  { name: 'horse', pack: 'farm', file: 'Horse', height: 2.2, aliases: ['mare', 'stallion', 'pony', 'cab horse', 'cob'] },
  { name: 'cow', pack: 'farm', file: 'Cow', height: 1.5, aliases: ['cattle', 'heifer', 'ox', 'bullock'] },
  { name: 'pig', pack: 'farm', file: 'Pig', height: 0.8, aliases: ['hog', 'sow', 'swine', 'boar'] },
  { name: 'sheep', pack: 'farm', file: 'Sheep', height: 0.95, aliases: ['ewe', 'ram', 'lamb'] },
];

// ---------- curated catalogue ----------
// Our names are what scene.json uses. `height` (or `width` for flat things) sets the real size in metres;
// both together scale height and width separately. `front` is the raw model's facing axis; every model is
// normalised to face +z. `aliases` are other words people use, for search_assets and list_assets.
// `themes` says which theme palettes offer the model (default 'generic': every theme).

type Front = '+z' | '-z' | '+x' | '-x';
interface Pick {
  name: string;
  source: 'quaternius' | 'kenney' | 'procedural' | 'shapespark' | 'polypizza' | 'kaykit' | 'kenney-nature' | 'megakit';
  file: string;                 // file in the pack, node name (shapespark), model id (polypizza), name pattern (kaykit), or generator
  pack?: keyof typeof SHAPESPARK.packs | keyof typeof KAYKIT;
  mount?: number;               // wall-mounted: height of its bottom edge (an upper kitchen cabinet)
  category: Category;
  aliases: string[];
  height?: number;
  width?: number;
  front?: Front;
  tags: string[];
  themes?: Theme[];             // default ['generic']
  solid?: boolean;              // default true
  surface?: boolean;            // other things can stand `on` it
  top?: number;                 // where things on it rest (metres), when the measured centre isn't it (a sink's basin)
  trunk?: boolean;              // a tree: measure its trunk (only the trunk is solid; the canopy overhangs)
  colours?: Record<string, string>; // kenney-nature: colour per material name, over palettes/kenney-nature.json; '*': every material (megakit)
}

const NATURE: Theme[] = ['japanese-traditional', 'nature', 'generic'];
// Maple leaves and a dark trunk (Kenney's autumn trees have white birch trunks)
const MAPLE = { leafsFall: '#b5452f', woodBirch: '#4f3a2b' };

const PICKS: Pick[] = [
  // Quaternius Furniture Pack
  { name: 'armchair', source: 'quaternius', file: 'Sofa', category: 'seating', height: 0.9, aliases: ['easy chair', 'wing chair', 'fireside chair', 'arm-chair'], tags: ['seat', 'upholstered', 'armchair'] },
  { name: 'sofa', source: 'quaternius', file: 'SofaDouble', category: 'seating', height: 0.85, width: 2.0, aliases: ['settee', 'couch', 'divan', 'chesterfield', 'sopha'], tags: ['seat', 'upholstered', 'settee'] },
  { name: 'sofa-long', source: 'quaternius', file: 'SofaLong', category: 'seating', height: 0.85, aliases: ['long settee', 'corner sofa', 'ottoman'], tags: ['seat', 'upholstered', 'settee'] },
  { name: 'chair', source: 'quaternius', file: 'Chair', category: 'seating', height: 1.0, aliases: ['dining chair', 'side chair', 'wooden chair', 'kitchen chair'], tags: ['seat', 'wooden', 'dining'] },
  { name: 'chair-cushioned', source: 'quaternius', file: 'ChairCushioned', category: 'seating', height: 1.15, aliases: ['high-backed chair', 'upholstered chair', 'throne', 'great chair'], tags: ['seat', 'upholstered', 'high-backed'] },
  { name: 'chair-arms', source: 'quaternius', file: 'ChairHandle', category: 'seating', height: 0.95, aliases: ['carver', 'elbow chair', 'desk chair'], tags: ['seat', 'wooden', 'carver'] },
  { name: 'stool', source: 'quaternius', file: 'Stool', category: 'seating', height: 0.55, aliases: ['footstool', 'tabouret', 'small table'], tags: ['seat', 'wooden'], surface: true },
  { name: 'table', source: 'quaternius', file: 'Table', category: 'table', height: 0.75, aliases: ['dining table', 'kitchen table', 'work table', 'centre table'], tags: ['table', 'wooden', 'dining'], surface: true },
  { name: 'coffee-table', source: 'quaternius', file: 'CoffeeTable', category: 'table', height: 0.45, aliases: ['low table', 'tea table'], tags: ['table', 'low', 'wooden'], surface: true },
  { name: 'coffee-table-2', source: 'quaternius', file: 'CoffeeTable2', category: 'table', height: 0.45, aliases: ['low table', 'tea table', 'occasional table'], tags: ['table', 'low', 'wooden'], surface: true },
  { name: 'bookcase', source: 'quaternius', file: 'BookCase', category: 'storage', height: 2.0, aliases: ['bookshelf', 'shelves', 'shelf'], tags: ['storage', 'shelves', 'empty'], surface: true },
  { name: 'bookcase-books', source: 'quaternius', file: 'BookCaseBooks', category: 'storage', height: 2.0, aliases: ['bookshelf', 'library shelves', 'books on shelves'], tags: ['storage', 'shelves', 'books'], surface: true },
  { name: 'bookcase-large', source: 'quaternius', file: 'BookCaseLarge', category: 'storage', height: 2.2, aliases: ['tall bookcase', 'shelving', 'dresser'], tags: ['storage', 'shelves', 'empty', 'wide'], surface: true },
  { name: 'bookcase-large-books', source: 'quaternius', file: 'BookCaseLargeBooks', category: 'storage', height: 2.2, aliases: ['library', 'tall bookshelf', 'wall of books'], tags: ['storage', 'shelves', 'books', 'wide'], surface: true },
  { name: 'wardrobe', source: 'quaternius', file: 'Closet', category: 'storage', height: 1.8, aliases: ['cupboard', 'closet', 'press', 'cabinet'], tags: ['storage', 'cupboard'], surface: true },
  { name: 'wardrobe-2', source: 'quaternius', file: 'Closet2', category: 'storage', height: 2.0, aliases: ['armoire', 'linen press', 'clothes press'], tags: ['storage', 'cupboard'], surface: true },
  { name: 'bed', source: 'quaternius', file: 'Bed', category: 'bed', height: 0.95, width: 1.1, aliases: ['single bed', 'cot', 'bedstead', 'child\'s bed'], tags: ['bed', 'single'] },
  { name: 'bed-double', source: 'quaternius', file: 'BedKing', category: 'bed', height: 1.0, width: 1.7, aliases: ['double bed', 'four-poster', 'great bed'], tags: ['bed', 'double'] },
  { name: 'floor-lamp', source: 'quaternius', file: 'Lamp', category: 'lighting', height: 1.6, aliases: ['standard lamp', 'lamp stand', 'standing lamp'], tags: ['lamp', 'standard-lamp'] },
  { name: 'floor-lamp-2', source: 'quaternius', file: 'Lamp2', category: 'lighting', height: 1.6, aliases: ['standard lamp', 'tall lamp'], tags: ['lamp', 'standard-lamp'] },
  { name: 'plant-pot', source: 'quaternius', file: 'Plant', category: 'decor', height: 0.3, aliases: ['potted plant', 'fern', 'flowerpot'], tags: ['clutter', 'plant'], solid: false },
  { name: 'vase', source: 'quaternius', file: 'Vase', category: 'decor', height: 0.3, aliases: ['urn', 'jug', 'ewer'], tags: ['clutter', 'vase'], solid: false },
  { name: 'vase-2', source: 'quaternius', file: 'Vase2', category: 'decor', height: 0.25, aliases: ['small vase', 'bottle', 'decanter'], tags: ['clutter', 'vase'], solid: false },

  // Kenney Furniture Kit (file names as in the kit's GLB folder; a missing file is reported, not fatal)
  { name: 'side-table', source: 'kenney', file: 'sideTable', category: 'table', height: 0.6, aliases: ['occasional table', 'lamp table', 'console', 'small table'], tags: ['table', 'small'], surface: true },
  { name: 'side-table-drawers', source: 'kenney', file: 'sideTableDrawers', category: 'table', height: 0.6, aliases: ['bedside table', 'nightstand', 'washstand'], tags: ['table', 'small', 'drawers'], surface: true },
  { name: 'desk', source: 'kenney', file: 'desk', category: 'table', height: 0.78, aliases: ['writing desk', 'worktable', 'workbench', 'drafting table', 'bureau'], tags: ['table', 'writing'], surface: true },
  { name: 'dining-table-cloth', source: 'kenney', file: 'tableCloth', category: 'table', height: 0.78, aliases: ['dining table', 'banquet table', 'laid table', 'supper table'], tags: ['table', 'dining', 'tablecloth'], surface: true },
  { name: 'round-table', source: 'kenney', file: 'tableRound', category: 'table', height: 0.75, aliases: ['round table', 'breakfast table', 'card table'], tags: ['table', 'round'], surface: true },
  { name: 'bench', source: 'kenney', file: 'bench', category: 'seating', height: 0.45, aliases: ['settle', 'form', 'pew'], tags: ['seat', 'wooden'] },
  { name: 'cabinet-drawers', source: 'kenney', file: 'cabinetBedDrawer', category: 'storage', height: 0.6, aliases: ['chest of drawers', 'commode', 'dresser', 'chest'], tags: ['storage', 'drawers'], surface: true },
  { name: 'coat-rack', source: 'kenney', file: 'coatRackStanding', category: 'decor', height: 1.8, aliases: ['hat stand', 'hall stand', 'coat stand'], tags: ['clutter', 'hall'] },
  { name: 'rug', source: 'kenney', file: 'rugRectangle', category: 'rug', width: 2.4, aliases: ['carpet', 'hearthrug', 'mat', 'drugget'], tags: ['rug', 'floor'], solid: false },
  { name: 'rug-round', source: 'kenney', file: 'rugRound', category: 'rug', width: 2.0, aliases: ['round rug', 'round carpet'], tags: ['rug', 'floor'], solid: false },
  { name: 'books', source: 'kenney', file: 'books', category: 'decor', height: 0.15, aliases: ['book pile', 'volumes', 'books'], tags: ['clutter', 'books'], solid: false },
  { name: 'table-lamp', source: 'kenney', file: 'lampRoundTable', category: 'lighting', height: 0.45, aliases: ['reading lamp', 'shaded lamp'], tags: ['lamp', 'small'], solid: false },
  { name: 'pillow', source: 'kenney', file: 'pillow', category: 'decor', width: 0.45, aliases: ['cushion', 'bolster'], tags: ['clutter', 'cushion'], solid: false },
  // Kenney modern pieces for the modern-office theme (chairDesk and cabinetTelevision look toy-like; generate.ts
  // has office-chair and credenza instead)
  { name: 'chair-modern', source: 'kenney', file: 'chairModernCushion', category: 'seating', height: 0.85, aliases: ['meeting chair', 'side chair', 'visitor chair'], tags: ['seat', 'modern'], themes: ['modern-office', 'school'] },
  { name: 'chair-modern-frame', source: 'kenney', file: 'chairModernFrameCushion', category: 'seating', height: 0.85, aliases: ['cantilever chair', 'guest chair'], tags: ['seat', 'modern'], themes: ['modern-office'] },
  { name: 'lounge-chair', source: 'kenney', file: 'loungeChair', category: 'seating', height: 0.8, aliases: ['easy chair', 'reception chair'], tags: ['seat', 'upholstered', 'modern'], themes: ['modern-office'] },
  { name: 'sofa-modern', source: 'kenney', file: 'loungeSofa', category: 'seating', height: 0.8, aliases: ['reception sofa', 'couch', 'settee'], tags: ['seat', 'upholstered', 'modern'], themes: ['modern-office'] },
  { name: 'coffee-table-glass', source: 'kenney', file: 'tableCoffeeGlass', category: 'table', height: 0.42, aliases: ['glass coffee table', 'low table'], tags: ['table', 'low', 'glass'], surface: true, themes: ['modern-office'] },
  { name: 'plant-tall', source: 'kenney', file: 'pottedPlant', category: 'decor', height: 1.2, aliases: ['tall plant', 'potted plant', 'office plant', 'floor plant'], tags: ['plant'], themes: ['modern-office', 'school', 'generic'] },
  { name: 'plant-small', source: 'kenney', file: 'plantSmall1', category: 'decor', height: 0.3, aliases: ['desk plant', 'succulent', 'small plant'], tags: ['clutter', 'plant'], solid: false, themes: ['modern-office', 'school', 'generic'] },
  { name: 'floor-lamp-modern', source: 'kenney', file: 'lampSquareFloor', category: 'lighting', height: 1.5, aliases: ['standing lamp', 'floor lamp'], tags: ['lamp', 'modern'], themes: ['modern-office'] },
  { name: 'laptop', source: 'kenney', file: 'laptop', category: 'decor', width: 0.34, aliases: ['notebook computer', 'computer'], tags: ['clutter', 'office'], solid: false, themes: ['modern-office', 'school'] },
  { name: 'monitor', source: 'kenney', file: 'computerScreen', category: 'decor', height: 0.45, aliases: ['computer screen', 'display', 'desktop monitor'], tags: ['clutter', 'office'], solid: false, themes: ['modern-office', 'school'] },
  { name: 'trash-can', source: 'kenney', file: 'trashcan', category: 'decor', height: 0.4, aliases: ['bin', 'waste basket', 'wastepaper bin'], tags: ['clutter'], solid: false, themes: ['modern-office', 'school', 'generic'] },
  // Kenney kitchen pieces: a coffee point or office kitchen (the coffee machine faces -x in the kit)
  { name: 'coffee-machine', source: 'kenney', file: 'kitchenCoffeeMachine', category: 'decor', height: 0.4, front: '-x', aliases: ['espresso machine', 'coffee maker', 'coffee station'], tags: ['clutter', 'kitchen', 'appliance', 'coffee', 'heavy'], solid: false, themes: ['modern-office', 'school', 'generic'] },
  { name: 'kitchen-counter', source: 'kenney', file: 'kitchenCabinet', category: 'storage', height: 0.92, aliases: ['counter', 'base cabinet', 'kitchen cabinet', 'coffee counter', 'worktop'], tags: ['storage', 'kitchen', 'counter'], surface: true, themes: ['modern-office', 'school', 'generic'] },
  { name: 'kitchen-counter-drawers', source: 'kenney', file: 'kitchenCabinetDrawer', category: 'storage', height: 0.92, aliases: ['counter with drawers', 'drawer unit', 'kitchen drawers'], tags: ['storage', 'kitchen', 'counter', 'drawers'], surface: true, themes: ['modern-office', 'school', 'generic'] },
  { name: 'kitchen-sink', source: 'kenney', file: 'kitchenSink', category: 'storage', height: 0.92, top: 0.859, aliases: ['sink', 'sink unit', 'kitchen sink'], tags: ['storage', 'kitchen', 'counter', 'sink'], surface: true, themes: ['modern-office', 'school', 'generic'] },
  { name: 'bar-counter', source: 'kenney', file: 'kitchenBar', category: 'table', height: 1.05, aliases: ['breakfast bar', 'high counter', 'bar', 'standing counter'], tags: ['table', 'kitchen', 'counter', 'high'], surface: true, themes: ['modern-office', 'generic'] },
  { name: 'fridge', source: 'kenney', file: 'kitchenFridgeLarge', category: 'storage', height: 1.85, aliases: ['refrigerator', 'fridge freezer', 'american fridge'], tags: ['storage', 'kitchen', 'appliance', 'tall'], themes: ['modern-office', 'school', 'generic'] },
  { name: 'microwave', source: 'kenney', file: 'kitchenMicrowave', category: 'decor', height: 0.3, aliases: ['microwave oven'], tags: ['clutter', 'kitchen', 'appliance', 'heavy'], solid: false, themes: ['modern-office', 'school', 'generic'] },
  { name: 'toaster', source: 'kenney', file: 'toaster', category: 'decor', height: 0.2, aliases: ['bread toaster'], tags: ['clutter', 'kitchen', 'appliance'], solid: false, themes: ['modern-office', 'generic'] },
  { name: 'bar-stool', source: 'kenney', file: 'stoolBar', category: 'seating', height: 0.75, aliases: ['high stool', 'counter stool', 'kitchen stool'], tags: ['seat', 'high'], themes: ['modern-office', 'generic'] },
  { name: 'wall-cabinet', source: 'kenney', file: 'kitchenCabinetUpper', category: 'storage', height: 0.7, mount: 1.45, aliases: ['upper cabinet', 'wall cupboard', 'kitchen wall unit'], tags: ['storage', 'kitchen', 'wall-mounted'], solid: false, themes: ['modern-office', 'school', 'generic'] },

  // Poly Pizza (CC0 models, one by one; evidence in licenses/polypizza/<id>.txt)
  { name: 'plant-snake', source: 'polypizza', file: 'VtJh4Irl4w', category: 'decor', height: 0.95, aliases: ['snake plant', 'sansevieria', 'office plant', 'potted plant'], tags: ['plant'], themes: ['modern-office', 'school', 'generic'] },
  { name: 'plant-leafy', source: 'polypizza', file: 'bfLOqIV5uP', category: 'decor', height: 0.85, aliases: ['leafy plant', 'house plant', 'fatsia', 'potted plant'], tags: ['plant'], themes: ['modern-office', 'school', 'generic'] },
  { name: 'plant-fern', source: 'polypizza', file: 'IBLX2Jz90O', category: 'decor', height: 0.5, aliases: ['fern', 'low plant', 'floor plant'], tags: ['plant'], themes: ['modern-office', 'school', 'generic', 'nature'] },
  { name: 'kettle', source: 'polypizza', file: 'XggUrd5f03', category: 'decor', height: 0.22, aliases: ['tea kettle', 'electric kettle'], tags: ['clutter', 'kitchen', 'appliance'], solid: false, themes: ['modern-office', 'school', 'generic'] },
  { name: 'mug', source: 'polypizza', file: 'fis2ugeLbn', category: 'decor', height: 0.1, aliases: ['coffee mug', 'cup', 'coffee cup', 'tea cup'], tags: ['clutter', 'kitchen'], solid: false, themes: ['modern-office', 'school', 'generic'] },
  { name: 'printer', source: 'polypizza', file: '77K2TCL5Lz', category: 'decor', height: 0.32, aliases: ['office printer', 'laser printer', 'copier'], tags: ['clutter', 'office', 'appliance', 'heavy'], solid: false, themes: ['modern-office', 'school'] },

  // Shapespark (CC0, GitHub): the climbing pothos from the interior plants kit
  { name: 'plant-pothos', source: 'shapespark', pack: 'plants', file: 'Epipremium.001', category: 'decor', height: 1.4, aliases: ['pothos', 'climbing plant', 'tall plant', 'moss pole plant'], tags: ['plant', 'tall'], themes: ['modern-office', 'school', 'generic'] },
  // KayKit Furniture Bits / Restaurant Bits (zips by hand in vendor-downloads/; `file` is a pattern on the model's
  // file name). Picked by eye 2026-12-02: most of both packs are chunky, chibi-proportioned (puffy sofas, stubby
  // chairs, counters twice real depth) and fail the toy-like rule, so only these are offered.
  { name: 'picture-frame', source: 'kaykit', pack: 'furniture', file: '^pictureframe_large_A$', category: 'decor', height: 0.8, mount: 1.25, aliases: ['picture', 'painting', 'framed print', 'wall art', 'artwork'], tags: ['decor', 'wall-mounted', 'art'], solid: false, themes: ['modern-office', 'school', 'generic'] },
  { name: 'picture-frame-small', source: 'kaykit', pack: 'furniture', file: '^pictureframe_medium$', category: 'decor', height: 0.55, mount: 1.4, aliases: ['small picture', 'photo frame', 'small painting'], tags: ['decor', 'wall-mounted', 'art'], solid: false, themes: ['modern-office', 'school', 'generic'] },
  { name: 'wall-shelf-books', source: 'kaykit', pack: 'furniture', file: '^shelf_B_large_decorated$', category: 'storage', height: 0.5, mount: 1.3, aliases: ['wall shelf', 'floating shelf', 'book shelf on the wall'], tags: ['storage', 'wall-mounted', 'books'], solid: false, themes: ['modern-office', 'school', 'generic'] },
  { name: 'cafe-table', source: 'kaykit', pack: 'restaurant', file: '^table_round_A_small$', category: 'table', height: 0.75, width: 0.75, aliases: ['bistro table', 'round cafe table', 'small round table', 'coffee shop table'], tags: ['table', 'round', 'cafe'], surface: true, themes: ['modern-office', 'generic'] },

  // Kenney Nature Kit (exteriors). Picked by eye 2026-12-03: the detailed and round trees, the round and tall
  // pines, the detailed bush and the grey stones; the blocky/plateau/palm trees, cliffs, crops, tents and fences
  // are left out (toy-like or not for a temple garden).
  { name: 'maple', source: 'kenney-nature', file: 'tree_detailed_fall', category: 'nature', height: 5.0, trunk: true, colours: MAPLE, aliases: ['maple tree', 'japanese maple', 'momiji', 'autumn tree', 'red maple', 'acer'], tags: ['tree', 'maple', 'autumn', 'deciduous'], themes: NATURE },
  { name: 'maple-tall', source: 'kenney-nature', file: 'tree_default_fall', category: 'nature', height: 6.0, trunk: true, colours: MAPLE, aliases: ['maple', 'maple tree', 'autumn tree', 'tall maple'], tags: ['tree', 'maple', 'autumn', 'deciduous'], themes: NATURE },
  { name: 'tree-autumn', source: 'kenney-nature', file: 'tree_oak_fall', category: 'nature', height: 5.5, trunk: true, colours: { woodBirch: '#4f3a2b' }, aliases: ['autumn tree', 'golden tree', 'ginkgo', 'beech in autumn'], tags: ['tree', 'autumn', 'deciduous'], themes: NATURE },
  { name: 'tree', source: 'kenney-nature', file: 'tree_detailed', category: 'nature', height: 5.5, trunk: true, aliases: ['green tree', 'broadleaf tree', 'deciduous tree', 'shade tree', 'oak', 'elm', 'beech'], tags: ['tree', 'deciduous', 'green'], themes: NATURE },
  { name: 'tree-oak', source: 'kenney-nature', file: 'tree_oak', category: 'nature', height: 6.5, trunk: true, aliases: ['oak', 'oak tree', 'chestnut', 'camphor tree'], tags: ['tree', 'deciduous', 'green'], themes: NATURE },
  { name: 'pine', source: 'kenney-nature', file: 'tree_pineRoundA', category: 'nature', height: 7.0, trunk: true, aliases: ['pine tree', 'japanese pine', 'black pine', 'matsu', 'conifer', 'evergreen'], tags: ['tree', 'pine', 'evergreen'], themes: NATURE },
  { name: 'pine-tall', source: 'kenney-nature', file: 'tree_pineTallA_detailed', category: 'nature', height: 9.0, trunk: true, aliases: ['pine tree', 'cedar', 'cypress', 'sugi', 'hinoki tree', 'fir', 'spruce'], tags: ['tree', 'pine', 'evergreen', 'tall'], themes: NATURE },
  { name: 'shrub', source: 'kenney-nature', file: 'plant_bushDetailed', category: 'nature', height: 0.9, aliases: ['bush', 'azalea', 'boxwood', 'clipped shrub', 'hedge plant', 'tsutsuji'], tags: ['shrub', 'plant'], themes: NATURE },
  { name: 'shrub-small', source: 'kenney-nature', file: 'plant_bush', category: 'nature', height: 0.5, aliases: ['small bush', 'low shrub', 'ground cover'], tags: ['shrub', 'plant', 'small'], solid: false, themes: NATURE },
  { name: 'boulder', source: 'kenney-nature', file: 'stone_tallA', category: 'nature', height: 1.2, aliases: ['standing stone', 'garden rock', 'rock', 'large stone'], tags: ['rock', 'stone'], themes: NATURE },
  { name: 'rock-flat', source: 'kenney-nature', file: 'stone_largeA', category: 'nature', height: 0.35, aliases: ['flat rock', 'low rock', 'slab of stone'], tags: ['rock', 'stone', 'low'], themes: NATURE },
  { name: 'rock-small', source: 'kenney-nature', file: 'stone_smallA', category: 'nature', height: 0.2, aliases: ['small rock', 'pebble', 'stone'], tags: ['rock', 'stone', 'small'], solid: false, themes: NATURE },
  { name: 'stump', source: 'kenney-nature', file: 'stump_old', category: 'nature', height: 0.45, aliases: ['tree stump', 'old stump'], tags: ['wood', 'stump'], themes: NATURE },
  { name: 'grass-tuft', source: 'kenney-nature', file: 'grass_large', category: 'nature', height: 0.3, aliases: ['tuft of grass', 'tall grass', 'weeds'], tags: ['grass', 'plant', 'small'], solid: false, themes: NATURE },
  // Quaternius Stylized Nature MegaKit: rocks only (see MEGAKIT)
  { name: 'rock', source: 'megakit', file: 'Rock_Medium_1', category: 'nature', height: 0.8, aliases: ['rock', 'garden rock', 'boulder', 'mossy rock'], tags: ['rock', 'stone'], colours: { '*': '#8f8a80' }, themes: NATURE },
  { name: 'rock-2', source: 'megakit', file: 'Rock_Medium_2', category: 'nature', height: 0.6, aliases: ['rock', 'garden rock', 'stone'], tags: ['rock', 'stone'], colours: { '*': '#9a958b' }, themes: NATURE },
  { name: 'rock-3', source: 'megakit', file: 'Rock_Medium_3', category: 'nature', height: 0.7, aliases: ['rock', 'garden rock', 'stone'], tags: ['rock', 'stone'], colours: { '*': '#857f75' }, themes: NATURE },

  // Generated when neither pack has one
  { name: 'fireplace', source: 'procedural', file: 'fireplace', category: 'fireplace', aliases: ['hearth', 'chimneypiece', 'grate', 'mantelpiece'], tags: ['fireplace', 'hearth', 'mantel'], surface: true },
  { name: 'paper-sheet', source: 'procedural', file: 'paper-sheet', category: 'decor', aliases: ['letter', 'note', 'document', 'page', 'telegram'], tags: ['clutter', 'paper', 'letter'], solid: false },
  { name: 'mantel-clock', source: 'procedural', file: 'mantel-clock', category: 'decor', aliases: ['clock', 'timepiece'], tags: ['clutter', 'clock'], solid: false },
];

// Things we'd rather take from a real pack: if a pack file's name matches, it's used instead of generating.
const REAL_BEFORE_GENERATED: Record<string, RegExp> = {
  fireplace: /fire_?place|hearth/i,
  'paper-sheet': /paper|letter|sheet/i,
  'mantel-clock': /clock/i,
};

// ---------- helpers ----------

async function download(url: string, to: string): Promise<Uint8Array> {
  if (existsSync(to)) return new Uint8Array(await readFile(to));
  console.log(`  downloading ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`download failed (${res.status}) ${url}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  await mkdir(dirname(to), { recursive: true });
  await writeFile(to, bytes);
  return bytes;
}

// obj2gltf copies Kd straight into glTF's (linear) baseColorFactor, so write linear values.
const hexToKd = (hex: string) => [1, 3, 5].map(i => srgbToLinear(parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(6)).join(' ');

// ---------- Quaternius: recolour MTL, convert with obj2gltf ----------

async function quaterniusFiles(): Promise<Map<string, () => Promise<Uint8Array>>> {
  const zip = await JSZip.loadAsync(await download(QUATERNIUS.zip, join(CACHE, 'quaternius-furniture.zip')));
  const work = join(tmpdir(), 'openworld3d-quaternius');
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const objs = new Map<string, () => Promise<Uint8Array>>();
  const obj2gltf = require('obj2gltf') as (path: string, options: object) => Promise<Buffer>;
  for (const [path, entry] of Object.entries(zip.files)) {
    const m = /\/OBJ\/([^/]+)\.obj$/i.exec(path);
    if (!m || entry.dir) continue;
    const name = m[1];
    objs.set(name, async () => {
      const mtlEntry = zip.file(path.replace(/\.obj$/i, '.mtl'));
      if (!mtlEntry) throw new Error(`Quaternius ${name}: no .mtl next to the .obj`);
      const mtl = recolourMtl(name, await mtlEntry.async('string'));
      await writeFile(join(work, `${name}.obj`), await entry.async('nodebuffer'));
      await writeFile(join(work, `${name}.mtl`), mtl);
      return new Uint8Array(await obj2gltf(join(work, `${name}.obj`), { binary: true }));
    });
  }
  return objs;
}

function recolourMtl(model: string, mtl: string): string {
  const out: string[] = [];
  let current = '';
  for (const line of mtl.split(/\r?\n/)) {
    const nm = /^newmtl\s+(.+)$/.exec(line);
    if (nm) {
      current = nm[1].trim().replace(/\.\d+$/, '');
      if (!QUATERNIUS_PALETTE[current]) throw new Error(`Quaternius ${model}: material "${nm[1]}" has no colour in palettes/quaternius.json`);
      out.push(line);
      continue;
    }
    if (/^Kd\s/.test(line)) { out.push(`Kd ${hexToKd(QUATERNIUS_PALETTE[current])}`); continue; }
    if (/^Ks\s/.test(line)) { out.push('Ks 0.000000 0.000000 0.000000'); continue; } // matte, like the preview
    if (/^Ns\s/.test(line)) { out.push('Ns 10.000000'); continue; }
    out.push(line);
  }
  return out.join('\n');
}

// ---------- Kenney: unpack the hand-downloaded zip ----------

async function kenneyFiles(): Promise<Map<string, () => Promise<Uint8Array>> | null> {
  const zips = existsSync(KENNEY.dir) ? (await readdir(KENNEY.dir)).filter(f => /^kenney_furniture.*\.zip$/i.test(f)) : [];
  if (zips.length === 0) {
    console.warn([
      '',
      '  ! Kenney Furniture Kit not found.',
      `    Download it from ${KENNEY.url} (free, CC0) and save the zip as`,
      `    ${join(KENNEY.dir, 'kenney_furniture-kit.zip')}`,
      '    then run `npm run assets:pull` again. Continuing with Quaternius only.',
      '',
    ].join('\n'));
    return null;
  }
  const zip = await JSZip.loadAsync(await readFile(join(KENNEY.dir, zips[0])));
  const lic = Object.values(zip.files).find(f => /License\.txt$/i.test(f.name));
  if (!lic || !/CC0|Creative Commons Zero/i.test(await lic.async('string'))) throw new Error(`${zips[0]}: no CC0 License.txt inside; is it the Furniture Kit zip from kenney.nl?`);
  const files = new Map<string, () => Promise<Uint8Array>>();
  for (const [path, entry] of Object.entries(zip.files)) {
    const m = /([^/]+)\.glb$/i.exec(path);
    if (m && !entry.dir) files.set(m[1], () => entry.async('uint8array'));
  }
  if (files.size === 0) throw new Error(`${zips[0]} has no .glb files; is it the Furniture Kit zip from kenney.nl?`);
  console.log(`  Kenney: ${zips[0]} (${files.size} GLB models)`);
  return files;
}

// ---------- licence evidence ----------

// licenses/<rel> must exist, or the source is refused (a failure, so the pull fails).
function evidence(rel: string, what: string, failures: string[]): string {
  if (!existsSync(join(LICENSES, rel))) failures.push(`${what}: no licence evidence at licenses/${rel}; assets:pull refuses it`);
  return `licenses/${rel}`;
}

// ---------- textured packs, baked to flat colours (flatten.ts) ----------

const quietIO = () => new NodeIO().setLogger(new Logger(Logger.Verbosity.ERROR));

// Shapespark: one GLB per pack (many models); a pick is one node of it, its photo textures baked to mean colours.
const shapesparkDocs = new Map<string, GltfDocument>();
async function shapesparkModel(pack: keyof typeof SHAPESPARK.packs, node: string, name: string): Promise<{ bytes: Uint8Array; notes: string[] }> {
  const rel = SHAPESPARK.packs[pack];
  let doc = shapesparkDocs.get(pack);
  if (!doc) {
    doc = await quietIO().readBinary(await download(SHAPESPARK.media + rel, join(CACHE, 'shapespark', rel.split('/').pop()!)));
    shapesparkDocs.set(pack, doc);
  }
  const r = await flatten(doc, { mode: 'mean', only: node, name });
  return { bytes: r.bytes, notes: r.notes };
}

// Poly Pizza: one GLB per model, its colour map (if any) baked per triangle.
async function polyModel(id: string, name: string): Promise<{ bytes: Uint8Array; notes: string[] }> {
  const url = polyFile(id);
  if (!url) throw new Error(`${name}: licenses/polypizza/${id}.txt has no "File:" line`);
  const r = await flatten(await quietIO().readBinary(await download(url, join(CACHE, 'polypizza', `${id}.glb`))), { mode: 'atlas', name });
  return { bytes: r.bytes, notes: r.notes };
}

// KayKit: the hand-downloaded zips; models are .glb or .gltf (+ .bin + the atlas texture) inside. Prints every
// model it finds, so picks can be made by name.
type KayPack = keyof typeof KAYKIT;
async function kaykitPacks(): Promise<Map<KayPack, { zip: JSZip; models: Map<string, string> }>> {
  const out = new Map<KayPack, { zip: JSZip; models: Map<string, string> }>();
  const zips = existsSync(DOWNLOADS) ? (await readdir(DOWNLOADS)).filter(f => f.toLowerCase().endsWith('.zip')) : [];
  for (const [key, pack] of Object.entries(KAYKIT) as [KayPack, (typeof KAYKIT)[KayPack]][]) {
    const file = zips.find(f => pack.match.test(f));
    if (!file) { console.warn(`  ! KayKit ${key} bits not found: download it from ${pack.url} (CC0) into vendor-downloads/ (a .zip with "${key}" and "bits" in its name). Skipping.`); continue; }
    const zip = await JSZip.loadAsync(await readFile(join(DOWNLOADS, file)));
    const models = new Map<string, string>();
    // prefer .glb, then .gltf; one entry per model name
    for (const ext of ['glb', 'gltf']) for (const path of Object.keys(zip.files)) {
      const m = new RegExp(`([^/]+)\\.${ext}$`, 'i').exec(path);
      if (m && !models.has(m[1])) models.set(m[1], path);
    }
    console.log(`  KayKit ${key}: ${file} (${models.size} models): ${[...models.keys()].sort().join(', ')}`);
    out.set(key, { zip, models });
  }
  return out;
}

async function kaykitModel(packs: Awaited<ReturnType<typeof kaykitPacks>>, pack: KayPack, pattern: string, name: string): Promise<{ bytes: Uint8Array; notes: string[]; file: string } | null> {
  const p = packs.get(pack);
  if (!p) return null;
  const re = new RegExp(pattern, 'i');
  const hit = [...p.models.entries()].find(([n]) => re.test(n));
  if (!hit) return null;
  const [model, path] = hit;
  const r = await flatten(await docFromZip(p.zip, path, name), { mode: 'atlas', name });
  return { bytes: r.bytes, notes: r.notes, file: model };
}

// A model inside a zip: .glb, or .gltf with its .bin and textures beside it (or anywhere in the zip by name).
async function docFromZip(zip: JSZip, path: string, name: string): Promise<GltfDocument> {
  const entry = zip.file(path)!;
  let json: { buffers?: { uri?: string }[]; images?: { uri?: string }[] };
  const resources: Record<string, Uint8Array<ArrayBuffer>> = {};
  if (path.toLowerCase().endsWith('.glb')) {
    const bytes = await entry.async('uint8array');
    const glb = splitGlb(bytes);
    // a .glb whose textures sit beside it in the zip (Kenney Building Kit: Textures/colormap.png)
    if (!glb.json.images?.some((i: { uri?: string }) => i.uri && !i.uri.startsWith('data:'))) return quietIO().readBinary(bytes);
    json = glb.json;
    if (glb.bin) { json.buffers![0].uri = '__glb.bin'; resources['__glb.bin'] = glb.bin; }
  } else json = JSON.parse(await entry.async('string'));
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
  for (const uri of [...(json.buffers ?? []), ...(json.images ?? [])].map((x: { uri?: string }) => x.uri).filter((u?: string): u is string => !!u && !u.startsWith('data:') && !resources[u])) {
    const f = zip.file(dir + decodeURIComponent(uri)) ?? Object.values(zip.files).find(x => x.name.endsWith('/' + decodeURIComponent(uri).split('/').pop()));
    if (!f) throw new Error(`${name}: ${path} needs ${uri}, which isn't in the zip`);
    if (!resources[uri]) resources[uri] = new Uint8Array(await f.async('uint8array'));
  }
  return quietIO().readJSON({ json: json as never, resources });
}

// A .glb's JSON chunk and binary chunk.
function splitGlb(u: Uint8Array): { json: { buffers?: { uri?: string }[]; images?: { uri?: string }[] }; bin: Uint8Array<ArrayBuffer> | null } {
  const dv = new DataView(u.buffer, u.byteOffset, u.byteLength);
  const jl = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(u.subarray(20, 20 + jl)));
  const at = 20 + jl;
  const bin = at + 8 <= u.byteLength ? u.slice(at + 8, at + 8 + dv.getUint32(at, true)) : null;
  return { json, bin };
}

// ---------- building kits (packages/assets/kits/*.json) ----------
// Every pack piece a kit names is extracted once: flat colours (Kenney: per triangle from its colour map; the
// Medieval MegaKit: one colour per material from palettes/medieval-village.json, textures dropped), turned so
// walls run along x with the outside facing +z, and measured: its bounds, and the hole a window or door piece
// leaves in the wall (where the compiler cuts the room's own opening, so the two line up).
const MEDIEVAL_COLOURS = (JSON.parse(readFileSync(join(HERE, 'palettes', 'medieval-village.json'), 'utf8')) as { colours: Record<string, string> }).colours;

async function kitPackZip(pack: KitPack): Promise<{ zip: JSZip; models: Map<string, string>; file: string } | null> {
  const src = KIT_PACKS[pack];
  const file = existsSync(DOWNLOADS) ? (await readdir(DOWNLOADS)).find(f => src.match.test(f)) : undefined;
  if (!file) { console.warn(`  ! ${src.label} not found: download it from ${src.url} (CC0) into vendor-downloads/. Kits using it fall back to plain walls.`); return null; }
  const zip = await JSZip.loadAsync(await readFile(join(DOWNLOADS, file)));
  const lic = Object.values(zip.files).find(f => /License[^/]*\.txt$/i.test(f.name));
  if (!lic || !/CC0|Creative Commons Zero/i.test(await lic.async('string'))) throw new Error(`${file}: no CC0 licence file inside; is it the ${src.label} zip?`);
  const models = new Map<string, string>();
  for (const path of Object.keys(zip.files)) { const m = src.folder.exec(path); if (m && !models.has(m[1])) models.set(m[1], path); }
  console.log(`  ${src.label}: ${file} (${models.size} models)`);
  return { zip, models, file };
}

async function kitPiece(z: { zip: JSZip; models: Map<string, string> }, pack: KitPack, name: string, notes: string[]): Promise<Uint8Array | null> {
  const path = z.models.get(name);
  if (!path) return null;
  const src = KIT_PACKS[pack];
  const doc = await docFromZip(z.zip, path, name);
  if (src.bake === 'material') {
    // one flat colour per material; glass stays see-through
    for (const m of doc.getRoot().listMaterials()) {
      const hex = MEDIEVAL_COLOURS[m.getName()];
      if (hex) m.setBaseColorFactor(hexLinear(hex));
      else notes.push(`${name}: material "${m.getName()}" has no colour in palettes/medieval-village.json (texture mean used)`);
      if (hex) m.setBaseColorTexture(null);
      if (/glass/i.test(m.getName())) m.setAlphaMode('BLEND').setBaseColorFactor([...hexLinear(hex ?? '#bfd3da').slice(0, 3), 0.35] as [number, number, number, number]);
    }
  }
  // turn the whole model (a parent node) so the flattened result is in the kit's frame
  if (src.turn) {
    const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
    const wrap = doc.createNode('turn').setRotation([0, Math.sin((src.turn * Math.PI) / 360), 0, Math.cos((src.turn * Math.PI) / 360)]);
    for (const child of scene.listChildren()) { scene.removeChild(child); wrap.addChild(child); }
    scene.addChild(wrap);
  }
  const r = await flatten(doc, { mode: src.bake === 'atlas' ? 'atlas' : 'mean', name: `kit-${name}`, maxColours: 8 });
  notes.push(...r.notes);
  return src.neutral ? neutralGreys(r.bytes) : r.bytes;
}

// Every colour made a neutral grey of the same lightness (linear luminance), except glass: see-through materials
// and near-white tints (the lightest channel above 0.85 in sRGB).
async function neutralGreys(bytes: Uint8Array): Promise<Uint8Array> {
  const doc = await quietIO().readBinary(bytes);
  const srgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
  for (const m of doc.getRoot().listMaterials()) {
    const [r, g, b, a] = m.getBaseColorFactor();
    if (m.getAlphaMode() === 'BLEND' || Math.min(srgb(r), srgb(g), srgb(b)) > 0.85) continue;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    m.setBaseColorFactor([y, y, y, a]);
  }
  return quietIO().writeBinary(doc);
}

// Bounds, and the window or door hole: the largest empty region of the piece seen from the front (2 cm cells;
// glass and other see-through parts don't count), not touching its sides or top (a door's touches the bottom).
async function measurePiece(bytes: Uint8Array): Promise<Omit<CatalogKitPiece, 'pack' | 'name' | 'file' | 'source' | 'sourceFile' | 'sourceUrl' | 'author' | 'licence' | 'licenceEvidence'>> {
  const doc = await quietIO().readBinary(bytes);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  const tris: number[][] = [];
  const colours: string[] = [];
  let triangles = 0;
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh(); if (!mesh) continue;
    const M = node.getWorldMatrix();
    for (const p of mesh.listPrimitives()) {
      const mat = p.getMaterial(), see = mat?.getAlphaMode() === 'BLEND';
      const f = mat?.getBaseColorFactor() ?? [1, 1, 1, 1];
      colours.push('#' + f.slice(0, 3).map(v => Math.round((v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055) * 255).toString(16).padStart(2, '0')).join(''));
      const P = p.getAttribute('POSITION')!, idx = p.getIndices();
      const n = idx ? idx.getCount() : P.getCount(), v = [0, 0, 0];
      const w = (i: number) => { P.getElement(i, v); return [0, 1, 2].map(r => M[r] * v[0] + M[4 + r] * v[1] + M[8 + r] * v[2] + M[12 + r]); };
      for (let t = 0; t < n; t += 3) {
        const q = [0, 1, 2].map(k => w(idx ? idx.getScalar(t + k) : t + k));
        for (const pt of q) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], pt[k]); hi[k] = Math.max(hi[k], pt[k]); }
        if (!see) tris.push([q[0][0], q[0][1], q[1][0], q[1][1], q[2][0], q[2][1]]);
        triangles++;
      }
    }
  }
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  const out = { min: lo.map(r3) as [number, number, number], max: hi.map(r3) as [number, number, number], triangles, colours: [...new Set(colours)] };
  // front view raster
  const C = 0.02, nx = Math.ceil((hi[0] - lo[0]) / C), ny = Math.ceil((hi[1] - lo[1]) / C);
  if (nx < 10 || ny < 10 || nx * ny > 400_000) return out;
  const solid = new Uint8Array(nx * ny);
  for (const [ax, ay, bx, by, cx, cy] of tris) {
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) continue;                      // edge-on (a face along the view)
    const i0 = Math.max(0, Math.floor((Math.min(ax, bx, cx) - lo[0]) / C)), i1 = Math.min(nx - 1, Math.floor((Math.max(ax, bx, cx) - lo[0]) / C));
    const j0 = Math.max(0, Math.floor((Math.min(ay, by, cy) - lo[1]) / C)), j1 = Math.min(ny - 1, Math.floor((Math.max(ay, by, cy) - lo[1]) / C));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const px = lo[0] + (i + 0.5) * C, py = lo[1] + (j + 0.5) * C;
      const w0 = (bx - px) * (cy - py) - (by - py) * (cx - px), w1 = (cx - px) * (ay - py) - (cy - py) * (ax - px), w2 = (ax - px) * (by - py) - (ay - py) * (bx - px);
      if ((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0)) solid[j * nx + i] = 1;
    }
  }
  const seen = new Uint8Array(nx * ny);
  let best: { i0: number; i1: number; j0: number; j1: number; n: number } | null = null;
  for (let s = 0; s < nx * ny; s++) {
    if (solid[s] || seen[s]) continue;
    const stack = [s]; seen[s] = 1;
    let i0 = nx, i1 = -1, j0 = ny, j1 = -1, n = 0, edge = false;
    while (stack.length) {
      const k = stack.pop()!, i = k % nx, j = (k - i) / nx;
      n++; i0 = Math.min(i0, i); i1 = Math.max(i1, i); j0 = Math.min(j0, j); j1 = Math.max(j1, j);
      if (i === 0 || i === nx - 1 || j === ny - 1) edge = true;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const a = i + di, b = j + dj;
        if (a < 0 || b < 0 || a >= nx || b >= ny) continue;
        const q = b * nx + a;
        if (!solid[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    if (!edge && n * C * C > 0.15 && (!best || n > best.n)) best = { i0, i1, j0, j1, n };
  }
  if (!best) return out;
  const x0 = lo[0] + best.i0 * C, x1 = lo[0] + (best.i1 + 1) * C, y0 = best.j0 === 0 ? 0 : lo[1] + best.j0 * C, y1 = lo[1] + (best.j1 + 1) * C;
  return { ...out, hole: { center: r3((x0 + x1) / 2), bottom: r3(y0), width: r3(x1 - x0), height: r3(y1 - y0) } };
}

async function pullKits(failures: string[], notes: string[]): Promise<Record<string, CatalogKitPiece>> {
  const out: Record<string, CatalogKitPiece> = {};
  const byPack = new Map<KitPack, Set<string>>();
  for (const k of loadKits().values()) if (k.pack) for (const n of kitPieces(k)) (byPack.get(k.pack) ?? byPack.set(k.pack, new Set()).get(k.pack)!).add(n);
  for (const [pack, names] of byPack) {
    const z = await kitPackZip(pack);
    if (!z) continue;
    const src = KIT_PACKS[pack];
    const licenceEvidence = evidence(src.evidence, src.label, failures);
    for (const name of [...names].sort()) {
      const bytes = await kitPiece(z, pack, name, notes);
      if (!bytes) { failures.push(`kit piece ${pack}/${name}: not in ${z.file} (fix the kit's JSON)`); continue; }
      const file = pieceFile(pack, name);
      await writeFile(join(HERE, file), bytes);
      out[pieceKey(pack, name)] = { pack, name, file, ...(await measurePiece(bytes)), source: pack, sourceFile: `${z.file}#${z.models.get(name)}`, sourceUrl: src.url, author: src.author, licence: 'CC0-1.0', licenceEvidence };
    }
    console.log(`  ${src.label}: ${names.size} kit pieces`);
  }
  return out;
}

// ---------- nature packs (exteriors) ----------

// A hand-downloaded nature zip: its models by name (.glb or .gltf), after checking its licence file says CC0.
async function natureZip(src: typeof KENNEY_NATURE | typeof MEGAKIT, label: string): Promise<{ zip: JSZip; models: Map<string, string> } | null> {
  const file = existsSync(DOWNLOADS) ? (await readdir(DOWNLOADS)).find(f => src.match.test(f)) : undefined;
  if (!file) { console.warn(`  ! ${label} not found: download it from ${src.url} (CC0) into vendor-downloads/. Skipping its trees and rocks.`); return null; }
  const zip = await JSZip.loadAsync(await readFile(join(DOWNLOADS, file)));
  const lic = Object.values(zip.files).find(f => /License[^/]*\.txt$/i.test(f.name));
  if (!lic || !/CC0|Creative Commons Zero/i.test(await lic.async('string'))) throw new Error(`${file}: no CC0 licence file inside; is it the ${label} zip?`);
  const models = new Map<string, string>();
  for (const ext of ['glb', 'gltf']) for (const path of Object.keys(zip.files)) {
    const m = new RegExp(`^(?:Models/GLTF format|glTF)/([^/]+)\\.${ext}$`, 'i').exec(path);
    if (m && !models.has(m[1])) models.set(m[1], path);
  }
  console.log(`  ${label}: ${file} (${models.size} models)`);
  return { zip, models };
}

const hexLinear = (hex: string): [number, number, number, number] => {
  const [r, g, b] = [1, 3, 5].map(i => srgbToLinear(parseInt(hex.slice(i, i + 2), 16) / 255));
  return [r, g, b, 1];
};

// Kenney Nature: every material's colour from palettes/kenney-nature.json (and the pick's own overrides).
async function kenneyNatureModel(z: { zip: JSZip; models: Map<string, string> }, pick: Pick): Promise<{ bytes: Uint8Array; notes: string[] } | null> {
  const path = z.models.get(pick.file);
  if (!path) return null;
  const doc = await docFromZip(z.zip, path, pick.name);
  const notes: string[] = [];
  const colours = { ...KENNEY_NATURE_COLOURS, ...pick.colours };
  for (const m of doc.getRoot().listMaterials()) {
    const hex = colours[m.getName()];
    if (hex) m.setBaseColorFactor(hexLinear(hex));
    else notes.push(`${pick.name}: Kenney material "${m.getName()}" has no colour in palettes/kenney-nature.json (kept)`);
    m.setMetallicFactor(0);
  }
  return { bytes: await quietIO().writeBinary(doc), notes };
}

// A tree's trunk diameter in the raw model's units.
async function trunkWidth(bytes: Uint8Array): Promise<number> {
  const doc = await quietIO().readBinary(bytes);
  const tris: number[][][] = [];
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const M = node.getWorldMatrix();
    for (const p of mesh.listPrimitives()) {
      const pos = p.getAttribute('POSITION');
      if (!pos) continue;
      const idx = p.getIndices();
      const n = idx ? idx.getCount() : pos.getCount();
      const v = [0, 0, 0];
      const at = (j: number) => { pos.getElement(idx ? idx.getScalar(j) : j, v); return [0, 1, 2].map(r => M[r] * v[0] + M[4 + r] * v[1] + M[8 + r] * v[2] + M[12 + r]); };
      for (let j = 0; j + 2 < n; j += 3) tris.push([at(j), at(j + 1), at(j + 2)]);
    }
  }
  const ys = tris.flat().map(p => p[1]);
  const y0 = Math.min(...ys), y1 = Math.max(...ys);
  // cross-sections of the mesh at 4%..30% of the height; the narrowest is the trunk (above the root flare, below
  // the canopy)
  let best = Infinity;
  for (let f = 0.04; f <= 0.3; f += 0.02) {
    const h = y0 + (y1 - y0) * f, pts: number[][] = [];
    for (const t of tris) for (let e = 0; e < 3; e++) {
      const a = t[e], b = t[(e + 1) % 3];
      if ((a[1] - h) * (b[1] - h) < 0) { const k = (h - a[1]) / (b[1] - a[1]); pts.push([a[0] + (b[0] - a[0]) * k, a[2] + (b[2] - a[2]) * k]); }
    }
    if (pts.length < 6) continue;
    const span = (k: number) => Math.max(...pts.map(p => p[k])) - Math.min(...pts.map(p => p[k]));
    best = Math.min(best, (span(0) + span(1)) / 2);
  }
  return best;
}

// ---------- animals: convert, colour, measure ----------

// Palette colours for animals whose FBX has no colours of its own (no vertex colours).
async function colourAnimal(bytes: Uint8Array, pick: AnimalPick, failures: string[]): Promise<Uint8Array> {
  const io = new NodeIO().setLogger(new Logger(Logger.Verbosity.ERROR));
  const doc = await io.readBinary(bytes);
  const prims = doc.getRoot().listMeshes().flatMap(m => m.listPrimitives());
  if (prims.some(p => p.getAttribute('COLOR_0'))) return bytes;          // keeps its vertex colours
  for (const mat of doc.getRoot().listMaterials()) {
    const hex = ANIMAL_PALETTE[`${pick.file}/${mat.getName()}`];
    if (!hex) { failures.push(`${pick.name}: material "${mat.getName()}" has no colour in palettes/quaternius-animals.json (key "${pick.file}/${mat.getName()}")`); continue; }
    const [r, g, b] = [1, 3, 5].map(i => srgbToLinear(parseInt(hex.slice(i, i + 2), 16) / 255));
    mat.setBaseColorFactor([r, g, b, 1]).setMetallicFactor(0).setRoughnessFactor(0.9);
  }
  return await io.writeBinary(doc);
}

// Which way the animal faces: along its long horizontal axis, towards the end where its highest vertices
// are (the head is higher than the tail on every animal we use; a pick can override with `front`).
async function animalFront(bytes: Uint8Array): Promise<Front> {
  const doc = await new NodeIO().setLogger(new Logger(Logger.Verbosity.ERROR)).readBinary(bytes);
  const pts = restPoints(doc);                       // as rendered at rest, not the raw (maybe Z-up) positions
  const ext = (a: number) => [Math.min(...pts.map(p => p[a])), Math.max(...pts.map(p => p[a]))];
  const [x0, x1] = ext(0), [y0, y1] = ext(1), [z0, z1] = ext(2);
  const axis = x1 - x0 > z1 - z0 ? 0 : 2;
  const mid = axis === 0 ? (x0 + x1) / 2 : (z0 + z1) / 2;
  const top = pts.filter(p => p[1] > y0 + (y1 - y0) * 0.85);
  const head = top.reduce((s, p) => s + p[axis], 0) / Math.max(1, top.length);
  return (axis === 0 ? (head > mid ? '+x' : '-x') : (head > mid ? '+z' : '-z')) as Front;
}

async function animalBodies(failures: string[], gate: (label: string, bytes: Uint8Array) => Promise<InspectReport>): Promise<CatalogAnimal[]> {
  const convert = require('fbx2gltf') as (src: string, dest: string, opts?: string[]) => Promise<string>;
  const work = join(tmpdir(), 'openworld3d-animals');
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const zips: Partial<Record<keyof typeof ANIMAL_PACKS, JSZip>> = {};
  const bodies: CatalogAnimal[] = [];
  for (const pick of ANIMALS) {
    const pack = ANIMAL_PACKS[pick.pack];
    let zip = zips[pick.pack];
    if (!zip) {
      zip = zips[pick.pack] = await JSZip.loadAsync(await download(pack.zip, join(CACHE, `${pack.id}.zip`)));
      if (pack.licenceFile) {
        const lic = Object.values(zip.files).find(f => /License\.txt$/i.test(f.name));
        if (!lic || !/CC0/.test(await lic.async('string'))) failures.push(`${pack.id}: expected a CC0 License.txt in the zip`);
      }
    }
    const entry = Object.values(zip.files).find(f => f.name.endsWith(`/FBX/${pick.file}.fbx`));
    if (!entry) { failures.push(`${pick.name}: ${pack.id} has no FBX/${pick.file}.fbx`); continue; }
    const fbx = join(work, `${pick.name}.fbx`), glb = join(work, `${pick.name}.glb`);
    await writeFile(fbx, await entry.async('nodebuffer'));
    await convert(fbx, glb);
    const bytes = await colourAnimal(new Uint8Array(await readFile(glb)), pick, failures);
    const report = await gate(`animal ${pick.name}`, bytes);
    const out = `models/animal-${pick.name}.glb`;
    await writeFile(join(HERE, out), bytes);

    // real size from the bind-pose proportions: the runtime scales the frozen pose to `height`
    const front = pick.front ?? await animalFront(bytes);
    const rot = FRONT_ROT[front];
    const b = report.bounds!;
    const swap = Math.abs(Math.sin(rot)) > 0.5;
    const s = pick.height / b.size[1];
    const r3 = (n: number) => +n.toFixed(3);
    const size: [number, number, number] = [r3((swap ? b.size[2] : b.size[0]) * s), pick.height, r3((swap ? b.size[0] : b.size[2]) * s)];
    if (size.some(d => d > 4 || d < 0.03)) failures.push(`${pick.name}: implausible size ${size.join(' × ')} m`);
    bodies.push({
      name: pick.name, category: 'animal', file: out, source: pack.id, sourceFile: `${pick.file}.fbx`, sourceUrl: pack.url, author: pack.author,
      licence: 'CC0-1.0', licenceEvidence: evidence(pack.evidence, pick.name, failures),
      aliases: pick.aliases,
      clips: report.animations.map(a => a.name),
      meshes: report.meshes.map(m => m.name),
      triangles: report.triangleCount,
      height: pick.height, size, footprint: [size[0], size[2]], rotationY: +rot.toFixed(4),
      tintFloor: 0.2,               // a black dog should read as dark fur, not a hole
    });
  }
  return bodies;
}

// ---------- normalisation ----------

const FRONT_ROT: Record<Front, number> = { '+z': 0, '-z': Math.PI, '+x': -Math.PI / 2, '-x': Math.PI / 2 };
// Measured from where each pack puts chair backs and bed heads: Quaternius models face +x, Kenney and ours +z.
const SOURCE_FRONT: Record<Pick['source'], Front> = { quaternius: '+x', kenney: '+z', procedural: '+z', shapespark: '+z', polypizza: '+z', kaykit: '+z', 'kenney-nature': '+z', megakit: '+z' };

function normalise(pick: Pick, report: InspectReport) {
  const b = report.bounds;
  if (!b) throw new Error(`${pick.name}: no bounds`);
  const rot = FRONT_ROT[pick.front ?? SOURCE_FRONT[pick.source]];
  const swap = Math.abs(Math.sin(rot)) > 0.5;          // ±90°: x and z extents trade places
  const rawW = swap ? b.size[2] : b.size[0];
  const rawD = swap ? b.size[0] : b.size[2];
  // Real size in metres. Height and width each set their own axis when both are given (a 0.85 m tall,
  // 2.0 m wide sofa); one alone scales uniformly. Horizontal scale is always the same on x and z.
  const v = pick.height ? pick.height / b.size[1] : pick.width ? pick.width / rawW : 1;
  const h = pick.width ? pick.width / rawW : v;
  // offset moves the rotated, scaled model so its base centre sits at the origin
  const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
  const c = Math.cos(rot), s = Math.sin(rot);
  const rx = cx * c + cz * s, rz = -cx * s + cz * c;
  const r4 = (n: number) => +n.toFixed(4);
  return {
    scale: [r4(h), r4(v), r4(h)] as [number, number, number],
    rotationY: r4(rot),
    offset: [r4(-rx * h), r4(-b.min[1] * v), r4(-rz * h)] as [number, number, number],
    size: [r4(rawW * h), r4(b.size[1] * v), r4(rawD * h)] as [number, number, number],
  };
}

// Where things placed `on` a surface rest: the highest upward-facing triangle under the middle of the
// footprint (a ray straight down), in normalised metres. Lower than the model's top when it has a raised back or
// rim (a kitchen counter's splash-back, a bookcase's cornice).
async function restHeight(bytes: Uint8Array, report: InspectReport, n: ReturnType<typeof normalise>): Promise<number> {
  const b = report.bounds!;
  const cx = (b.min[0] + b.max[0]) / 2, cz = (b.min[2] + b.max[2]) / 2;
  const doc = await quietIO().readBinary(bytes);
  let best = -Infinity;
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const m = node.getWorldMatrix();
    for (const p of mesh.listPrimitives()) {
      const P = p.getAttribute('POSITION');
      if (!P) continue;
      const idx = p.getIndices(), v = [0, 0, 0];
      const pt = (i: number) => { P.getElement(i, v); return [m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12], m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13], m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14]]; };
      const count = idx ? idx.getCount() / 3 : P.getCount() / 3;
      for (let t = 0; t < count; t++) {
        const [A, B, C] = [0, 1, 2].map(k => pt(idx ? idx.getScalar(t * 3 + k) : t * 3 + k));
        const d = (B[2] - C[2]) * (A[0] - C[0]) + (C[0] - B[0]) * (A[2] - C[2]);
        if (Math.abs(d) < 1e-12) continue;
        const l1 = ((B[2] - C[2]) * (cx - C[0]) + (C[0] - B[0]) * (cz - C[2])) / d, l2 = ((C[2] - A[2]) * (cx - C[0]) + (A[0] - C[0]) * (cz - C[2])) / d;
        if (l1 < 0 || l2 < 0 || l1 + l2 > 1) continue;
        best = Math.max(best, l1 * A[1] + l2 * B[1] + (1 - l1 - l2) * C[1]);
      }
    }
  }
  return best === -Infinity ? n.size[1] : +((best - b.min[1]) * n.scale[1]).toFixed(3);
}

// Real-size check: the normalised model must match its target size and sit with its base centre on the
// origin, and nothing may be absurdly small or large for an interior.
function realSizeProblems(pick: Pick, report: InspectReport, n: ReturnType<typeof normalise>): string[] {
  const out: string[] = [];
  if (pick.height && Math.abs(n.size[1] - pick.height) > 0.01) out.push(`height ${n.size[1]} m, wanted ${pick.height} m`);
  if (pick.width && Math.abs(n.size[0] - pick.width) > 0.01) out.push(`width ${n.size[0]} m, wanted ${pick.width} m`);
  if (n.size.some(d => d > (pick.category === 'nature' ? 14 : 4)) || n.size[1] < 0.002) out.push(`implausible size ${n.size.join(' × ')} m`);
  // apply the transform to the raw bounds' corners and check where the box lands
  const b = report.bounds!;
  const c = Math.cos(n.rotationY), s = Math.sin(n.rotationY);
  const xs: number[] = [], ys: number[] = [], zs: number[] = [];
  for (let i = 0; i < 8; i++) {
    const p = [i & 1 ? b.max[0] : b.min[0], i & 2 ? b.max[1] : b.min[1], i & 4 ? b.max[2] : b.min[2]];
    const sx = p[0] * n.scale[0], sy = p[1] * n.scale[1], sz = p[2] * n.scale[2];
    xs.push(sx * c + sz * s + n.offset[0]); ys.push(sy + n.offset[1]); zs.push(-sx * s + sz * c + n.offset[2]);
  }
  const mid = (a: number[]) => (Math.min(...a) + Math.max(...a)) / 2;
  if (Math.abs(Math.min(...ys)) > 0.005 || Math.abs(mid(xs)) > 0.005 || Math.abs(mid(zs)) > 0.005) {
    out.push(`pivot not at the bottom centre (base y ${Math.min(...ys).toFixed(3)}, centre ${mid(xs).toFixed(3)}, ${mid(zs).toFixed(3)})`);
  }
  return out;
}

// What a visitor can do with a model when the user asks for it: lamps switch on and off; small loose things (under
// ~60 cm, not fixed to a wall, not heavy appliances) can be picked up and put down elsewhere.
function interactionsOf(a: { category: string; size: number[]; solid: boolean; mount?: number; tags: string[] }): { interactions?: ('toggle' | 'pickup')[] } {
  const out: ('toggle' | 'pickup')[] = [];
  if (a.category === 'lighting' && !a.tags.includes('ceiling')) out.push('toggle');
  if (!a.solid && a.mount === undefined && Math.max(...a.size) <= 0.6 && !a.tags.includes('heavy') && ['decor', 'lighting'].includes(a.category)) out.push('pickup');
  return out.length ? { interactions: out } : {};
}

// Parametric models: catalogue entries only (their real size here is the default parameters' size).
function parametricAssets(): CatalogAsset[] {
  const assets: CatalogAsset[] = [];
  for (const [name, def] of Object.entries(PARAMETRIC)) {
    const g = buildParametric(name);
    assets.push({
      name, category: def.category, themes: def.themes, aliases: def.aliases, file: '',
      source: PROCEDURAL.id, sourceFile: `parametric:${name}`, sourceUrl: PROCEDURAL.url, author: PROCEDURAL.author,
      licence: 'CC0-1.0', licenceEvidence: 'generated by packages/assets/generate.ts (ours, CC0)',
      tags: def.tags, solid: def.solid, surface: def.surface, triangles: g.parts.length * 12, materials: [],
      model: { scale: [1, 1, 1], rotationY: 0, offset: [0, 0, 0] }, size: g.size,
      generator: name,
      params: [...(def.params.seats ? ['seats'] : []), ...(def.params.size ? ['size'] : []), ...Object.keys(def.params.named ?? {})],
      ...(def.params.named ? { paramInfo: describeParams(def.params) } : {}),
      ...(def.mount !== undefined ? { mount: def.mount } : {}),
      ...(def.wallPiece ? { wallPiece: def.wallPiece } : {}),
      ...(def.openingKind ? { openingKind: def.openingKind } : {}),
      ...(def.interactions ? { interactions: def.interactions } : interactionsOf({ category: def.category, size: g.size, solid: def.solid, mount: def.mount, tags: def.tags })),
    });
  }
  return assets;
}

// ---------- main ----------

async function fromMirror(): Promise<boolean> {
  const config = r2ConfigFromEnv();
  if (!config) return false;
  const r2 = createR2(config);
  const catalogBytes = await r2.get(`${MIRROR_PREFIX}catalog.json`);
  if (!catalogBytes) {
    console.log('  mirror has no catalog yet; building from sources');
    return false;
  }
  const catalog = JSON.parse(new TextDecoder().decode(catalogBytes)) as Catalog;
  await mkdir(MODELS, { recursive: true });
  const files = [...catalog.assets.map(a => a.file), ...catalog.animals.map(b => b.file), ...Object.values(catalog.kitPieces ?? {}).map(p => p.file)];
  for (const file of files) {
    const bytes = await r2.get(`${MIRROR_PREFIX}${file}`);
    if (!bytes) throw new Error(`mirror is missing ${file}; re-run with --from-sources --push`);
    await writeFile(join(HERE, file), bytes);
  }
  await writeFile(CATALOG, JSON.stringify(catalog, null, 2) + '\n');
  console.log(`  pulled ${files.length} models from the mirror`);
  return true;
}

async function fromSources(): Promise<Catalog> {
  await mkdir(MODELS, { recursive: true });
  await mkdir(CACHE, { recursive: true });
  const failures: string[] = [];
  const notes: string[] = [];

  const gate = async (label: string, bytes: Uint8Array) => {
    const report = await inspectGlb(bytes);
    const problems = assertColours(report);
    if (problems.length) failures.push(`${label}: ${problems.join('; ')}`);
    return report;
  };

  console.log('Quaternius animals (FBX -> GLB with fbx2gltf)');
  const animals = await animalBodies(failures, gate);

  console.log('Quaternius Furniture Pack');
  const quat = await quaterniusFiles();
  console.log('Kenney Furniture Kit');
  const kenney = await kenneyFiles();
  console.log('KayKit packs');
  const kaykit = await kaykitPacks();
  console.log('Nature packs');
  const kenneyNature = await natureZip(KENNEY_NATURE, 'Kenney Nature Kit');
  const megakit = await natureZip(MEGAKIT, 'Quaternius Stylized Nature MegaKit');
  console.log('Shapespark and Poly Pizza (downloaded once into .cache/)');

  // Use a real pack model for "generated" items when one exists.
  const realFor = (name: string): { source: 'quaternius' | 'kenney'; file: string } | null => {
    const re = REAL_BEFORE_GENERATED[name];
    if (!re) return null;
    for (const f of quat.keys()) if (re.test(f)) return { source: 'quaternius', file: f };
    for (const f of kenney?.keys() ?? []) if (re.test(f)) return { source: 'kenney', file: f };
    return null;
  };

  const assets: CatalogAsset[] = [];
  for (const original of PICKS) {
    let pick = original;
    if (pick.source === 'procedural') {
      const real = realFor(pick.name);
      if (real) {
        notes.push(`${pick.name}: using ${real.source} "${real.file}" instead of generating (check its size and front)`);
        pick = { ...pick, ...real, height: pick.name === 'fireplace' ? 1.2 : pick.name === 'mantel-clock' ? 0.27 : undefined, width: pick.name === 'paper-sheet' ? 0.21 : undefined };
      }
    }

    let bytes: Uint8Array;
    let sourceUrl: string, author: string, sourceId: string, licenceEvidence: string, sourceFile = pick.file;
    if (pick.source === 'quaternius') {
      const get = quat.get(pick.file);
      if (!get) { failures.push(`${pick.name}: Quaternius has no ${pick.file}.obj`); continue; }
      bytes = await get();
      ({ url: sourceUrl, author, id: sourceId } = QUATERNIUS);
      licenceEvidence = evidence(QUATERNIUS.evidence, pick.name, failures);
    } else if (pick.source === 'kenney') {
      if (!kenney) continue;
      const get = kenney.get(pick.file);
      if (!get) { notes.push(`${pick.name}: Kenney kit has no ${pick.file}.glb (skipped; pick another file in PICKS)`); continue; }
      bytes = await get();
      ({ url: sourceUrl, author, id: sourceId } = KENNEY);
      licenceEvidence = evidence(KENNEY.evidence, pick.name, failures);
    } else if (pick.source === 'shapespark') {
      licenceEvidence = evidence(SHAPESPARK.evidence, pick.name, failures);
      const r = await shapesparkModel(pick.pack as keyof typeof SHAPESPARK.packs, pick.file, pick.name);
      bytes = r.bytes; notes.push(...r.notes);
      ({ url: sourceUrl, author, id: sourceId } = SHAPESPARK);
      sourceFile = `${SHAPESPARK.packs[pick.pack as keyof typeof SHAPESPARK.packs]}#${pick.file}`;
    } else if (pick.source === 'polypizza') {
      licenceEvidence = evidence(`polypizza/${pick.file}.txt`, pick.name, failures);
      if (!existsSync(join(LICENSES, 'polypizza', `${pick.file}.txt`))) continue;
      const r = await polyModel(pick.file, pick.name);
      bytes = r.bytes; notes.push(...r.notes);
      sourceUrl = `https://poly.pizza/m/${pick.file}`; author = POLYPIZZA[pick.file]?.author ?? 'unknown'; sourceId = `polypizza-${pick.file}`;
    } else if (pick.source === 'kaykit') {
      const pack = KAYKIT[pick.pack as KayPack];
      licenceEvidence = evidence(pack.evidence, pick.name, failures);
      const r = await kaykitModel(kaykit, pick.pack as KayPack, pick.file, pick.name);
      if (!r) { notes.push(`${pick.name}: no KayKit ${pick.pack} model matches /${pick.file}/ (skipped)`); continue; }
      bytes = r.bytes; notes.push(...r.notes); sourceFile = r.file;
      ({ url: sourceUrl, author, id: sourceId } = pack);
    } else if (pick.source === 'kenney-nature') {
      if (!kenneyNature) continue;
      licenceEvidence = evidence(KENNEY_NATURE.evidence, pick.name, failures);
      const r = await kenneyNatureModel(kenneyNature, pick);
      if (!r) { notes.push(`${pick.name}: Kenney Nature Kit has no ${pick.file} (skipped)`); continue; }
      bytes = r.bytes; notes.push(...r.notes);
      ({ url: sourceUrl, author, id: sourceId } = KENNEY_NATURE);
    } else if (pick.source === 'megakit') {
      if (!megakit) continue;
      licenceEvidence = evidence(MEGAKIT.evidence, pick.name, failures);
      const path = megakit.models.get(pick.file);
      if (!path) { notes.push(`${pick.name}: the MegaKit has no ${pick.file} (skipped)`); continue; }
      const r = await flatten(await docFromZip(megakit.zip, path, pick.name), { mode: 'mean', name: pick.name });
      bytes = r.bytes; notes.push(...r.notes);
      // its rock texture's mean is a mossy green-grey that snaps to a leaf swatch: `colours['*']` sets every material
      if (pick.colours?.['*']) {
        const doc = await quietIO().readBinary(bytes);
        for (const m of doc.getRoot().listMaterials()) m.setBaseColorFactor(hexLinear(pick.colours['*']));
        bytes = await quietIO().writeBinary(doc);
      }
      ({ url: sourceUrl, author, id: sourceId } = MEGAKIT);
    } else {
      bytes = await generate(pick.file);
      ({ url: sourceUrl, author, id: sourceId } = PROCEDURAL);
      licenceEvidence = 'generated by packages/assets/generate.ts (ours, CC0)';
    }

    const report = await gate(pick.name, bytes);
    const file = `models/${pick.name}.glb`;
    await writeFile(join(HERE, file), bytes);
    const n = normalise(pick, report);
    const sizeProblems = realSizeProblems(pick, report, n);
    if (sizeProblems.length) failures.push(`${pick.name}: ${sizeProblems.join('; ')}`);
    const rest = pick.surface ? pick.top ?? await restHeight(bytes, report, n) : undefined;
    const surfaceHeight = rest !== undefined && n.size[1] - rest > 0.015 ? rest : undefined;
    const trunk = pick.trunk ? +((await trunkWidth(bytes)) * n.scale[0]).toFixed(3) : undefined;
    // anchors are authored in raw model space; store them in the normalised frame layout uses
    const rawAnchors = pick.source === 'procedural' ? GENERATORS[pick.file].anchors : undefined;
    const anchors = rawAnchors && Object.fromEntries(Object.entries(rawAnchors).map(([k, [ax, ay, az]]) => {
      const c = Math.cos(n.rotationY), s = Math.sin(n.rotationY);
      const r4 = (v: number) => +v.toFixed(4);
      return [k, [r4((ax * c + az * s) * n.scale[0] + n.offset[0]), r4(ay * n.scale[1] + n.offset[1]), r4((-ax * s + az * c) * n.scale[2] + n.offset[2])] as [number, number, number]];
    }));
    assets.push({
      name: pick.name,
      category: pick.category,
      themes: pick.themes ?? ['generic'],
      aliases: pick.aliases,
      file,
      source: sourceId,
      sourceFile: pick.source === 'procedural' ? `generated:${pick.file}` : sourceFile,
      sourceUrl,
      author,
      licence: 'CC0-1.0',
      licenceEvidence,
      tags: pick.tags,
      solid: pick.solid ?? true,
      surface: pick.surface ?? false,
      ...(surfaceHeight !== undefined ? { surfaceHeight } : {}),
      triangles: report.triangleCount,
      materials: report.materials.colours.map(c => c.name),
      // their colours (sRGB hex), so build_world can estimate draw calls after the palette merges them
      colours: report.materials.colours.map(c => '#' + c.baseColor.map(v => Math.round((v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055) * 255).toString(16).padStart(2, '0')).join('')),
      model: { scale: n.scale, rotationY: n.rotationY, offset: n.offset },
      size: n.size,
      ...(anchors ? { anchors } : {}),
      ...(pick.mount !== undefined ? { mount: pick.mount } : {}),
      ...(trunk !== undefined ? { trunk } : {}),
      ...interactionsOf({ category: pick.category, size: n.size, solid: pick.solid ?? true, mount: pick.mount, tags: pick.tags }),
    });
  }

  assets.push(...parametricAssets());

  console.log('Building kits (packages/assets/kits/)');
  const kitPieceList = await pullKits(failures, notes);

  for (const note of notes) console.log(`  note: ${note}`);
  if (failures.length) {
    console.error(`\nassets:pull FAILED. ${failures.length} problem(s):\n  - ${failures.join('\n  - ')}\n`);
    process.exit(1);
  }

  const catalog: Catalog = { version: 2, generatedAt: new Date().toISOString(), kenney: kenney !== null, assets, animals, kitPieces: kitPieceList };
  await writeFile(CATALOG, JSON.stringify(catalog, null, 2) + '\n');
  console.log(`\ncatalog.json: ${assets.length} models + ${animals.length} animals${kenney ? '' : ' (no Kenney kit)'}; every model passed the colour and real-size checks`);
  return catalog;
}

async function push(catalog: Catalog) {
  const config = r2ConfigFromEnv();
  if (!config) throw new Error('--push needs R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET');
  const r2 = createR2(config);
  const files = [...catalog.assets.map(a => a.file), ...catalog.animals.map(b => b.file), ...Object.values(catalog.kitPieces ?? {}).map(p => p.file)];
  for (const file of files) await r2.put(`${MIRROR_PREFIX}${file}`, new Uint8Array(await readFile(join(HERE, file))));
  await r2.put(`${MIRROR_PREFIX}catalog.json`, JSON.stringify(catalog, null, 2) + '\n');
  console.log(`pushed ${files.length} models + catalog.json to ${config.bucket}/${MIRROR_PREFIX}`);
}

const args = new Set(process.argv.slice(2));
if (args.has('--kits')) {
  // only the building kits and our parametric models: refresh them in the existing catalogue (after editing a
  // kit's JSON or generate.ts), without the downloads and conversions of a full pull
  await mkdir(MODELS, { recursive: true });
  const catalog = JSON.parse(await readFile(CATALOG, 'utf8')) as Catalog;
  const failures: string[] = [], notes: string[] = [];
  catalog.kitPieces = await pullKits(failures, notes);
  catalog.assets = [...catalog.assets.filter(a => !a.generator), ...parametricAssets()];
  for (const note of notes) console.log(`  note: ${note}`);
  if (failures.length) { console.error(`\nassets:pull --kits FAILED:\n  - ${failures.join('\n  - ')}`); process.exit(1); }
  await writeFile(CATALOG, JSON.stringify(catalog, null, 2) + '\n');
  console.log(`catalog.json: ${Object.keys(catalog.kitPieces).length} kit pieces`);
  process.exit(0);
}
if (!args.has('--from-sources') && !args.has('--push') && await fromMirror()) {
  process.exit(0);
}
const catalog = await fromSources();
if (args.has('--push')) await push(catalog);
