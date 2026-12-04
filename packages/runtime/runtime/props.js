// Places catalogue and generated models from resolved transforms. Each object gets a root group named by its
// id; userData carries id/briefRef so raycasts (hotspots, self-tests) can find what they hit. Materials are
// replaced by the theme palette (style.js), then meshes sharing a material are merged to save draw calls.
import { mergeGeometries } from '../vendor/BufferGeometryUtils.js';

// Our parametric models arrive as parts (boxes, cylinders and free-form triangles, generate.ts); build them, merged per material.
// Parts marked `tint` take the object's tint (a chair's upholstery, a curtain's fabric), double-sided so thin
// fabric reads from both sides.
export function buildParts(THREE, parts, style, tint) {
  const groups = new Map();
  for (const p of parts) {
    let g;
    if (p.kind === 'box') {
      const [x0, y0, z0] = p.min, [x1, y1, z1] = p.max;
      g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0);
      if (p.rotY) g.rotateY(p.rotY);
      g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    } else if (p.kind === 'mesh') {
      // free-form triangles (curved roofs, swept beams): flat-shaded, seen from both sides
      g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(p.tris, 3));
      g.computeVertexNormals();
      g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((p.tris.length / 3) * 2), 2));
    } else {
      g = new THREE.CylinderGeometry(p.radiusTop ?? p.radius, p.radius, p.height, p.segments ?? 16);
      g.translate(0, p.height / 2, 0);
      if (p.axis === 'z') g.rotateX(Math.PI / 2);                        // lie along +z from its base
      g.translate(p.base[0], p.base[1], p.base[2]);
    }
    g.deleteAttribute('uv');
    const tinted = !!(tint && p.tint);
    const two = p.kind === 'mesh';
    const key = tinted ? 'tint' : `${p.color}|${p.flag ?? ''}|${two ? '2' : ''}`;
    if (!groups.has(key)) groups.set(key, { color: p.color, flag: p.flag, tinted, two, geos: [] });
    groups.get(key).geos.push(g.index ? g.toNonIndexed() : g);
  }
  const model = new THREE.Group();
  for (const { color, flag, tinted, two, geos } of groups.values()) {
    const mesh = new THREE.Mesh(mergeGeometries(geos, false), tinted ? style.tintMaterial(tint, { doubleSided: true }) : style.partMaterial(color, flag, { doubleSided: two }));
    if (flag === 'glass') mesh.userData.seeThrough = true;
    model.add(mesh);
  }
  return model;
}

export async function placeProps(THREE, resolved, scene3, load, style) {
  const roots = new Map();
  const gltfs = await Promise.all(resolved.objects.map(o => (o.parts ? null : load(o.file))));
  // a building's kit pieces (walls, windows, roofs from a modular pack): loaded once per file
  const pieceFiles = [...new Set(resolved.objects.flatMap(o => (o.pieces ?? []).map(p => p.file)))];
  const pieceGltfs = new Map(await Promise.all(pieceFiles.map(async f => [f, await load(f)])));

  resolved.objects.forEach((o, i) => {
    const root = new THREE.Group();
    root.name = o.id;
    root.position.set(...o.position);
    root.rotation.y = o.rotationY;
    root.userData = { kind: 'object', id: o.id, briefRef: o.briefRef, solid: o.solid, parent: o.parent, asset: o.asset, size: o.size, mounted: !!o.mounted, structure: !!o.structure, footprint: o.footprint };

    const gltf = gltfs[i];
    let model;
    if (o.parts) {
      model = buildParts(THREE, o.parts, style, o.tint);
      if (o.tint && !o.parts.some(p => p.tint)) tintDominant(model, style.tintMaterial(o.tint));
    } else if (gltf) {
      model = gltf.scene.clone(true);
      model.scale.set(...o.model.scale);
      model.rotation.y = o.model.rotationY;
      model.position.set(...o.model.offset);
      style.restyle(model);
      if (o.tint) tintDominant(model, style.tintMaterial(o.tint));
      mergeByMaterial(THREE, model);
    } else {
      // Load failed (already recorded as an error); show a marker box so the room still reads.
      model = new THREE.Mesh(new THREE.BoxGeometry(...o.size).translate(0, o.size[1] / 2, 0), new THREE.MeshStandardMaterial({ color: '#ff00ff' }));
    }
    if (model && o.pieces?.length) {
      // each piece placed in the object's frame, restyled like any model, then merged per material
      const group = new THREE.Group();
      for (const p of o.pieces) {
        const g = pieceGltfs.get(p.file);
        if (!g) continue;
        const m = g.scene.clone(true);
        m.position.set(...p.position);
        m.rotation.y = p.rotationY;
        m.scale.set(...p.scale);
        group.add(m);
      }
      style.restyle(group);
      mergeByMaterial(THREE, group);
      model.add(group);
    }
    // only big pieces cast sun shadows (tables, cabinets, sofas, tall plants): chairs and small things get their
    // grounding from ambient occlusion and contact shadows, which keeps a 12-chair room inside the phone budget
    const casts = o.size[0] * o.size[2] >= 0.5 || o.size[1] >= 1.2;
    model.traverse(m => { if (m.isMesh) { m.castShadow = casts && !m.userData.seeThrough; m.receiveShadow = true; } });
    root.add(model);
    root.updateMatrixWorld(true);
    scene3.add(root);
    roots.set(o.id, root);
  });

  const merged = mergeStatic(THREE, scene3, resolved, roots);
  addContactShadows(THREE, scene3, resolved);
  return { roots, merged };
}

// Static merge: everything that never moves on its own (all furniture and props; toggle and slider pieces like
// doors, curtains and blinds excepted) is drawn as ONE mesh per shared material, across every model in the world:
// a room of chairs, laptops, notepads, pens and mugs costs a draw call per palette colour, not per thing. Materials
// are already shared (style.js gives every model the same palette materials), so pieces from different packs merge
// together. Each object keeps its own meshes as stand-ins on layer 1, which cameras don't draw but raycasts and the
// self-tests still see, so every object is still itself for hotspots, grounded, noOverlap and the rest.
// Things that can be picked up are merged too; their vertex ranges are recorded, so interact.js can take one out
// (detach: its range collapses and its own meshes show) and put it back where it was set down (attach).
export const PROXY_LAYER = 1;
// Shadows the same way: all static geometry that casts goes into ONE depth-only mesh on this layer, which only the
// sun's shadow camera sees (boot.js), so the shadow pass costs one draw call for every piece of furniture.
export const SHADOW_LAYER = 2;
function mergeStatic(THREE, scene3, resolved, roots) {
  const byMaterial = new Map();          // material uuid -> { material, geos, owners, casts }
  const caster = { geos: [], owners: [] };
  for (const o of resolved.objects) {
    if (o.interact && o.interact.type !== 'pickup') continue;     // opens and closes: stays its own mesh
    const root = roots.get(o.id);
    root.updateMatrixWorld(true);
    root.traverse(m => {
      if (!m.isMesh || m.isSkinnedMesh || Array.isArray(m.material)) return;
      const g = worldGeometry(THREE, m);
      const key = m.material.uuid;
      if (!byMaterial.has(key)) byMaterial.set(key, { material: m.material, geos: [], owners: [], casts: false });
      const e = byMaterial.get(key);
      e.geos.push(g);
      e.owners.push({ id: o.id, proxy: m, count: g.attributes.position.count });
      e.casts ||= m.castShadow;
      if (m.castShadow && !m.material.transparent) { caster.geos.push(g); caster.owners.push({ id: o.id, proxy: m, count: g.attributes.position.count }); }
      m.layers.set(PROXY_LAYER);
    });
  }
  const ranges = new Map();              // object id -> [{ mesh, start, count, proxy }]
  for (const e of byMaterial.values()) {
    const mesh = new THREE.Mesh(mergeGeometries(e.geos, false), e.material);
    mesh.name = 'merged-static';
    mesh.castShadow = false;            // the shadow caster below draws its shadow
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;          // picked-up things move inside it; the room is always in view anyway
    mesh.userData.ignoreRaycast = true;  // raycasts hit each object's own stand-ins instead
    if (e.material.transparent) mesh.userData.seeThrough = true;
    mesh.raycast = () => {};
    scene3.add(mesh);
    let start = 0;
    for (const ow of e.owners) {
      if (!ranges.has(ow.id)) ranges.set(ow.id, []);
      ranges.get(ow.id).push({ mesh, start, count: ow.count, proxy: ow.proxy });
      start += ow.count;
    }
  }
  if (caster.geos.length) {
    const mesh = new THREE.Mesh(mergeGeometries(caster.geos, false), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
    mesh.name = 'merged-shadow-caster';
    mesh.layers.set(SHADOW_LAYER);
    mesh.castShadow = true;
    mesh.receiveShadow = false;
    mesh.frustumCulled = false;
    mesh.userData.ignoreRaycast = true;
    mesh.raycast = () => {};
    scene3.add(mesh);
    let start = 0;
    for (const ow of caster.owners) {
      if (!ranges.has(ow.id)) ranges.set(ow.id, []);
      ranges.get(ow.id).push({ mesh, start, count: ow.count, proxy: ow.proxy, shadow: true });
      start += ow.count;
    }
  }
  return {
    meshes: byMaterial.size,
    detach(id) {
      for (const r of ranges.get(id) ?? []) {
        const pos = r.mesh.geometry.attributes.position;
        for (let i = r.start; i < r.start + r.count; i++) pos.setXYZ(i, 0, -1000, 0);   // degenerate: nothing drawn
        pos.needsUpdate = true;
        r.proxy.layers.set(0);
        if (r.shadow) r.proxy.castShadow = true;                   // while carried it casts its own
      }
    },
    attach(id) {
      roots.get(id)?.updateMatrixWorld(true);
      for (const r of ranges.get(id) ?? []) {
        const g = worldGeometry(THREE, r.proxy);
        const pos = r.mesh.geometry.attributes.position, nor = r.mesh.geometry.attributes.normal;
        pos.array.set(g.attributes.position.array, r.start * 3);
        nor.array.set(g.attributes.normal.array, r.start * 3);
        pos.needsUpdate = nor.needsUpdate = true;
        r.proxy.layers.set(PROXY_LAYER);
      }
    },
  };
}
// a mesh's geometry in world space, positions and normals only, not indexed, as plain 32-bit floats (packs store
// them differently, quantized, normalized or interleaved; merging needs them all alike)
function worldGeometry(THREE, m) {
  const g = m.geometry.clone().applyMatrix4(m.matrixWorld);
  if (!g.attributes.normal) g.computeVertexNormals();
  const flat = g.index ? g.toNonIndexed() : g;
  const out = new THREE.BufferGeometry();
  for (const name of ['position', 'normal']) {
    const a = flat.attributes[name], arr = new Float32Array(a.count * 3);
    for (let i = 0; i < a.count; i++) { arr[i * 3] = a.getX(i); arr[i * 3 + 1] = a.getY(i); arr[i * 3 + 2] = a.getZ(i); }
    out.setAttribute(name, new THREE.Float32BufferAttribute(arr, 3));
  }
  return out;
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
    const geos = meshes.map(m => {
      const g = m.geometry.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, m.matrixWorld));
      // palette materials carry no textures: keep only what lighting needs, so every piece merges
      for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
      if (!g.attributes.normal) g.computeVertexNormals();
      return g.index ? g.toNonIndexed() : g;
    });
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

// Give the material that covers the most triangles (a chair's upholstery, a cabinet's body) the accent colour.
function tintDominant(model, tinted) {
  const tris = new Map();
  model.traverse(obj => {
    if (!obj.isMesh || Array.isArray(obj.material)) return;
    const count = obj.geometry.index ? obj.geometry.index.count / 3 : obj.geometry.attributes.position.count / 3;
    tris.set(obj.material, (tris.get(obj.material) ?? 0) + count);
  });
  let best = null, max = -1;
  for (const [mat, n] of tris) if (n > max) { best = mat; max = n; }
  if (!best) return;
  model.traverse(obj => { if (obj.isMesh && obj.material === best) obj.material = tinted; });
}

// Soft dark ellipses under floor furniture and animals, merged into one mesh (one draw call).
function addContactShadows(THREE, scene3, resolved) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 4, 32, 32, 32);
  grad.addColorStop(0, 'rgba(0,0,0,0.35)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  const tex = new THREE.CanvasTexture(c);

  const geos = [];
  const add = (x, z, w, d, rot) => geos.push(new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2).rotateY(rot).translate(x, 0.004, z));
  for (const o of resolved.objects) {
    if (o.parent || o.mounted || o.size[1] < 0.1 || o.interact) continue;
    add(o.position[0], o.position[2], o.size[0] * 1.2, o.size[2] * 1.2, o.rotationY);
  }
  for (const a of resolved.animals) add(a.position[0], a.position[2], a.footprint[0] * 1.2, a.footprint[1] * 1.2, a.rotationY);
  if (!geos.length) return;
  const mesh = new THREE.Mesh(mergeGeometries(geos, false), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
  mesh.name = 'contact-shadows';
  mesh.renderOrder = 1;
  mesh.userData.ignoreRaycast = true;
  mesh.raycast = () => {};
  scene3.add(mesh);
}
