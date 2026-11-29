// Model inspection for the catalogue (setup only), on @gltf-transform/core.
// Reports what assets:pull needs: bounds with node transforms, triangles, clips, meshes and material colours,
// plus assertColours(), the gate that fails a model with no materials or lost colours.
//
// CLI: node packages/assets/inspect.ts model.glb
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO, Logger } from '@gltf-transform/core';
import type { Document } from '@gltf-transform/core';

export interface Bounds { min: [number, number, number]; max: [number, number, number]; size: [number, number, number] }

export interface InspectReport {
  meshes: { name: string; triangles: number }[];
  triangleCount: number;
  animations: { name: string; duration: number }[];
  boneNames: string[];
  bounds: Bounds | null;              // the default scene as it renders at rest (skinned meshes through their joints)
  materials: {
    total: number;
    colours: { name: string; baseColor: [number, number, number]; textured: boolean }[];
    vertexColours: boolean;
    primitivesWithoutMaterial: number;
  };
}

const r4 = (n: number) => Math.round(n * 1e4) / 1e4;

export async function inspectGlb(bytes: Uint8Array): Promise<InspectReport> {
  const doc = await new NodeIO().setLogger(new Logger(Logger.Verbosity.ERROR)).readBinary(bytes); // Kenney's unlit extension is fine to skip
  const root = doc.getRoot();

  const meshes = root.listMeshes().map((mesh, i) => ({
    name: mesh.getName() || `mesh-${i}`,
    triangles: mesh.listPrimitives().reduce((sum, p) => {
      const n = p.getIndices()?.getCount() ?? p.getAttribute('POSITION')?.getCount() ?? 0;
      const mode = p.getMode();
      return sum + (mode === 4 ? Math.floor(n / 3) : mode === 5 || mode === 6 ? Math.max(0, n - 2) : 0);
    }, 0),
  }));

  // Bounds of the model as it renders at rest (see restPoints).
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const v of restPoints(doc)) for (let axis = 0; axis < 3; axis++) { lo[axis] = Math.min(lo[axis], v[axis]); hi[axis] = Math.max(hi[axis], v[axis]); }
  const bounds: Bounds | null = lo.every(Number.isFinite)
    ? { min: lo.map(r4) as Bounds['min'], max: hi.map(r4) as Bounds['max'], size: hi.map((h, i) => r4(h - lo[i])) as Bounds['size'] }
    : null;

  const animations = root.listAnimations().map((anim, i) => {
    let t0 = Infinity, t1 = -Infinity;
    for (const s of anim.listSamplers()) {
      const input = s.getInput();
      if (!input) continue;
      t0 = Math.min(t0, input.getMin([])[0]); t1 = Math.max(t1, input.getMax([])[0]);
    }
    return { name: anim.getName() || `clip-${i}`, duration: Number.isFinite(t1) ? r4(t1 - t0) : 0 };
  });

  const boneNames = [...new Set(root.listSkins().flatMap(s => s.listJoints().map(j => j.getName())))];

  const prims = root.listMeshes().flatMap(m => m.listPrimitives());
  const materials = {
    total: root.listMaterials().length,
    colours: root.listMaterials().map((mat, i) => ({
      name: mat.getName() || `material-${i}`,
      baseColor: mat.getBaseColorFactor().slice(0, 3).map(r4) as [number, number, number],
      textured: mat.getBaseColorTexture() !== null,
    })),
    vertexColours: prims.some(p => p.getAttribute('COLOR_0') !== null),
    primitivesWithoutMaterial: prims.filter(p => p.getMaterial() === null).length,
  };

  return { meshes, triangleCount: meshes.reduce((s, m) => s + m.triangles, 0), animations, boneNames, bounds, materials };
}

type Mat4 = number[];
const mul = (a: Mat4, b: Mat4): Mat4 => {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
};
const apply = (m: Mat4, v: number[]) => [0, 1, 2].map(i => m[i] * v[0] + m[4 + i] * v[1] + m[8 + i] * v[2] + m[12 + i]);

// Every vertex where it renders at rest. Static meshes go through their node's world matrix. Skinned meshes
// go through their joints (joint world matrix × inverse bind matrix, blended by weight): glTF ignores a
// skinned mesh's own node transform, and an armature root may rotate or scale the model (FBX conversions are
// Z-up underneath), so the raw POSITION values alone can be in the wrong frame.
export function restPoints(doc: Document): number[][] {
  const out: number[][] = [];
  const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
  scene?.traverse(node => {
    const mesh = node.getMesh();
    if (!mesh) return;
    const skin = node.getSkin();
    const jointMats = skin ? skin.listJoints().map((j, i) => {
      const ibm = skin.getInverseBindMatrices();
      const inv = ibm ? ibm.getElement(i, []) : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
      return mul(j.getWorldMatrix() as Mat4, inv);
    }) : null;
    const world = node.getWorldMatrix() as Mat4;
    for (const p of mesh.listPrimitives()) {
      const pos = p.getAttribute('POSITION');
      if (!pos) continue;
      const joints = p.getAttribute('JOINTS_0'), weights = p.getAttribute('WEIGHTS_0');
      for (let i = 0; i < pos.getCount(); i++) {
        const v = pos.getElement(i, []);
        if (jointMats && joints && weights) {
          const ji = joints.getElement(i, []), wi = weights.getElement(i, []);
          const acc = [0, 0, 0];
          let total = 0;
          for (let k = 0; k < 4; k++) {
            if (!wi[k]) continue;
            const w = apply(jointMats[ji[k]], v);
            for (let a = 0; a < 3; a++) acc[a] += w[a] * wi[k];
            total += wi[k];
          }
          out.push(total > 0 ? acc.map(x => x / total) : apply(world, v));
        } else {
          out.push(apply(world, v));
        }
      }
    }
  });
  return out;
}

// Returns a list of problems; empty means the model kept its materials and colours.
// "Lost colours" = no texture, no vertex colours, and every material is the same light neutral grey or white
// (OBJ/MTL default Kd 0.64, Blender default 0.8, glTF default 1.0): what a broken export or conversion gives.
export function assertColours(report: InspectReport): string[] {
  const problems: string[] = [];
  const m = report.materials;
  if (m.total === 0) problems.push('no materials');
  if (m.primitivesWithoutMaterial > 0) problems.push(`${m.primitivesWithoutMaterial} primitive(s) have no material`);
  const defaultGrey = (c: InspectReport['materials']['colours'][number]) =>
    !c.textured && Math.max(...c.baseColor) - Math.min(...c.baseColor) < 0.02 && Math.min(...c.baseColor) >= 0.6;
  if (m.total > 0 && !m.vertexColours && m.colours.every(defaultGrey)) {
    problems.push(`every material is untextured light grey/white (${m.colours.map(c => c.baseColor[0]).join(', ')}): colours lost`);
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) { console.error('usage: node packages/assets/inspect.ts model.glb'); process.exit(2); }
  console.log(JSON.stringify(await inspectGlb(new Uint8Array(await readFile(process.argv[2]))), null, 2));
}
