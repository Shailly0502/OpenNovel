// Places catalogue models from resolved transforms. Each object gets a root group named by its id;
// userData carries id/canonRef so raycasts (hotspots, self-tests) can find what they hit.
import { mergeGeometries } from '../vendor/BufferGeometryUtils.js';

export async function placeProps(THREE, resolved, scene3, load) {
  const roots = new Map();
  const gltfs = await Promise.all(resolved.objects.map(o => load(o.file)));

  resolved.objects.forEach((o, i) => {
    const root = new THREE.Group();
    root.name = o.id;
    root.position.set(...o.position);
    root.rotation.y = o.rotationY;
    root.userData = { kind: 'object', id: o.id, canonRef: o.canonRef, solid: o.solid, parent: o.parent, asset: o.asset, size: o.size };

    const gltf = gltfs[i];
    let model;
    if (gltf) {
      model = gltf.scene.clone(true);
      model.scale.set(...o.model.scale);
      model.rotation.y = o.model.rotationY;
      model.position.set(...o.model.offset);
      litMaterials(THREE, model);
      mergeByMaterial(THREE, model);
      if (o.tint) tintDominant(THREE, model, o.tint);
    } else {
      // Load failed (already recorded as an error); show a marker box so the room still reads.
      model = new THREE.Mesh(new THREE.BoxGeometry(...o.size).translate(0, o.size[1] / 2, 0), new THREE.MeshStandardMaterial({ color: '#ff00ff' }));
    }
    root.add(model);
    root.updateMatrixWorld(true);
    scene3.add(root);
    roots.set(o.id, root);
  });

  addContactShadows(THREE, scene3, resolved);
  return { roots };
}

// Kenney models use KHR_materials_unlit, which GLTFLoader turns into MeshBasicMaterial: it ignores the
// room's lights and glows flat at night. Swap each for a lit material with the same colour and texture.
const litCache = new WeakMap();
function litMaterials(THREE, model) {
  model.traverse(obj => {
    if (!obj.isMesh || !obj.material?.isMeshBasicMaterial) return;
    const basic = obj.material;
    if (!litCache.has(basic)) {
      litCache.set(basic, new THREE.MeshStandardMaterial({
        name: basic.name, color: basic.color, map: basic.map, vertexColors: basic.vertexColors,
        transparent: basic.transparent, opacity: basic.opacity, side: basic.side, roughness: 0.85, metalness: 0,
      }));
    }
    obj.material = litCache.get(basic);
  });
}

// Merge a model's meshes that share a material into one mesh each (fewer draw calls, same look).
function mergeByMaterial(THREE, model) {
  model.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(model.matrixWorld).invert();
  const groups = new Map();
  model.traverse(obj => {
    if (!obj.isMesh || obj.isSkinnedMesh || Array.isArray(obj.material)) return;
    const key = obj.material.uuid;
    if (!groups.has(key)) groups.set(key, { material: obj.material, meshes: [] });
    groups.get(key).meshes.push(obj);
  });
  const merged = [];
  for (const { material, meshes } of groups.values()) {
    if (meshes.length < 2) continue;
    const geos = meshes.map(m => m.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld)));
    const names = geos.map(g => Object.keys(g.attributes).sort().join(','));
    if (new Set(names).size !== 1 || new Set(geos.map(g => !!g.index)).size !== 1) continue; // incompatible; keep as is
    const geo = mergeGeometries(geos, false);
    if (!geo) continue;
    for (const m of meshes) m.removeFromParent();
    merged.push(new THREE.Mesh(geo, material));
  }
  // merged geometry is in model space, so it hangs off an identity child of the model
  if (merged.length) {
    const holder = new THREE.Group();
    holder.matrixAutoUpdate = false;
    holder.matrix.identity();
    for (const m of merged) holder.add(m);
    model.add(holder);
  }
}

// Recolour the material that covers the most triangles (the letter's paper, a chair's upholstery).
function tintDominant(THREE, model, hex) {
  const tris = new Map();
  model.traverse(obj => {
    if (!obj.isMesh) return;
    const count = obj.geometry.index ? obj.geometry.index.count / 3 : obj.geometry.attributes.position.count / 3;
    tris.set(obj.material, (tris.get(obj.material) ?? 0) + count);
  });
  let best = null, max = -1;
  for (const [mat, n] of tris) if (n > max) { best = mat; max = n; }
  if (!best) return;
  const tinted = best.clone();
  tinted.color = new THREE.Color(hex);
  tinted.map = null;
  model.traverse(obj => { if (obj.isMesh && obj.material === best) obj.material = tinted; });
}

// Soft dark ellipses under floor furniture and characters, merged into one mesh (one draw call).
function addContactShadows(THREE, scene3, resolved) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 4, 32, 32, 32);
  grad.addColorStop(0, 'rgba(0,0,0,0.55)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);

  const geos = [];
  const add = (x, z, w, d, rot) => {
    const p = new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2).rotateY(rot).translate(x, 0.004, z);
    geos.push(p);
  };
  for (const o of resolved.objects) {
    if (o.parent || o.size[1] < 0.1) continue;
    add(o.position[0], o.position[2], o.size[0] * 1.25, o.size[2] * 1.25, o.rotationY);
  }
  for (const ch of resolved.characters) add(ch.position[0], ch.position[2], 0.8, 0.8, 0);
  if (!geos.length) return;
  const mesh = new THREE.Mesh(mergeGeometries(geos, false), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
  mesh.name = 'contact-shadows';
  mesh.renderOrder = 1;
  mesh.userData.ignoreRaycast = true;
  mesh.raycast = () => {};
  scene3.add(mesh);
}
