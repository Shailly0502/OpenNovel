// Self-tests run inside the world (window.__world.runSelfTests()).
//   canon.<item>  each key prop and mustShow accessory exists and a ray from the hero camera hits it
//   grounded      a ray down from each object's base finds a surface within 2 cm
//   noOverlap     solid objects' boxes overlap less than 2 cm; nothing pokes through walls
//   walkable      a 1.0 m wide path from spawn reaches the door and every character
//   characterHeight every person is inside their age group's heights (child 1.00–1.45, teen 1.45–1.75, adult 1.55–1.95 m)
//   heroClearance no character or furniture within 1.5 m of the hero camera
//   floorSpace    furniture footprints cover at most 35% of the floor
//   heroFacing    the closest thing in the hero shot is not a character's back
//   heroBrightness hero shot mean luminance 0.08–0.80, and no character's silhouette near-black (< 0.10)
//   headRatio     guard against toddler proportions: head height / character height ≤ 0.36 (children 0.42)
//                 (head = vertices the Head bone drives); raw KayKit is ~0.48, the adult preset ~0.32
//   animalSize    each animal within ±30% of its catalogue size, unless the canon says it's big or small
//   budgets       draw calls < 100, triangles < 300k
//   noErrors      no console or page errors, no failed model loads
import { wallFrame } from './room.js';

const TOL = 0.02;
const cm = m => Math.round(m * 100);

export function createSelfTests({ THREE, scene3, renderer, cam, resolved, canon, world }) {
  let parts = null;
  const ray = new THREE.Raycaster();

  const rootOf = obj => {
    let o = obj;
    while (o && !(o.userData && (o.userData.kind === 'object' || o.userData.kind === 'character'))) o = o.parent;
    return o;
  };
  const labelOf = obj => {
    const r = rootOf(obj);
    if (r) return r.userData.id;
    if (obj.name === 'floor') return 'the floor';
    return obj.name?.startsWith('room-') ? 'the room' : obj.name || 'something';
  };
  const castable = h => h.object.visible && !h.object.userData.ignoreRaycast;
  const isUnder = (obj, ancestor) => { for (let o = obj; o; o = o.parent) if (o === ancestor) return true; return false; };

  const heroCamera = () => {
    const c = resolved.cameras.hero;
    const hc = new THREE.PerspectiveCamera(c.fov, 1280 / 720, 0.05, 60);
    hc.position.set(...c.position);
    hc.lookAt(...c.target);
    hc.updateMatrixWorld(true);
    hc.updateProjectionMatrix();
    return hc;
  };

  // Points on the target's actual surface: up to 48 vertices spread over its meshes, in world space.
  function surfaceSamples(targetObjects) {
    const meshes = [];
    for (const t of targetObjects) t.traverse(o => { if (o.isMesh && !o.isSkinnedMesh && o.visible) meshes.push(o); });
    const out = [];
    const per = Math.max(4, Math.ceil(48 / Math.max(1, meshes.length)));
    for (const m of meshes) {
      const pos = m.geometry.attributes.position;
      const step = Math.max(1, Math.floor(pos.count / per));
      for (let i = 0; i < pos.count; i += step) out.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld));
    }
    return out;
  }

  // Visible from the hero camera = some point on the target's surface is inside the hero frame and the first
  // thing a ray to it hits belongs to the target.
  function visibleFromHero(targetObjects, hc) {
    const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(hc.projectionMatrix, hc.matrixWorldInverse));
    const samples = surfaceSamples(targetObjects);
    if (!samples.length) return { pass: false, detail: 'has no geometry' };
    let inFrame = 0, blocker = null;
    for (const p of samples) {
      if (!frustum.containsPoint(p)) continue;
      inFrame++;
      const dir = p.clone().sub(hc.position);
      const dist = dir.length();
      ray.set(hc.position, dir.normalize());
      ray.far = dist + 0.5;
      const hit = ray.intersectObjects(scene3.children, true).find(castable);
      if (hit && targetObjects.some(t => isUnder(hit.object, t))) return { pass: true, detail: 'visible in the hero shot' };
      if (hit && !blocker) blocker = labelOf(hit.object);
    }
    if (!inFrame) return { pass: false, detail: 'is outside the hero shot; move hero or the object' };
    return { pass: false, detail: `is hidden behind ${blocker ?? 'something'} from the hero camera` };
  }

  function canonTests(results) {
    const hc = heroCamera();
    const roots = [...parts.props.roots.values(), ...parts.characters.roots.values()];
    for (const p of canon.props.filter(p => p.key)) {
      const name = `canon.props.${p.id}`;
      const targets = roots.filter(r => r.userData.canonRef === `props.${p.id}`);
      if (!targets.length) { results[name] = { pass: false, detail: `${p.name}: missing; no object has canonRef "props.${p.id}"` }; continue; }
      const v = visibleFromHero(targets, hc);
      results[name] = { pass: v.pass, detail: `${p.name} ${v.detail}` };
    }
    for (const ch of canon.characters) {
      for (const item of ch.mustShow ?? []) {
        const name = `canon.characters.${ch.id}.${item}`;
        const root = roots.find(r => r.userData.canonRef === `characters.${ch.id}`);
        if (!root) { results[name] = { pass: false, detail: `${ch.name}: missing; no character has canonRef "characters.${ch.id}"` }; continue; }
        const meshes = [];
        root.traverse(o => { if (o.isMesh && o.userData.accessory === item) meshes.push(o); });
        if (!meshes.length) { results[name] = { pass: false, detail: `${ch.name} has no "${item}" accessory` }; continue; }
        const v = visibleFromHero(meshes, hc);
        results[name] = { pass: v.pass, detail: `${ch.name}'s ${item} ${v.detail}` };
      }
    }
  }

  function grounded() {
    const problems = [];
    const down = new THREE.Vector3(0, -1, 0);
    const items = [...parts.props.roots.values(), ...parts.characters.roots.values()];
    for (const root of items) {
      const box = new THREE.Box3().setFromObject(root);
      if (box.isEmpty()) continue;
      const base = box.min.y;
      const c = box.getCenter(new THREE.Vector3());
      ray.set(new THREE.Vector3(c.x, box.max.y + 0.05, c.z), down);
      ray.far = box.max.y + 1;
      const parentRoot = root.userData.parent ? parts.props.roots.get(root.userData.parent) : null;
      const hits = ray.intersectObjects(scene3.children, true).filter(h => castable(h) && !isUnder(h.object, root) && !h.object.userData.lightFixture);
      let verdict = null;
      for (const h of hits) {
        const y = h.point.y;
        if (y > base + TOL) {
          const support = parentRoot ? isUnder(h.object, parentRoot) : h.object.name === 'floor';
          if (support) { verdict = `${root.userData.id} sinks ${cm(y - base)} cm into ${labelOf(h.object)}`; break; }
          continue; // something else above the base in this column (e.g. a shelf overhead)
        }
        if (base - y > TOL) verdict = `${root.userData.id} floats ${cm(base - y)} cm above ${labelOf(h.object)}`;
        break;
      }
      if (!hits.length) verdict = `${root.userData.id} has nothing under it`;
      if (verdict) problems.push(verdict);
    }
    return { pass: problems.length === 0, detail: problems.join('; ') || 'everything rests on a surface' };
  }

  // Oriented footprint (x/z) and height range of a root, from its geometry in its own frame.
  function footprint(root) {
    root.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
    const local = new THREE.Box3();
    root.traverse(o => {
      if (!o.isMesh || !o.visible || o.userData.ignoreRaycast) return;
      if (o.isSkinnedMesh) o.computeBoundingBox(); else if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      const bb = (o.isSkinnedMesh ? o.boundingBox : o.geometry.boundingBox).clone();
      local.union(bb.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld)));
    });
    const lc = local.getCenter(new THREE.Vector3());
    const wc = lc.clone().applyMatrix4(root.matrixWorld);
    const rot = root.rotation.y;
    return {
      // local box is in the root's own units; the root may be scaled (characters are slimmed)
      id: root.userData.id, cx: wc.x, cz: wc.z, hw: (local.max.x - local.min.x) / 2 * root.scale.x, hd: (local.max.z - local.min.z) / 2 * root.scale.z, rot,
      y0: wc.y - (local.max.y - local.min.y) / 2, y1: wc.y + (local.max.y - local.min.y) / 2,
    };
  }
  const corners = f => {
    const ax = [Math.cos(f.rot), -Math.sin(f.rot)], az = [Math.sin(f.rot), Math.cos(f.rot)];
    return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([sx, sz]) => [f.cx + ax[0] * f.hw * sx + az[0] * f.hd * sz, f.cz + ax[1] * f.hw * sx + az[1] * f.hd * sz]);
  };
  // Separating-axis test on two oriented rectangles; returns penetration depth (0 if apart).
  function penetration(a, b) {
    const ca = corners(a), cb = corners(b);
    let min = Infinity;
    for (const f of [a, b]) for (const axis of [[Math.cos(f.rot), -Math.sin(f.rot)], [Math.sin(f.rot), Math.cos(f.rot)]]) {
      const proj = pts => pts.map(p => p[0] * axis[0] + p[1] * axis[1]);
      const pa = proj(ca), pb = proj(cb);
      const overlap = Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb));
      if (overlap <= 0) return 0;
      min = Math.min(min, overlap);
    }
    return min;
  }

  function noOverlap() {
    const problems = [];
    const solids = [...parts.props.roots.values()].filter(r => r.userData.solid).map(footprint);
    const people = [...parts.characters.roots.values()].map(footprint);
    const all = [...solids, ...people];
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const a = all[i], b = all[j];
      if (Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) <= TOL) continue;
      const d = penetration(a, b);
      if (d > TOL) problems.push(`${a.id} and ${b.id} overlap by ${cm(d)} cm`);
    }
    const [W, , D] = resolved.room.size;
    for (const f of all) {
      for (const [x, z] of corners(f)) {
        const over = Math.max(Math.abs(x) - W / 2, Math.abs(z) - D / 2);
        if (over > TOL) {
          const wall = Math.abs(x) - W / 2 > Math.abs(z) - D / 2 ? (x > 0 ? 'east' : 'west') : (z > 0 ? 'south' : 'north');
          problems.push(`${f.id} pokes ${cm(over)} cm through the ${wall} wall`);
          break;
        }
      }
    }
    return { pass: problems.length === 0, detail: problems.join('; ') || 'nothing clips' };
  }

  function walkable() {
    // the 1.0 m path starts 0.7 m inside the door (same entry as the compiler's blockedPath check);
    // the reader's spawn must sit on or right beside it
    const f = wallFrame(resolved.door.wall, resolved.room.size);
    const door = resolved.door.position;
    const reach = parts.collision.flood(door[0] + f.n[0] * 0.7, door[2] + f.n[1] * 0.7);
    const problems = [];
    if (!reach.size) problems.push('the doorway is blocked: no 1.0 m path starts at the door');
    const sp = resolved.cameras.spawn.position;
    if (reach.size && ![parts.collision.cell(sp[0], sp[2]), ...parts.collision.ring(sp[0], sp[2], 0.5)].some(k => reach.has(k))) problems.push('the spawn point is cut off from the 1.0 m path');
    for (const c of resolved.characters) {
      const ring = parts.collision.ring(c.position[0], c.position[2], Math.max(...c.footprint) / 2 + 0.6);
      if (!ring.some(k => reach.has(k))) problems.push(`can't walk up to ${c.id}`);
    }
    return { pass: problems.length === 0, detail: problems.join('; ') || 'a 1.0 m path from spawn reaches the door and every character' };
  }

  const resolvedChar = id => resolved.characters.find(c => c.id === id);
  const skinnedBox = root => {
    const box = new THREE.Box3();
    root.traverse(o => { if (o.isSkinnedMesh) { o.computeBoundingBox(); box.union(o.boundingBox.clone().applyMatrix4(o.matrixWorld)); } });
    return box;
  };

  // People only, each against their age group's range (carried in scene.resolved.json).
  function characterHeight() {
    const problems = [], heights = [];
    for (const root of parts.characters.roots.values()) {
      const c = resolvedChar(root.userData.id);
      if (!c || c.species !== 'human') continue;
      const box = skinnedBox(root);
      const h = box.max.y - box.min.y;
      const [lo, hi] = c.heightRange ?? [1.55, 1.95];
      heights.push(`${c.id} ${h.toFixed(2)} m (${c.ageGroup ?? 'adult'})`);
      if (h < lo || h > hi) problems.push(`${c.id} is ${h.toFixed(2)} m tall (a ${c.ageGroup ?? 'adult'} needs ${lo}–${hi} m)`);
    }
    return { pass: problems.length === 0, detail: problems.join('; ') || heights.join(', ') || 'no people' };
  }

  function headRatio() {
    const problems = [], ratios = [];
    for (const root of parts.characters.roots.values()) {
      const c = resolvedChar(root.userData.id);
      if (!c || c.species !== 'human') continue;
      const total = skinnedBox(root);
      const head = root.userData.headBox();
      if (head.isEmpty()) { problems.push(`${c.id}: no Head bone vertices found`); continue; }
      const r = (head.max.y - head.min.y) / (total.max.y - total.min.y);
      const max = c.headRatioMax ?? 0.36;
      ratios.push(`${c.id} ${r.toFixed(2)}`);
      if (r > max) problems.push(`${c.id}'s head is ${Math.round(r * 100)}% of its height (limit ${Math.round(max * 100)}% for a ${c.ageGroup ?? 'adult'}; is the body's proportions preset missing?)`);
    }
    return { pass: problems.length === 0, detail: problems.join('; ') || ratios.join(', ') || 'no people' };
  }

  // Animals within ±30% of their catalogue size (height and length), times the scene's scale only when the
  // canon gives a size ("a very large dog").
  function animalSize() {
    const problems = [], sizes = [];
    for (const root of parts.characters.roots.values()) {
      const c = resolvedChar(root.userData.id);
      if (!c || c.species !== 'animal' || !c.catalogSize) continue;
      const box = skinnedBox(root);
      const f = footprint(root);
      const h = box.max.y - box.min.y, len = 2 * Math.max(f.hw, f.hd);
      const k = c.sizeFromCanon ? c.height / c.catalogSize[1] : 1;
      const wantH = c.catalogSize[1] * k, wantL = Math.max(c.catalogSize[0], c.catalogSize[2]) * k;
      sizes.push(`${c.id} ${h.toFixed(2)} m tall, ${len.toFixed(2)} m long`);
      for (const [what, got, want] of [['tall', h, wantH], ['long', len, wantL]]) {
        if (Math.abs(got / want - 1) > 0.3) problems.push(`${c.id} is ${got.toFixed(2)} m ${what}, ${Math.round((got / want) * 100)}% of the ${(want).toFixed(2)} m expected${c.sizeFromCanon ? '' : ' (no canon fact says it is big or small)'}`);
      }
    }
    return { pass: problems.length === 0, detail: problems.join('; ') || sizes.join(', ') || 'no animals' };
  }

  // Brightness of the hero shot as rendered: mean luminance in a sane range, and no character's silhouette
  // near-black. Each silhouette is found by rendering just that character, in white, into a mask.
  const LUMA_RANGE = [0.08, 0.8], SILHOUETTE_MIN = 0.1;
  function heroBrightness() {
    const hc = heroCamera();
    const gl = renderer.getContext();
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const w = size.x, h = size.y;
    renderer.render(scene3, hc);
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);          // right after rendering, same task
    const lum = i => (0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]) / 255;
    let sum = 0, n = 0;
    for (let i = 0; i < px.length; i += 16) { sum += lum(i); n++; }
    const mean = sum / n;

    const rt = new THREE.WebGLRenderTarget(w, h);
    const white = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const mask = new Uint8Array(w * h * 4);
    const prevClear = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha();
    const bg = scene3.background;
    const problems = [], notes = [];
    for (const root of parts.characters.roots.values()) {
      root.traverse(o => o.layers.enable(5));
      hc.layers.set(5);
      scene3.overrideMaterial = white;
      scene3.background = null;
      renderer.setRenderTarget(rt);
      renderer.setClearColor(0x000000, 1);
      renderer.clear();
      renderer.render(scene3, hc);
      renderer.readRenderTargetPixels(rt, 0, 0, w, h, mask);
      renderer.setRenderTarget(null);
      root.traverse(o => o.layers.disable(5));
      let s = 0, k = 0;
      for (let i = 0; i < mask.length; i += 4) if (mask[i] > 128) { s += lum(i); k++; }
      if (k < 200) { notes.push(`${root.userData.id} not in the shot`); continue; }
      const m = s / k;
      notes.push(`${root.userData.id} ${m.toFixed(2)}`);
      if (m < SILHOUETTE_MIN) problems.push(`${root.userData.id} is near-black in the hero shot (luminance ${m.toFixed(2)}, needs ≥ ${SILHOUETTE_MIN})`);
    }
    scene3.overrideMaterial = null;
    scene3.background = bg;
    renderer.setClearColor(prevClear, prevAlpha);
    rt.dispose(); white.dispose();
    renderer.render(scene3, cam);
    if (mean < LUMA_RANGE[0]) problems.unshift(`the hero shot is too dark (mean luminance ${mean.toFixed(2)}, needs ≥ ${LUMA_RANGE[0]})`);
    if (mean > LUMA_RANGE[1]) problems.unshift(`the hero shot is washed out (mean luminance ${mean.toFixed(2)}, needs ≤ ${LUMA_RANGE[1]})`);
    return { pass: problems.length === 0, detail: problems.join('; ') || `mean luminance ${mean.toFixed(2)}; ${notes.join(', ') || 'no characters'}` };
  }

  // The closest thing in the hero shot must not be a character's back.
  function heroFacing() {
    const hc = heroCamera();
    const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(hc.projectionMatrix, hc.matrixWorldInverse));
    const [cx, , cz] = resolved.cameras.hero.position;
    const seen = [];
    const consider = (root, kind) => {
      const f = footprint(root);
      if (!frustum.containsPoint(new THREE.Vector3(f.cx, (f.y0 + f.y1) / 2, f.cz))) return;
      seen.push({ id: root.userData.id, kind, d: distToFootprint(cx, cz, f), root });
    };
    for (const root of parts.characters.roots.values()) consider(root, 'character');
    for (const root of parts.props.roots.values()) if (root.userData.solid) consider(root, 'object');
    if (!seen.length) return { pass: true, detail: 'nothing in front of the hero camera' };
    seen.sort((a, b) => a.d - b.d);
    const near = seen[0];
    if (near.kind !== 'character') return { pass: true, detail: `closest is ${near.id} at ${near.d.toFixed(2)} m` };
    const r = near.root.rotation.y;
    const to = new THREE.Vector2(cx - near.root.position.x, cz - near.root.position.z).normalize();
    const dot = Math.sin(r) * to.x + Math.cos(r) * to.y;              // 1 = facing the camera
    if (dot < -0.3) return { pass: false, detail: `the back of ${near.id} is the closest thing to the hero camera (${near.d.toFixed(2)} m)` };
    return { pass: true, detail: `closest is ${near.id} at ${near.d.toFixed(2)} m, ${dot > 0.3 ? 'facing the camera' : 'side-on'}` };
  }

  function heroClearance() {
    const [cx, , cz] = resolved.cameras.hero.position;
    const near = [...[...parts.props.roots.values()].filter(r => r.userData.solid), ...parts.characters.roots.values()]
      .map(r => { const f = footprint(r); return { id: f.id, d: distToFootprint(cx, cz, f) }; })
      .sort((a, b) => a.d - b.d);
    const bad = near.filter(n => n.d < 1.5);
    return { pass: bad.length === 0, detail: bad.length ? bad.map(n => `${n.id} is ${n.d.toFixed(2)} m from the hero camera`).join('; ') + ' (needs 1.5 m)' : `nearest is ${near[0]?.id ?? 'nothing'} at ${near[0]?.d.toFixed(2) ?? '-'} m` };
  }

  function floorSpace() {
    const [W, , D] = resolved.room.size;
    const area = [...parts.props.roots.values()].filter(r => r.userData.solid).map(footprint).reduce((a, f) => a + 4 * f.hw * f.hd, 0);
    const cover = area / (W * D);
    return { pass: cover <= 0.35, detail: `furniture covers ${Math.round(cover * 100)}% of the floor (limit 35%)` };
  }

  function distToFootprint(x, z, f) {
    const dx = x - f.cx, dz = z - f.cz;
    const lx = dx * Math.cos(f.rot) - dz * Math.sin(f.rot);
    const lz = dx * Math.sin(f.rot) + dz * Math.cos(f.rot);
    return Math.hypot(Math.max(0, Math.abs(lx) - f.hw), Math.max(0, Math.abs(lz) - f.hd));
  }

  function budgets() {
    const hc = heroCamera();
    renderer.render(scene3, hc);
    const calls = renderer.info.render.calls, tris = renderer.info.render.triangles;
    renderer.render(scene3, cam);
    const pass = calls < 100 && tris < 300000;
    return { pass, detail: `${calls} draw calls (limit 100), ${tris} triangles (limit 300000)` };
  }

  return {
    attach(p) { parts = p; },
    run() {
      if (!parts) return { ready: { pass: false, detail: 'the world is still loading' } };
      const results = {};
      canonTests(results);
      results.grounded = grounded();
      results.noOverlap = noOverlap();
      results.walkable = walkable();
      results.characterHeight = characterHeight();
      results.headRatio = headRatio();
      results.animalSize = animalSize();
      results.heroClearance = heroClearance();
      results.heroFacing = heroFacing();
      results.floorSpace = floorSpace();
      results.budgets = budgets();
      results.heroBrightness = heroBrightness();
      results.noErrors = { pass: world.errors.length === 0, detail: world.errors.slice(0, 5).join(' | ') || 'no errors' };
      return results;
    },
  };
}
