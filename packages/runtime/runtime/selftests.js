// Self-tests run inside the world (window.__world.runSelfTests()).
//   brief.<item>   each mustShow item exists and a ray from the hero camera hits it (in a building, or from the
//                  cutaway overview when it's in another room)
//   briefCounts    every count in the brief matches what's in the world (12 chairs means 12 chairs)
//   grounded       a ray down from each object's base finds a surface within 2 cm
//   noOverlap      solid objects' boxes overlap less than 2 cm; nothing pokes through walls
//   walkable       a 1.0 m wide path from spawn reaches every room, the door and every animal
//   roomsConnected buildings: rooms don't overlap, every connection's doorway lines up in both rooms, and every
//                  room can be reached on foot through the doorways
//   floorSpace     furniture footprints cover at most 35% of the floor
//   heroClearance  nothing large fills the near third of the hero shot: no solid thing nearer than a third of the
//                  way to what the camera looks at covers more than 15% of the frame (and none within 0.6 m)
//   heroBrightness hero shot mean luminance 0.08–0.80, and no mustShow item near-black (< 0.10)
//   animalSize     each animal within ±30% of its catalogue size, unless the brief item says it's big or small
//   budgets        draw calls < 100, triangles < 300k (rooms); exteriors 200 / 600k
//   noVoid         rooms with windows: the sky dome encloses every camera, and looking down through each window
//                  meets scenery (ground or skyline) rather than empty space; exteriors: every camera looking out
//                  all round, level and a little down, meets scenery
//   containment    exteriors: on foot from spawn the visitor stays inside the walkable area (and can't leave by
//                  the gate)
//   edgeVisible    exteriors: every stretch of the boundary has a visible edge object (no invisible walls)
//   noErrors       no console or page errors, no failed model loads
import { wallFrame, roomById } from './rooms.js';

const TOL = 0.02;
const GROUND_TOL = 0.03;            // standing on the ground, a path, stepping stones or a platform: ±3 cm
const cm = m => Math.round(m * 100);

export function createSelfTests({ THREE, scene3, renderer, cam, resolved, brief, world }) {
  let parts = null;
  const ray = new THREE.Raycaster();
  ray.layers.enableAll();               // batched copies keep their own stand-ins on layer 1 (props.js)

  const rootOf = obj => {
    let o = obj;
    while (o && !(o.userData && (o.userData.kind === 'object' || o.userData.kind === 'animal'))) o = o.parent;
    return o;
  };
  const labelOf = obj => {
    const r = rootOf(obj);
    if (r) return r.userData.id;
    if (obj.name === 'floor') return 'the floor';
    return obj.name?.startsWith('room-') ? 'the room' : obj.name || 'something';
  };
  const castable = h => h.object.visible && !h.object.userData.ignoreRaycast;
  // what blocks a view: everything solid, not glass
  const blocksView = h => castable(h) && !h.object.userData.seeThrough;
  const isUnder = (obj, ancestor) => { for (let o = obj; o; o = o.parent) if (o === ancestor) return true; return false; };
  const allRoots = () => [...parts.props.roots.values(), ...parts.animals.roots.values()];

  // which room a placed thing is in
  const roomOfId = new Map([...resolved.objects, ...resolved.animals].map(t => [t.id, roomById(resolved, t.room)]));
  const roomOf = idOrRoot => roomOfId.get(typeof idOrRoot === 'string' ? idOrRoot : idOrRoot.userData.id) ?? resolved.rooms[0];

  const heroCamera = (name = 'hero') => {
    const c = resolved.cameras[name];
    const hc = new THREE.PerspectiveCamera(c.fov, 1280 / 720, 0.05, 160);
    hc.position.set(...c.position);
    hc.lookAt(...c.target);
    hc.updateMatrixWorld(true);
    hc.updateProjectionMatrix();
    return hc;
  };

  // Points on the target's actual surface: up to 48 vertices spread over its meshes, in world space.
  function surfaceSamples(targetObjects) {
    const meshes = [];
    for (const t of targetObjects) t.traverse(o => { if (o.isMesh && !o.isSkinnedMesh && o.visible && !o.userData.ignoreRaycast) meshes.push(o); });
    const out = [];
    const per = Math.max(4, Math.ceil(48 / Math.max(1, meshes.length)));
    for (const m of meshes) {
      const pos = m.geometry.attributes.position;
      const step = Math.max(1, Math.floor(pos.count / per));
      for (let i = 0; i < pos.count; i += step) out.push(new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld));
    }
    // skinned meshes (animals): their posed bounding box corners and centre
    for (const t of targetObjects) t.traverse(o => {
      if (!o.isSkinnedMesh) return;
      o.computeBoundingBox();
      const b = o.boundingBox.clone().applyMatrix4(o.matrixWorld);
      out.push(b.getCenter(new THREE.Vector3()));
      for (let i = 0; i < 8; i++) out.push(new THREE.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z).lerp(b.getCenter(new THREE.Vector3()), 0.3));
    });
    return out;
  }

  // Visible from the hero camera = some point on the target's surface is inside the hero frame and the first
  // thing a ray to it hits belongs to the target.
  function visibleFromHero(targetObjects, hc, opts = {}) {
    // a cutaway sees through ceilings, and through everything above its clip height (the storeys above)
    // in a cutaway the ceilings hide, except those below the storey shown (boot.js onCutaway)
    const hidden = u => u.ceiling && !(opts.clipY !== undefined && u.ceilingTop !== undefined && u.ceilingTop < opts.clipY - 0.5);
    const view = opts.cutaway ? h => blocksView(h) && !hidden(h.object.userData) && !(opts.clipY !== undefined && h.point.y > opts.clipY) : blocksView;
    const label = opts.cutaway ? 'the overview' : 'the hero shot';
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
      const hit = ray.intersectObjects(scene3.children, true).find(view);
      if (hit && targetObjects.some(t => isUnder(hit.object, t))) return { pass: true, detail: `visible in ${label}` };
      if (hit && !blocker) blocker = labelOf(hit.object);
    }
    if (!inFrame) return { pass: false, detail: `is outside ${label}; move hero or the object` };
    return { pass: false, detail: `is hidden behind ${blocker ?? 'something'} from ${opts.cutaway ? 'the overview' : 'the hero camera'}` };
  }

  function briefTests(results) {
    const hc = heroCamera();
    for (const item of brief.items.filter(i => i.mustShow)) {
      const name = `brief.${item.id}`;
      const targets = allRoots().filter(r => r.userData.briefRef === item.id);
      const room = resolved.rooms.find(r => r.briefRef === item.id);
      if (!targets.length && room) { results[name] = { pass: true, detail: `${item.what}: the ${room.id} room (${room.size[0]} × ${room.size[2]} m), shown in the overview` }; continue; }
      if (!targets.length) { results[name] = { pass: false, detail: `${item.what}: missing; nothing in the world has briefRef "${item.id}"` }; continue; }
      // every thing the item names must be in the world ("laptops, notepads and pens": a pen too, not just a laptop)
      const ids = new Set(targets.map(r => r.userData.id));
      const absent = (resolved.mustShowParts?.[item.id] ?? []).filter(p => !p.ids.some(id => ids.has(id))).map(p => p.thing);
      if (absent.length) { results[name] = { pass: false, detail: `${item.what}: no ${absent.join(', no ')} in the world (each thing the user asked for needs its own object with briefRef "${item.id}")` }; continue; }
      let v = visibleFromHero(targets, hc);
      // in a building, something in another room can't be in the hero shot: the cutaway overview must show it
      // (with storeys, each storey's cutaway: orbit-2 the ground, floor-1 and floor-2 the others)
      for (const name of ['orbit-2', 'floor-1', 'floor-2']) {
        const c = resolved.cameras[name];
        if (v.pass || !c?.cutaway) continue;
        const over = visibleFromHero(targets, heroCamera(name), { cutaway: true, clipY: c.clipY });
        if (over.pass) v = over;
      }
      // in an exterior, what stands inside the hall is checked from the hall's doorway
      if (!v.pass && resolved.cameras.inside && targets.every(t => !roomOf(t).outdoor)) {
        const inside = visibleFromHero(targets, heroCamera('inside'));
        if (inside.pass) v = { pass: true, detail: 'visible from the hall\'s doorway (inside the hall)' };
      }
      results[name] = { pass: v.pass, detail: `${item.what} ${v.detail}` };
    }
    const counts = Object.entries(brief.counts ?? {});
    if (counts.length) {
      const problems = [], ok = [];
      for (const [key, want] of counts) {
        const got = allRoots().filter(r => r.userData.briefRef === key).length;
        if (got !== want) problems.push(`${got} ${key} in the world, the brief says ${want}`);
        else ok.push(`${got} ${key}`);
      }
      results.briefCounts = { pass: problems.length === 0, detail: problems.join('; ') || ok.join(', ') };
    }
  }

  // Ground surfaces: floors and outdoor ground (named 'floor', paths and stepping stones included), anything tagged
  // as a walk-on surface, and architecture (a hall's platform, deck and steps).
  const isGround = obj => {
    for (let o = obj; o; o = o.parent) if (o.name === 'floor' || ['floor', 'path', 'platform'].includes(o.userData.surface) || o.userData.structure) return true;
    return false;
  };
  // An object's feet: its vertices within 2 cm of its lowest point, one per 5 cm cell (at most 24).
  function feetOf(root, minY) {
    const cells = new Map(), v = new THREE.Vector3();
    root.updateMatrixWorld(true);
    root.traverse(m => {
      if (!m.isMesh || m.userData.ignoreRaycast) return;
      const pos = m.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
        if (v.y > minY + 0.02) continue;
        const key = `${Math.round(v.x / 0.05)},${Math.round(v.z / 0.05)}`;
        if (!cells.has(key)) cells.set(key, { x: v.x, y: v.y, z: v.z });
      }
    });
    // nudged 1 cm in toward the middle, so a foot on the very edge of its mesh still looks at what it stands on
    const box = new THREE.Box3().setFromObject(root), c = box.getCenter(new THREE.Vector3());
    const all = [...cells.values()].map(f => { const d = Math.hypot(c.x - f.x, c.z - f.z) || 1, k = Math.min(0.01, d) / d; return { x: f.x + (c.x - f.x) * k, y: f.y, z: f.z + (c.z - f.z) * k }; });
    const step = Math.max(1, Math.ceil(all.length / 24));
    return all.filter((_, i) => i % step === 0);
  }

  function grounded() {
    const problems = [];
    const down = new THREE.Vector3(0, -1, 0);
    for (const root of allRoots()) {
      if (root.userData.structure) continue;          // architecture (a hall's shell) stands on its own footing
      const box = new THREE.Box3().setFromObject(root);
      if (box.isEmpty()) continue;
      if (root.userData.mounted) {
        // hangs on a wall: its back must be flush with a wall of its room
        const r = roomOf(root), [RW, , RD] = r.size, ox = r.position[0], oz = r.position[2];
        const gap = Math.min(ox + RW / 2 - box.max.x, box.min.x - (ox - RW / 2), oz + RD / 2 - box.max.z, box.min.z - (oz - RD / 2));
        if (gap > 0.03) problems.push(`${root.userData.id} hangs ${cm(gap)} cm off the wall`);
        continue;
      }
      // Each foot (the item's lowest points, on a 5 cm grid) against the top of what's right under it. Ground
      // surfaces (floors, outdoor ground, paths, stepping stones, a hall's platform and deck) hold within ±3 cm;
      // things on a parent within TOL. A thing straddling a path (a torii) stands on its posts, not on the path.
      const parentRoot = root.userData.parent ? parts.props.roots.get(root.userData.parent) : null;
      const tol = parentRoot ? TOL : GROUND_TOL;
      let verdict = null;
      for (const foot of feetOf(root, box.min.y)) {
        ray.set(new THREE.Vector3(foot.x, box.max.y + 0.05, foot.z), down);
        ray.far = box.max.y + 1;
        const hits = ray.intersectObjects(scene3.children, true).filter(h => castable(h) && !isUnder(h.object, root) && !h.object.userData.lightFixture);
        let v = `${root.userData.id} has nothing under it`;
        for (const h of hits) {
          const y = h.point.y;
          if (y > foot.y + tol) {
            const support = parentRoot ? isUnder(h.object, parentRoot) : isGround(h.object);
            if (support) { v = `${root.userData.id} sinks ${cm(y - foot.y)} cm into ${labelOf(h.object)}`; break; }
            continue; // something else above the foot in this column (e.g. a shelf overhead)
          }
          v = foot.y - y > tol ? `${root.userData.id} floats ${cm(foot.y - y)} cm above ${labelOf(h.object)}` : null;
          break;
        }
        if (v) { verdict = v; break; }
      }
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
    // a tree is solid only at its trunk (the canopy overhangs): that footprint, at the root's own position
    const fp = root.userData.footprint;
    if (fp) return { id: root.userData.id, cx: root.position.x, cz: root.position.z, hw: fp[0] / 2, hd: fp[1] / 2, rot, y0: wc.y - (local.max.y - local.min.y) / 2, y1: wc.y + (local.max.y - local.min.y) / 2 };
    return {
      // local box is in the root's own units; the root may be scaled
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
    const animals = [...parts.animals.roots.values()].map(footprint);
    const all = [...solids, ...animals];
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const a = all[i], b = all[j];
      if (Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) <= TOL) continue;
      const d = penetration(a, b);
      if (d > TOL) problems.push(`${a.id} and ${b.id} overlap by ${cm(d)} cm`);
    }
    for (const f of all) {
      const r = roomOf(f.id), [W, , D] = r.size;
      if (r.outdoor) {
        // outdoors: inside the walkable area, and off the hall's platform
        const out = corners(f).some(([wx, wz]) => { const x = (wx - r.position[0]) / (W / 2), z = (wz - r.position[2]) / (D / 2); return r.shape === 'round' ? x * x + z * z > 1 + TOL : Math.max(Math.abs(x) - 1, Math.abs(z) - 1) * Math.min(W, D) / 2 > TOL; });
        if (out) problems.push(`${f.id} stands past the edge of the walkable area`);
        for (const p of resolved.exterior?.platforms ?? []) {
          const d = penetration(f, { cx: p.x, cz: p.z, hw: p.w / 2, hd: p.d / 2, rot: 0 });
          if (d > TOL) problems.push(`${f.id} runs ${cm(d)} cm into the ${p.room}'s platform`);
        }
        continue;
      }
      for (const [wx, wz] of corners(f)) {
        const x = wx - r.position[0], z = wz - r.position[2];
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
    // the visitor's spawn must sit on or right beside it
    const f = wallFrame(resolved.door.wall, [1, 1, 1]);
    const door = resolved.door.position;
    const reach = parts.collision.flood(door[0] + f.n[0] * 0.7, door[2] + f.n[1] * 0.7);
    const problems = [];
    if (!reach.size) problems.push('the doorway is blocked: no 1.0 m path starts at the door');
    const sp = resolved.cameras.spawn.position;
    if (reach.size && ![parts.collision.cell(sp[0], sp[2]), ...parts.collision.ring(sp[0], sp[2], 0.5)].some(k => reach.has(k))) problems.push('the spawn point is cut off from the 1.0 m path');
    for (const c of resolved.animals) {
      const ring = parts.collision.ring(c.position[0], c.position[2], Math.max(...c.footprint) / 2 + 0.6, roomOfId.get(c.id)?.level ?? 0);
      if (!ring.some(k => reach.has(k))) problems.push(`can't walk up to ${c.id}`);
    }
    const unreached = resolved.rooms.filter(r => ![...reach].some(k => inRoom(parts.collision.centre(k), r)));
    if (reach.size && resolved.rooms.length > 1) for (const r of unreached) problems.push(`can't walk into ${r.id} on a 1.0 m path`);
    return { pass: problems.length === 0, detail: problems.join('; ') || (resolved.rooms.length > 1 ? `a 1.0 m path from spawn reaches all ${resolved.rooms.length} rooms, the door and every animal` : 'a 1.0 m path from spawn reaches the door and every animal') };
  }

  // a collision cell centre [x, z, level] inside room r (on r's storey)
  const inRoom = ([x, z, lv = 0], r, margin = 0) => lv === (r.level ?? 0) && Math.abs(x - r.position[0]) <= r.size[0] / 2 - margin && Math.abs(z - r.position[2]) <= r.size[2] / 2 - margin;

  // Buildings: rooms apart, doorways lined up on both sides, every room reachable on foot.
  function roomsConnected() {
    if (resolved.rooms.length === 1) return { pass: true, detail: 'one room' };
    const problems = [];
    const R = resolved.rooms;
    for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length; j++) {
      const a = R[i], b = R[j];
      if (a.outdoor || b.outdoor) continue;           // a hall stands inside the yard
      if ((a.level ?? 0) !== (b.level ?? 0)) continue; // one above the other
      const ox = Math.min(a.position[0] + a.size[0] / 2, b.position[0] + b.size[0] / 2) - Math.max(a.position[0] - a.size[0] / 2, b.position[0] - b.size[0] / 2);
      const oz = Math.min(a.position[2] + a.size[2] / 2, b.position[2] + b.size[2] / 2) - Math.max(a.position[2] - a.size[2] / 2, b.position[2] - b.size[2] / 2);
      if (ox > -0.2 && oz > -0.2) problems.push(`${a.id} and ${b.id} overlap (their walls run into each other)`);
    }
    // a doorway's middle as each room sees it, in world coordinates
    const doorWorld = (room, o) => { const f = wallFrame(o.wall, room.size); return [room.position[0] + f.centre[0] + f.t[0] * o.center - f.n[0] * 0.12, room.position[2] + f.centre[1] + f.t[1] * o.center - f.n[1] * 0.12]; };
    for (const c of resolved.connections) {
      const a = roomById(resolved, c.from), b = roomById(resolved, c.to);
      const oa = a.openings.find(o => o.to === b.id), ob = b.openings.find(o => o.to === a.id);
      if (!oa || !ob) { problems.push(`${c.from} and ${c.to} are connected but ${!oa ? c.from : c.to} has no doorway to the other`); continue; }
      const [ax, az] = doorWorld(a, oa), [bx, bz] = doorWorld(b, ob);
      if (Math.hypot(ax - bx, az - bz) > 0.02 || Math.abs(oa.width - ob.width) > 0.02) problems.push(`the doorway between ${c.from} and ${c.to} doesn't line up (${(Math.hypot(ax - bx, az - bz) * 100).toFixed(0)} cm apart)`);
    }
    // on foot, the visitor's own body (not the 1.0 m path): every room is reachable from the spawn point
    const sp = resolved.cameras.spawn.position;
    const reach = parts.collision.floodBody(sp[0], sp[2]);
    for (const r of R) if (![...reach].some(k => inRoom(parts.collision.centre(k), r, 0.3))) problems.push(`${r.id} can't be reached through the doorways`);
    if (resolved.exterior) {
      // the building has a doorway onto the yard (the strip through its walls), and every room is reached from
      // the yard (checked above, on foot)
      const indoor = R.filter(r => !r.outdoor);
      if (indoor.length && !resolved.exterior.passages.length) problems.push(`the building has no doorway onto the yard`);
      return { pass: problems.length === 0, detail: problems.join('; ') || `the ${indoor.map(r => r.id).join(', ')} can be reached from the yard: up the steps and through ${resolved.exterior.passages.length === 1 ? 'the doorway' : `${resolved.exterior.passages.length} doorways`}${resolved.connections.length ? `, ${resolved.connections.length} doorways inside lined up` : ''}` };
    }
    return { pass: problems.length === 0, detail: problems.join('; ') || `${R.length} rooms, ${resolved.connections.length} doorways lined up, every room reachable` };
  }

  // Stairs between storeys: risers no higher than 0.19 m, treads at least 0.25 m deep, 2.0 m clear above every
  // flight, the flights meet both floors, and the visitor can walk onto the foot and off at the top.
  function stairsCheck() {
    const S = resolved.stairs ?? [];
    const problems = [];
    const sp = resolved.cameras.spawn.position;
    const reach = parts.collision.floodBody(sp[0], sp[2]);
    const UPV = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
    let minHead = Infinity;
    for (const st of S) {
      const lo = roomById(resolved, st.lower), hi = roomById(resolved, st.upper);
      if (!lo || !hi) { problems.push(`${st.id} joins a room that isn't there`); continue; }
      if (st.rise > 0.19 + 1e-3) problems.push(`${st.id}: risers ${cm(st.rise)} cm high (at most 19 cm)`);
      if (Math.abs(st.y0 - lo.position[1]) > 0.01 || Math.abs(st.y1 - hi.position[1]) > 0.01) problems.push(`${st.id} doesn't meet both floors (${st.y0.toFixed(2)}–${st.y1.toFixed(2)} m, floors at ${lo.position[1].toFixed(2)} and ${hi.position[1].toFixed(2)} m)`);
      if (Math.abs(st.risers * st.rise - (st.y1 - st.y0)) > 0.02) problems.push(`${st.id}: ${st.risers} risers of ${cm(st.rise)} cm don't add up to the climb`);
      for (const f of st.parts.filter(q => q.dir)) {
        const steps = Math.round((f.y1 - f.y0) / st.rise);
        const len = UPV[f.dir][0] ? f.w : f.d;
        if (steps > 0 && len / steps < 0.25 - 1e-3) problems.push(`${st.id}: treads ${cm(len / steps)} cm deep (at least 25 cm)`);
        // the lowest thing above the flight: the upper room's ceiling, or another stair standing on the upper floor
        for (let t = 0.05; t < 1; t += 0.1) for (const u of [-0.4, 0, 0.4]) {
          const up = UPV[f.dir], side = [-up[1], up[0]];
          const x = f.x + up[0] * (t - 0.5) * len + side[0] * u * (up[0] ? f.d : f.w);
          const z = f.z + up[1] * (t - 0.5) * len + side[1] * u * (up[0] ? f.d : f.w);
          const h = parts.collision.stairHeight(x, z) ?? f.y0;
          let ceil = hi.position[1] + hi.size[1];
          for (const o of S) if (o !== st && o.lower === hi.id && Math.abs(x - o.box.x) < o.box.w / 2 && Math.abs(z - o.box.z) < o.box.d / 2) ceil = Math.min(ceil, o.y0);
          const lowerCeil = lo.position[1] + lo.size[1];
          if (!(Math.abs(x - st.box.x) < st.box.w / 2 - 1e-3 && Math.abs(z - st.box.z) < st.box.d / 2 - 1e-3)) ceil = Math.min(ceil, lowerCeil);
          minHead = Math.min(minHead, ceil - h);
        }
      }
      const lvLo = lo.level ?? 0, lvHi = hi.level ?? 0;
      if (!reach.has(parts.collision.cell(st.foot.x, st.foot.z, lvLo))) problems.push(`can't walk to the foot of ${st.id} in ${lo.id}`);
      if (!reach.has(parts.collision.cell(st.top.x, st.top.z, lvHi))) problems.push(`can't step off ${st.id} at the top in ${hi.id}`);
    }
    if (minHead < 2.0 - 1e-3) problems.push(`only ${minHead.toFixed(2)} m headroom above a flight (at least 2.0 m)`);
    if (!S.length) return { pass: true, detail: 'no stairs' };
    return { pass: problems.length === 0, detail: problems.join('; ') || S.map(st => `${st.id}: ${st.kind}, ${st.risers} risers of ${cm(st.rise)} cm, treads ${cm(st.going)} cm`).join('; ') + `; ${minHead.toFixed(2)} m headroom; foot and top reached on foot` };
  }

  const resolvedAnimal = id => resolved.animals.find(c => c.id === id);
  const skinnedBox = root => {
    const box = new THREE.Box3();
    root.traverse(o => { if (o.isSkinnedMesh) { o.computeBoundingBox(); box.union(o.boundingBox.clone().applyMatrix4(o.matrixWorld)); } });
    return box;
  };

  // Animals within ±30% of their catalogue size (height and length), times the scene's scale only when the
  // brief item says it's big or small ("a very large dog").
  function animalSize() {
    const problems = [], sizes = [];
    for (const root of parts.animals.roots.values()) {
      const c = resolvedAnimal(root.userData.id);
      if (!c) continue;
      const box = skinnedBox(root);
      const f = footprint(root);
      const h = box.max.y - box.min.y, len = 2 * Math.max(f.hw, f.hd);
      const k = c.sizeFromBrief ? c.height / c.catalogSize[1] : 1;
      const wantH = c.catalogSize[1] * k, wantL = Math.max(c.catalogSize[0], c.catalogSize[2]) * k;
      sizes.push(`${c.id} ${h.toFixed(2)} m tall, ${len.toFixed(2)} m long`);
      for (const [what, got, want] of [['tall', h, wantH], ['long', len, wantL]]) {
        if (Math.abs(got / want - 1) > 0.3) problems.push(`${c.id} is ${got.toFixed(2)} m ${what}, ${Math.round((got / want) * 100)}% of the ${want.toFixed(2)} m expected${c.sizeFromBrief ? '' : ' (no brief item says it is big or small)'}`);
      }
    }
    return { pass: problems.length === 0, detail: problems.join('; ') || sizes.join(', ') || 'no animals' };
  }

  // Brightness of the hero shot as rendered: mean luminance in a sane range, and no mustShow item near-black.
  // Each item's silhouette is found by rendering just its objects, in white, into a mask.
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
    const prevShadows = renderer.shadowMap.enabled;
    renderer.shadowMap.enabled = false;
    const problems = [], notes = [];
    const items = brief.items.filter(i => i.mustShow).map(i => ({ id: i.id, roots: allRoots().filter(r => r.userData.briefRef === i.id) })).filter(x => x.roots.length);
    for (const { id, roots } of items) {
      for (const root of roots) root.traverse(o => o.layers.enable(5));
      hc.layers.set(5);
      scene3.overrideMaterial = white;
      scene3.background = null;
      renderer.setRenderTarget(rt);
      renderer.setClearColor(0x000000, 1);
      renderer.clear();
      renderer.render(scene3, hc);
      renderer.readRenderTargetPixels(rt, 0, 0, w, h, mask);
      renderer.setRenderTarget(null);
      for (const root of roots) root.traverse(o => o.layers.disable(5));
      let s = 0, k = 0;
      for (let i = 0; i < mask.length; i += 4) if (mask[i] > 128) { s += lum(i); k++; }
      if (k < 100) continue;                          // not in the shot: brief.<item> reports that
      const m = s / k;
      notes.push(`${id} ${m.toFixed(2)}`);
      if (m < SILHOUETTE_MIN) problems.push(`${id} is near-black in the hero shot (luminance ${m.toFixed(2)}, needs ≥ ${SILHOUETTE_MIN})`);
    }
    scene3.overrideMaterial = null;
    scene3.background = bg;
    renderer.shadowMap.enabled = prevShadows;
    renderer.setClearColor(prevClear, prevAlpha);
    rt.dispose(); white.dispose();
    renderer.render(scene3, cam);
    if (mean < LUMA_RANGE[0]) problems.unshift(`the hero shot is too dark (mean luminance ${mean.toFixed(2)}, needs ≥ ${LUMA_RANGE[0]})`);
    if (mean > LUMA_RANGE[1]) problems.unshift(`the hero shot is washed out (mean luminance ${mean.toFixed(2)}, needs ≤ ${LUMA_RANGE[1]})`);
    return { pass: problems.length === 0, detail: problems.join('; ') || `mean luminance ${mean.toFixed(2)}${notes.length ? `; mustShow items ${notes.join(', ')}` : ''}` };
  }

  // Windows must look out on something: sky above the horizon (the dome), scenery below it.
  function noVoid() {
    if (resolved.exterior) return noVoidOutside();
    const windows = resolved.rooms.flatMap(room => room.openings.filter(o => o.kind === 'window').map(o => ({ ...o, room })));
    if (!windows.length) return { pass: true, detail: 'no windows' };
    const sky = scene3.getObjectByName('sky');
    const problems = [];
    if (!sky) problems.push('there is no sky dome');
    else {
      const r = sky.geometry.parameters.radius;
      for (const [name, c] of Object.entries(resolved.cameras)) if (Math.hypot(c.position[0] - sky.position.x, c.position[1], c.position[2] - sky.position.z) > r - 1) problems.push(`the ${name} camera is outside the sky dome`);
      if (cam.far < r) problems.push(`the camera's far plane (${cam.far} m) stops before the sky dome (${r} m)`);
    }
    const outside = resolved.outside && resolved.outside !== 'none';
    let rays = 0, misses = 0;
    if (outside) {
      const backdrop = [];
      scene3.traverse(o => { if (o.isMesh && o.userData.backdrop) backdrop.push(o); });
      for (const w of windows) {
        const f = wallFrame(w.wall, w.room.size);
        const out = new THREE.Vector3(-f.n[0], 0, -f.n[1]);
        const origin = new THREE.Vector3(w.room.position[0] + f.centre[0] + f.t[0] * w.center, w.bottom + w.height / 2, w.room.position[2] + f.centre[1] + f.t[1] * w.center).addScaledVector(out, 0.25);
        for (const yaw of [-0.5, 0, 0.5]) for (const pitch of [-0.18, -0.45]) {
          const dir = out.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
          dir.y = Math.tan(pitch); dir.normalize();
          ray.set(origin, dir); ray.far = 300;
          rays++;
          if (!ray.intersectObjects(backdrop, false).length) misses++;
        }
      }
      if (misses) problems.push(`${misses} of ${rays} downward views through the windows meet empty space instead of scenery`);
    }
    return { pass: problems.length === 0, detail: problems.join('; ') || (outside ? `sky above, ${resolved.outside} below: ${rays} views through ${windows.length} window(s) all meet scenery` : 'windows show the sky (nothing outside was asked for)') };
  }

  // Exteriors: from every camera, looking out all round (level and a little down), something is there: the edge,
  // the near trees, the far backdrop or the land; and the sky dome holds every camera.
  function noVoidOutside() {
    const sky = scene3.getObjectByName('sky');
    const problems = [];
    if (!sky) problems.push('there is no sky dome');
    const r = sky?.geometry.parameters.radius ?? 0;
    const scenery = [];
    scene3.traverse(o => { if (o.isMesh && o !== sky && !o.userData.ignoreRaycast && (o.userData.backdrop || o.userData.edge || o.name === 'floor')) scenery.push(o); });
    let rays = 0, misses = 0;
    for (const [name, c] of Object.entries(resolved.cameras)) {
      if (sky && Math.hypot(c.position[0] - sky.position.x, c.position[1], c.position[2] - sky.position.z) > r - 1) problems.push(`the ${name} camera is outside the sky dome`);
      if (c.cutaway) continue;                       // a storey's cutaway looks straight down at the building
      const origin = new THREE.Vector3(...c.position);
      for (let k = 0; k < 16; k++) for (const pitch of [-0.04, -0.25]) {
        const a = (k / 16) * Math.PI * 2, dir = new THREE.Vector3(Math.sin(a), Math.tan(pitch), Math.cos(a)).normalize();
        ray.set(origin, dir); ray.far = r;
        rays++;
        if (!ray.intersectObjects(scenery, false).length) misses++;
      }
    }
    if (sky && cam.far < r) problems.push(`the camera's far plane (${cam.far} m) stops before the sky dome (${r} m)`);
    if (misses) problems.push(`${misses} of ${rays} views out from the cameras meet empty space instead of scenery`);
    return { pass: problems.length === 0, detail: problems.join('; ') || `sky above and scenery all round: ${rays} views from ${Object.keys(resolved.cameras).length} cameras meet the edge, the trees beyond or the ${resolved.exterior.vista}` };
  }

  // Exteriors: everything the visitor can reach on foot from spawn lies inside the walkable area (or the hall and
  // its deck), and walking out through the gate gets nowhere.
  function containment() {
    const ext = resolved.exterior, yard = resolved.rooms.find(r => r.outdoor);
    const sp = resolved.cameras.spawn.position;
    const reach = parts.collision.floodBody(sp[0], sp[2]);
    const inYard = ([x, z], m = 0) => {
      const dx = (x - yard.position[0]) / (yard.size[0] / 2 + m), dz = (z - yard.position[2]) / (yard.size[2] / 2 + m);
      return yard.shape === 'round' ? dx * dx + dz * dz <= 1 : Math.abs(dx) <= 1 && Math.abs(dz) <= 1;
    };
    let outside = 0;
    for (const k of reach) if (!inYard(parts.collision.centre(k), 0.05)) outside++;
    const problems = [];
    if (!reach.size) problems.push('the visitor can\'t move from the spawn point');
    if (outside) problems.push(`${outside} reachable spots (10 cm each) lie outside the walkable area`);
    // walk out through the gate for 4 m
    const gate = resolved.door.position, n = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }[ext.edge.entrance];
    let x = gate[0] - n[0] * 0.6, z = gate[2] - n[1] * 0.6;
    for (let i = 0; i < 80; i++) ({ x, z } = parts.collision.move(x, z, n[0] * 0.05, n[1] * 0.05));
    if (!inYard([x, z], 0.05)) problems.push(`walking out through the gate leaves the area (got to ${x.toFixed(1)}, ${z.toFixed(1)})`);
    return { pass: problems.length === 0, detail: problems.join('; ') || `all ${reach.size} reachable spots are inside the ${ext.size[0]} × ${ext.size[1]} m area; the gate stays shut` };
  }

  // Exteriors: walk the boundary every 2 m; looking outwards from just inside it (ankle, waist and eye height),
  // the first thing within 3 m must be part of the edge.
  function edgeVisible() {
    const ext = resolved.exterior, yard = resolved.rooms.find(r => r.outdoor);
    const edges = [];
    scene3.traverse(o => { if (o.isMesh && o.userData.edge) edges.push(o); });
    const hx = yard.size[0] / 2, hz = yard.size[2] / 2;
    const samples = [];
    if (yard.shape === 'round') {
      const n = Math.max(24, Math.round((Math.PI * (hx + hz)) / 2));
      for (let k = 0; k < n; k++) { const a = (k / n) * Math.PI * 2; samples.push({ x: Math.sin(a) * hx, z: Math.cos(a) * hz, nx: Math.sin(a) / hx, nz: Math.cos(a) / hz }); }
    } else {
      for (let x = -hx + 1; x <= hx - 1; x += 2) { samples.push({ x, z: -hz, nx: 0, nz: -1 }); samples.push({ x, z: hz, nx: 0, nz: 1 }); }
      for (let z = -hz + 1; z <= hz - 1; z += 2) { samples.push({ x: -hx, z, nx: -1, nz: 0 }); samples.push({ x: hx, z, nx: 1, nz: 0 }); }
    }
    const gaps = [];
    for (const s of samples) {
      const l = Math.hypot(s.nx, s.nz), nx = s.nx / l, nz = s.nz / l;
      let seen = false;
      for (const y of [0.15, 0.7, 1.4]) {
        ray.set(new THREE.Vector3(yard.position[0] + s.x - nx * 0.4, y, yard.position[2] + s.z - nz * 0.4), new THREE.Vector3(nx, 0, nz));
        ray.far = 3;
        const hit = ray.intersectObjects(scene3.children, true).find(castable);
        if (hit && hit.object.userData.edge) { seen = true; break; }
      }
      if (!seen) gaps.push(`(${s.x.toFixed(0)}, ${s.z.toFixed(0)})`);
    }
    return { pass: gaps.length === 0, detail: gaps.length ? `no visible edge at ${gaps.length} of ${samples.length} points along the boundary: ${gaps.slice(0, 6).join(', ')}${gaps.length > 6 ? '…' : ''}` : `a ${ext.edge.kind.replace('-', ' ')} stands along the whole boundary (${samples.length} points checked)` };
  }

  // Each solid thing in the near third is rendered alone, in white, from the hero camera; the share of the frame it
  // covers is what the visitor sees filled.
  function heroClearance() {
    const hero = resolved.cameras.hero;
    const [cx, , cz] = hero.position;
    const toTarget = Math.hypot(hero.target[0] - cx, hero.target[2] - cz);
    const near = [...[...parts.props.roots.values()].filter(r => r.userData.solid), ...parts.animals.roots.values()]
      .map(r => { const f = footprint(r); return { root: r, id: f.id, d: distToFootprint(cx, cz, f) }; })
      .sort((a, b) => a.d - b.d);
    const problems = [];
    for (const n of near.filter(n => n.d < 0.6)) problems.push(`${n.id} is ${n.d.toFixed(2)} m from the hero camera (needs 0.6 m)`);
    const hc = heroCamera();
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const w = Math.max(64, Math.round(size.x / 4)), h = Math.max(36, Math.round(size.y / 4));   // a quarter size is plenty to measure a share
    const rt = new THREE.WebGLRenderTarget(w, h);
    const white = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const mask = new Uint8Array(w * h * 4);
    const prevClear = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha(), bg = scene3.background, shadows = renderer.shadowMap.enabled;
    renderer.shadowMap.enabled = false;
    let worst = { id: null, share: 0 };
    for (const n of near.filter(n => n.d < toTarget / 3)) {
      n.root.traverse(o => o.layers.enable(6));
      hc.layers.set(6);
      scene3.overrideMaterial = white; scene3.background = null;
      renderer.setRenderTarget(rt); renderer.setClearColor(0x000000, 1); renderer.clear(); renderer.render(scene3, hc);
      renderer.readRenderTargetPixels(rt, 0, 0, w, h, mask);
      renderer.setRenderTarget(null);
      n.root.traverse(o => o.layers.disable(6));
      let k = 0;
      for (let i = 0; i < mask.length; i += 4) if (mask[i] > 128) k++;
      const share = k / (w * h);
      if (share > worst.share) worst = { id: n.id, share };
      if (share > 0.15) problems.push(`${n.id} fills ${Math.round(share * 100)}% of the hero shot from ${n.d.toFixed(1)} m away (limit 15% in the near third)`);
    }
    scene3.overrideMaterial = null; scene3.background = bg; renderer.shadowMap.enabled = shadows;
    renderer.setClearColor(prevClear, prevAlpha);
    rt.dispose(); white.dispose();
    renderer.render(scene3, cam);
    return { pass: problems.length === 0, detail: problems.join('; ') || (worst.id ? `largest thing in the near third is ${worst.id}, ${Math.round(worst.share * 100)}% of the frame` : `nothing in the near third of the shot; nearest is ${near[0]?.id ?? 'nothing'} at ${near[0]?.d.toFixed(2) ?? '-'} m`) };
  }

  function floorSpace() {
    // per room: furniture footprints at most 35% of that room's floor
    const indoor = resolved.rooms.filter(r => !r.outdoor);
    if (!indoor.length) return { pass: true, detail: 'outdoor area (no floor-space limit)' };
    const out = indoor.map(r => {
      const area = [...parts.props.roots.values()].filter(x => x.userData.solid && roomOf(x) === r).map(footprint).reduce((a, f) => a + 4 * f.hw * f.hd, 0);
      return { r, cover: area / (r.size[0] * r.size[2]) };
    });
    const bad = out.filter(x => x.cover > 0.35);
    if (out.length === 1) return { pass: !bad.length, detail: `furniture covers ${Math.round(out[0].cover * 100)}% of the floor (limit 35%)` };
    return { pass: !bad.length, detail: (bad.length ? bad : out).map(x => `${x.r.id} ${Math.round(x.cover * 100)}%`).join(', ') + ' of the floor covered (limit 35% a room)' };
  }

  function distToFootprint(x, z, f) {
    const dx = x - f.cx, dz = z - f.cz;
    const lx = dx * Math.cos(f.rot) - dz * Math.sin(f.rot);
    const lz = dx * Math.sin(f.rot) + dz * Math.cos(f.rot);
    return Math.hypot(Math.max(0, Math.abs(lx) - f.hw), Math.max(0, Math.abs(lz) - f.hd));
  }

  // Phone budget for one frame of the hero view, shadow pass included (AO passes are full-screen quads on top).
  function budgets() {
    const hc = heroCamera();
    renderer.info.reset();
    renderer.render(scene3, hc);
    const calls = renderer.info.render.calls, tris = renderer.info.render.triangles;
    renderer.render(scene3, cam);
    const [maxCalls, maxTris] = resolved.exterior ? [200, 600000] : [100, 300000];
    const pass = calls < maxCalls && tris < maxTris;
    return { pass, detail: `${calls} draw calls (limit ${maxCalls}), ${tris} triangles (limit ${maxTris})` };
  }

  return {
    attach(p) { parts = p; },
    run() {
      if (!parts) return { ready: { pass: false, detail: 'the world is still loading' } };
      const results = {};
      briefTests(results);
      results.grounded = grounded();
      results.noOverlap = noOverlap();
      results.walkable = walkable();
      results.animalSize = animalSize();
      results.heroClearance = heroClearance();
      results.floorSpace = floorSpace();
      results.budgets = budgets();
      results.heroBrightness = heroBrightness();
      results.noVoid = noVoid();
      results.roomsConnected = roomsConnected();
      results.stairs = stairsCheck();
      if (resolved.exterior) { results.containment = containment(); results.edgeVisible = edgeVisible(); }
      results.noErrors = { pass: world.errors.length === 0, detail: world.errors.slice(0, 5).join(' | ') || 'no errors' };
      return results;
    },
  };
}
