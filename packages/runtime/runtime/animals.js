// Freezes animal rigs and applies tints.
// Every animal is a rigged model sampled at one frame of one clip and never updated again (freezeRig); `scale`
// and `tint` let one model cover several breeds. Animals keep their own colours (softened to the palette's
// roughness) rather than snapping to the theme palette, so a dog never turns office-blue.
import * as THREE from '../vendor/three.module.min.js';
import { clone } from '../vendor/SkeletonUtils.js';

export function freezeRig(gltf, { clip = 'Idle', t = 0.4 }) {
  const body = clone(gltf.scene);                     // own skeleton per animal
  const mixer = new THREE.AnimationMixer(body);
  const anim = THREE.AnimationClip.findByName(gltf.animations, clip);
  if (anim) {
    mixer.clipAction(anim).play();
    mixer.setTime(t * anim.duration);                 // sample one frame
  }
  body.updateMatrixWorld(true);                       // never update the mixer again
  return body;
}

const skinnedOf = model => { const out = []; model.traverse(o => { if (o.isSkinnedMesh) out.push(o); }); return out; };
function worldBox(meshes) {
  const box = new THREE.Box3();
  for (const m of meshes) {
    m.computeBoundingBox();
    box.union(m.boundingBox.clone().applyMatrix4(m.matrixWorld));
  }
  return box;
}

// root (placed in the room) > mount (normalises size) > body (the frozen pose, turned to face +z)
function makeRig(gltf, a) {
  const body = freezeRig(gltf, { clip: a.clip, t: a.t });
  body.traverse(o => { if (o.isSkinnedMesh) { o.frustumCulled = false; o.castShadow = true; o.receiveShadow = true; } }); // posed vertices leave the bind-pose bounds
  body.rotation.y = a.modelRotationY ?? 0;
  const root = new THREE.Group(), mount = new THREE.Group();
  root.add(mount);
  mount.add(body);
  return { root, mount, model: body };
}

// Scale the mount so the posed body is `height` tall, centred over the root, feet on the floor.
function normaliseHeight(rig, height) {
  rig.root.updateMatrixWorld(true);
  const box = worldBox(skinnedOf(rig.model));
  const h = box.max.y - box.min.y;
  if (h > 0.01) rig.mount.scale.multiplyScalar(height / h);
  rig.root.updateMatrixWorld(true);
  const b = worldBox(skinnedOf(rig.model));
  rig.mount.position.x -= (b.min.x + b.max.x) / 2;
  rig.mount.position.z -= (b.min.z + b.max.z) / 2;
  rig.mount.position.y -= b.min.y;
  rig.root.updateMatrixWorld(true);
}

// One tint recolours the whole animal (fur or feathers); very dark tints are lifted so it still reads.
function applyTint(model, hex, floor = 0) {
  model.traverse(obj => {
    if (!obj.isSkinnedMesh) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    const next = mats.map(m => {
      const c = m.clone();
      c.color = new THREE.Color(hex);
      if (floor) {
        const hsl = c.color.getHSL({}, THREE.SRGBColorSpace);
        if (hsl.l < floor) c.color.setHSL(hsl.h, hsl.s, floor, THREE.SRGBColorSpace);
      }
      c.map = null;
      return c;
    });
    obj.material = Array.isArray(obj.material) ? next : next[0];
  });
}

export async function placeAnimals(resolved, scene3, load, style) {
  const roots = new Map();
  for (const a of resolved.animals) {
    const gltf = await load(a.file);
    if (!gltf) continue;
    const rig = makeRig(gltf, a);
    normaliseHeight(rig, a.height);
    style.soften(rig.model);
    if (a.tint) applyTint(rig.model, a.tint, a.tintFloor ?? 0);
    const root = rig.root;
    root.name = a.id;
    root.position.set(a.position[0], 0, a.position[2]);
    root.rotation.y = a.rotationY;
    root.userData = { kind: 'animal', id: a.id, briefRef: a.briefRef, rig };
    root.updateMatrixWorld(true);
    scene3.add(root);
    roots.set(a.id, root);
  }
  return { roots };
}
