// Setup-only (assets:pull): turn any glTF into a flat-coloured GLB the palette step can work with.
//
// Many CC0 packs colour their models from a texture: one gradient atlas for a whole pack (KayKit), a small colour
// map (newer Kenney and Poly Pizza models), or photo textures (Shapespark). The runtime's palette step replaces
// each *material* with the nearest palette colour, so an atlas model would come out one flat colour. This bakes
// the texture into the geometry instead:
//   - 'atlas': every triangle takes the texture colour at its centre (UV), triangles are grouped by colour, and
//     each group becomes its own flat material: a KayKit table gets a wood top and dark legs, as drawn.
//   - 'mean':  each material takes its texture's average colour (photo textures, where per-triangle samples
//     would only be noise).
// The result has no textures (small files), one primitive per colour, world transforms applied, and keeps each
// material's double-sidedness and alpha mode. Only one node subtree can be kept (`only`), for packs that ship
// many models in one file.
import { createRequire } from 'node:module';
import type { Document as GltfDocument, Node as GltfNode, Texture } from '@gltf-transform/core';

const require = createRequire(import.meta.url);
export type BakeMode = 'atlas' | 'mean';

interface Image { w: number; h: number; px: Uint8Array | Buffer }   // RGBA, row 0 at the top

function decode(tex: Texture): Image | null {
  const bytes = tex.getImage();
  if (!bytes) return null;
  const mime = tex.getMimeType();
  if (mime === 'image/png' || (bytes[0] === 0x89 && bytes[1] === 0x50)) {
    const { PNG } = require('pngjs') as { PNG: { sync: { read(b: Buffer): { width: number; height: number; data: Buffer } } } };
    const png = PNG.sync.read(Buffer.from(bytes));
    return { w: png.width, h: png.height, px: png.data };
  }
  if (mime === 'image/jpeg' || (bytes[0] === 0xff && bytes[1] === 0xd8)) {
    const jpeg = require('jpeg-js') as { decode(b: Buffer, o: object): { width: number; height: number; data: Uint8Array } };
    const img = jpeg.decode(Buffer.from(bytes), { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 1024 });
    return { w: img.width, h: img.height, px: img.data };
  }
  return null;                                     // webp/ktx2: not supported; the material colour is used
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

function sample(img: Image, u: number, v: number): [number, number, number, number] {
  const x = Math.min(img.w - 1, Math.max(0, Math.floor((((u % 1) + 1) % 1) * img.w)));
  const y = Math.min(img.h - 1, Math.max(0, Math.floor((((v % 1) + 1) % 1) * img.h)));
  const i = (y * img.w + x) * 4;
  return [img.px[i] / 255, img.px[i + 1] / 255, img.px[i + 2] / 255, img.px[i + 3] / 255];
}

function mean(img: Image): [number, number, number] {
  let r = 0, g = 0, b = 0, n = 0;
  const step = Math.max(1, Math.floor((img.w * img.h) / 4096));
  for (let k = 0; k < img.w * img.h; k += step) {
    const i = k * 4;
    if (img.px[i + 3] < 128) continue;
    r += toLinear(img.px[i] / 255); g += toLinear(img.px[i + 1] / 255); b += toLinear(img.px[i + 2] / 255); n++;
  }
  return n ? [r / n, g / n, b / n] : [0.8, 0.8, 0.8];
}

interface Group { color: [number, number, number]; doubleSided: boolean; alpha: 'OPAQUE' | 'MASK' | 'BLEND'; opacity: number; pos: number[]; nor: number[]; name: string }

export interface FlattenResult { bytes: Uint8Array; triangles: number; colours: number; notes: string[] }

// `only`: keep just the node with this name (and its children); `maxColours`: merge the closest colours until
// at most this many remain (fewer materials, fewer draw calls).
export async function flatten(doc: GltfDocument, opts: { mode: BakeMode; only?: string | RegExp; maxColours?: number; name: string }): Promise<FlattenResult> {
  const { Document, NodeIO } = await import('@gltf-transform/core');
  const notes: string[] = [];
  const images = new Map<Texture, Image | null>();
  const imageOf = (t: Texture) => { if (!images.has(t)) images.set(t, decode(t)); return images.get(t)!; };
  const groups = new Map<string, Group>();
  const maxColours = opts.maxColours ?? 10;

  const keep = (n: GltfNode): boolean => {
    if (!opts.only) return true;
    const test = (x: GltfNode) => (typeof opts.only === 'string' ? x.getName() === opts.only : (opts.only as RegExp).test(x.getName()));
    for (let p: GltfNode | null = n; p; p = p.getParentNode()) if (test(p)) return true;
    return false;
  };

  let found = 0;
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh || !keep(node)) continue;
    found++;
    const m = node.getWorldMatrix();
    // normal matrix: inverse transpose of the upper 3×3 (uniform scale is the common case; this handles both)
    const a = [m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]];
    const det = a[0] * (a[4] * a[8] - a[5] * a[7]) - a[3] * (a[1] * a[8] - a[2] * a[7]) + a[6] * (a[1] * a[5] - a[2] * a[4]);
    const inv = [
      (a[4] * a[8] - a[5] * a[7]) / det, (a[2] * a[7] - a[1] * a[8]) / det, (a[1] * a[5] - a[2] * a[4]) / det,
      (a[5] * a[6] - a[3] * a[8]) / det, (a[0] * a[8] - a[2] * a[6]) / det, (a[2] * a[3] - a[0] * a[5]) / det,
      (a[3] * a[7] - a[4] * a[6]) / det, (a[1] * a[6] - a[0] * a[7]) / det, (a[0] * a[4] - a[1] * a[3]) / det,
    ];
    for (const prim of mesh.listPrimitives()) {
      if (prim.getMode() !== 4) continue;          // triangles only
      const P = prim.getAttribute('POSITION'), N = prim.getAttribute('NORMAL'), UV = prim.getAttribute('TEXCOORD_0'), C = prim.getAttribute('COLOR_0');
      if (!P) continue;
      const idx = prim.getIndices();
      const tri = idx ? idx.getCount() / 3 : P.getCount() / 3;
      const mat = prim.getMaterial();
      const f = mat?.getBaseColorFactor() ?? [1, 1, 1, 1];
      const tex = mat?.getBaseColorTexture() ?? null;
      const img = tex ? imageOf(tex) : null;
      if (tex && !img) notes.push(`${opts.name}: texture ${tex.getMimeType()} not readable; used the material colour`);
      const meanCol = img && opts.mode === 'mean' ? mean(img) : null;
      const alpha = (mat?.getAlphaMode() ?? 'OPAQUE') as Group['alpha'];
      const doubleSided = mat?.getDoubleSided() ?? false;
      const v = [0, 0, 0], n = [0, 0, 0], uv = [0, 0], c = [0, 0, 0, 0];
      for (let t = 0; t < tri; t++) {
        const ids = [0, 1, 2].map(k => (idx ? idx.getScalar(t * 3 + k) : t * 3 + k));
        // the triangle's colour (linear)
        let col: [number, number, number] = [f[0], f[1], f[2]];
        if (meanCol) col = [meanCol[0] * f[0], meanCol[1] * f[1], meanCol[2] * f[2]];
        else if (img && UV) {
          let su = 0, sv = 0;
          for (const i of ids) { UV.getElement(i, uv); su += uv[0]; sv += uv[1]; }
          const s = sample(img, su / 3, sv / 3);
          col = [toLinear(s[0]) * f[0], toLinear(s[1]) * f[1], toLinear(s[2]) * f[2]];
        }
        if (C) {
          let r = 0, g = 0, b = 0;
          for (const i of ids) { C.getElement(i, c); r += c[0]; g += c[1]; b += c[2]; }
          col = [col[0] * r / 3, col[1] * g / 3, col[2] * b / 3];
        }
        // group by colour (sRGB, 1/24 steps) and material flags
        const q = col.map(x => Math.round(toSrgb(Math.min(1, Math.max(0, x))) * 24)).join(',');
        const key = `${q}|${doubleSided ? 2 : 1}|${alpha}`;
        let g = groups.get(key);
        if (!g) groups.set(key, g = { color: [0, 0, 0], doubleSided, alpha, opacity: f[3] ?? 1, pos: [], nor: [], name: mat?.getName() || 'mat' });
        g.color[0] += col[0]; g.color[1] += col[1]; g.color[2] += col[2];
        for (const i of ids) {
          P.getElement(i, v);
          g.pos.push(m[0] * v[0] + m[4] * v[1] + m[8] * v[2] + m[12], m[1] * v[0] + m[5] * v[1] + m[9] * v[2] + m[13], m[2] * v[0] + m[6] * v[1] + m[10] * v[2] + m[14]);
          if (N) {
            N.getElement(i, n);
            const nx = inv[0] * n[0] + inv[1] * n[1] + inv[2] * n[2], ny = inv[3] * n[0] + inv[4] * n[1] + inv[5] * n[2], nz = inv[6] * n[0] + inv[7] * n[1] + inv[8] * n[2];
            const l = Math.hypot(nx, ny, nz) || 1;
            g.nor.push(nx / l, ny / l, nz / l);
          }
        }
      }
    }
  }
  if (!found) throw new Error(`${opts.name}: no mesh ${opts.only ? `under a node named ${opts.only}` : ''}`);

  // average each group's colour, then merge the closest pairs (in sRGB) down to maxColours
  let list = [...groups.values()].map(g => { const k = g.pos.length / 9; g.color = [g.color[0] / k, g.color[1] / k, g.color[2] / k]; return g; });
  const dist = (x: Group, y: Group) => Math.hypot(...x.color.map((c, i) => toSrgb(c) - toSrgb(y.color[i])));
  while (list.length > maxColours) {
    let best = [0, 1], d = Infinity;
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      if (list[i].doubleSided !== list[j].doubleSided || list[i].alpha !== list[j].alpha) continue;
      const k = dist(list[i], list[j]);
      if (k < d) { d = k; best = [i, j]; }
    }
    if (d === Infinity) break;
    const [i, j] = best, A = list[i], B = list[j];
    const wa = A.pos.length, wb = B.pos.length;
    A.color = A.color.map((c, k) => (c * wa + B.color[k] * wb) / (wa + wb)) as Group['color'];
    A.pos.push(...B.pos); A.nor.push(...B.nor);
    list = list.filter((_, k) => k !== j);
  }

  const out = new Document();
  const buffer = out.createBuffer();
  const mesh = out.createMesh(opts.name);
  let triangles = 0;
  list.forEach((g, k) => {
    const prim = out.createPrimitive()
      .setAttribute('POSITION', out.createAccessor().setType('VEC3').setArray(new Float32Array(g.pos)).setBuffer(buffer));
    if (g.nor.length === g.pos.length) prim.setAttribute('NORMAL', out.createAccessor().setType('VEC3').setArray(new Float32Array(g.nor)).setBuffer(buffer));
    const hex = g.color.map(c => Math.round(toSrgb(Math.min(1, c)) * 255).toString(16).padStart(2, '0')).join('');
    // (blended glass keeps its opacity, so it stays see-through)
    const material = out.createMaterial(`${opts.name}-${k}-${hex}`)
      .setBaseColorFactor([g.color[0], g.color[1], g.color[2], g.alpha === 'BLEND' ? g.opacity : 1]).setRoughnessFactor(0.9).setMetallicFactor(0)
      .setDoubleSided(g.doubleSided).setAlphaMode(g.alpha === 'BLEND' ? 'BLEND' : 'OPAQUE');
    mesh.addPrimitive(prim.setMaterial(material));
    triangles += g.pos.length / 9;
  });
  out.createScene(opts.name).addChild(out.createNode(opts.name).setMesh(mesh));
  if (list.some(g => g.alpha === 'MASK')) notes.push(`${opts.name}: had alpha-cutout materials (leaves drawn as cards?): check it by eye`);
  return { bytes: await new NodeIO().writeBinary(out), triangles, colours: list.length, notes };
}
