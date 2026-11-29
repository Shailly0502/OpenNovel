// Models we generate ourselves (setup only, @gltf-transform/core): fireplace (with an opening for the fire),
// paper sheet and mantel clock. Low-poly boxes in flat colours, matching the Kenney/Quaternius look.
// Each model's base centre is at the origin and its front faces +z. Licence: ours, CC0.
import { Document, NodeIO } from '@gltf-transform/core';

type Box = { min: [number, number, number]; max: [number, number, number]; color: string };

// glTF colours are linear; hex values are sRGB.
export const srgbToLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const hexToLinear = (hex: string): [number, number, number, number] => {
  const [r, g, b] = [1, 3, 5].map(i => srgbToLinear(parseInt(hex.slice(i, i + 2), 16) / 255));
  return [r, g, b, 1];
};

// One GLB from coloured boxes: one primitive per colour, flat-shaded.
async function boxesToGlb(name: string, boxes: Box[]): Promise<Uint8Array> {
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

const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: string): Box =>
  ({ min: [x0, y0, z0], max: [x1, y1, z1], color });

// Victorian chimneypiece: stone surround with an open firebox (0.76 m wide, 0.72 m tall) for a fire to sit in.
function fireplaceBoxes(): Box[] {
  const stone = '#cfc5b2', shelf = '#6a2e28', soot = '#2b221e', hearth = '#8c8174', iron = '#26221f';
  const W = 1.5, D = 0.42, open = 0.76, openH = 0.72, H = 1.2;
  const side = (W - open) / 2;
  return [
    box(-W / 2 - 0.1, 0, -D / 2, W / 2 + 0.1, 0.04, D / 2 + 0.38, hearth),                   // hearth slab
    box(-W / 2, 0.04, -D / 2, -W / 2 + side, H - 0.08, D / 2, stone),                       // left jamb
    box(W / 2 - side, 0.04, -D / 2, W / 2, H - 0.08, D / 2, stone),                         // right jamb
    box(-W / 2 + side, 0.04 + openH, -D / 2, W / 2 - side, H - 0.08, D / 2, stone),         // lintel
    box(-W / 2 - 0.06, H - 0.08, -D / 2, W / 2 + 0.06, H, D / 2 + 0.08, shelf),             // mantel shelf
    box(-open / 2, 0.04, -D / 2, open / 2, 0.04 + openH, -D / 2 + 0.06, soot),              // firebox back
    box(-open / 2 + 0.08, 0.04, -D / 2 + 0.1, open / 2 - 0.08, 0.1, D / 2 - 0.08, iron),     // grate
  ];
}

function paperSheetBoxes(): Box[] {
  return [box(-0.105, 0, -0.1485, 0.105, 0.004, 0.1485, '#f1ead8')]; // A4-ish, cream; tint per scene
}

function mantelClockBoxes(): Box[] {
  const wood = '#5a2a22', face = '#f2ead6', brass = '#b8923a';
  return [
    box(-0.15, 0, -0.06, 0.15, 0.03, 0.06, wood),          // plinth
    box(-0.12, 0.03, -0.05, 0.12, 0.22, 0.05, wood),       // case
    box(-0.07, 0.07, 0.05, 0.07, 0.19, 0.06, face),        // dial
    box(-0.075, 0.065, 0.055, 0.075, 0.07, 0.065, brass),  // bezel bottom
    box(-0.06, 0.22, -0.04, 0.06, 0.27, 0.04, wood),       // top
  ];
}

// `anchors` are in the raw model's frame; assets:pull converts them to the normalised frame.
export const GENERATORS: Record<string, { boxes: () => Box[]; anchors?: Record<string, [number, number, number]> }> = {
  fireplace: { boxes: fireplaceBoxes, anchors: { fire: [0, 0.1, 0] } },   // centre of the firebox floor
  'paper-sheet': { boxes: paperSheetBoxes },
  'mantel-clock': { boxes: mantelClockBoxes },
};

export async function generate(name: string): Promise<Uint8Array> {
  const gen = GENERATORS[name];
  if (!gen) throw new Error(`no generator "${name}"`);
  return boxesToGlb(name, gen.boxes());
}
