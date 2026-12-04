// User-chosen interactivity (docs/ARCHITECTURE.md, "Interactivity"). Loaded only when the scene has things the
// user asked to be interactive (resolved objects with `interact`); everything else stays frozen.
//
// Look at an interactive thing within 2.5 m: it gets a soft outline and a hint ("E: open"; a button on phones).
//   toggle  its value animates 0 <-> 1 over 0.6 s. Curtains, blinds, windows and doors are rebuilt from our own
//           generator code (generate.js, written next to this file by build_world) at each in-between value, so
//           curtains gather, blinds roll, windows and doors swing; lamps switch their light.
//   slider  hold E (or the button) to move the value; each new press goes the other way.
//   pickup  E lifts it in front of the camera. While it's carried a see-through copy (the ghost) shows where it will
//           land: green if it fits, red if not. Aiming at any part of a table or counter means its top; a blocked or
//           overhanging spot slides to the nearest free one on the same surface (up to 40 cm, then anywhere on it);
//           within 25 cm of where it came from it snaps back exactly. It keeps its rotation from pickup, snapped to
//           15° (Q or the scroll wheel turns it). E (or the button) puts it down; R puts it straight back home. No
//           physics.
// Values live in memory only and reset on reload. A door's leaf blocks the visitor wherever it is, and won't
// swing into them. The self-tests never touch any of this: they check the world as it starts.
import { buildParts } from './props.js';
import { createOutline } from './hotspots.js';

const REACH = 2.5, TOGGLE_SECONDS = 0.6, SLIDE_PER_SECOND = 0.7;
const TURN = Math.PI / 12, HOME_SNAP = 0.25, SEARCH = 0.4, STEP = 0.04;
const snapTurn = a => Math.round(a / TURN) * TURN;
// spiral search: offsets on a 4 cm grid out to 40 cm, nearest first
const OFFSETS = [];
for (let i = -10; i <= 10; i++) for (let k = -10; k <= 10; k++) if (Math.hypot(i, k) * STEP <= SEARCH + 1e-6) OFFSETS.push([i * STEP, k * STEP]);
OFFSETS.sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1]));
const OPENS = ['window', 'door', 'curtains', 'blinds'];

// 0 = shut / covered / off, 1 = open / on
function startValue(o) {
  const p = o.params ?? {};
  if (typeof p.open === 'number') return p.open;
  if (o.generator === 'curtains') return p.state === 'closed' ? 0 : p.state === 'half' ? 0.5 : 1;
  if (o.generator === 'blinds') return p.state === 'open' ? 1 : p.state === 'half' ? 0.5 : 0;
  if (OPENS.includes(o.generator)) return 0;
  return 1;                                                   // lamps start on
}

export async function createInteractions({ THREE, cam, scene3, resolved, roots, merged, style, collision }) {
  const gen = resolved.objects.some(o => o.interact && o.generator) ? await import('./generate.js') : null;
  const { glow, unglow } = createOutline(THREE, '#ffe9a8');
  const isTouch = 'ontouchstart' in window;

  let current = null, held = null;                             // what's looked at, what's carried
  const items = [];
  for (const o of resolved.objects.filter(x => x.interact)) {
    const root = roots.get(o.id);
    if (!root) continue;
    const v = startValue(o);
    const it = { o, root, type: o.interact.type, value: v, target: v, dir: v > 0.5 ? -1 : 1, held: false };
    if (o.interact.type !== 'pickup' && !o.generator) {
      // a lamp: a soft light just under its top, on at the start
      it.light = new THREE.PointLight('#ffe2b8', 0, 6, 2);
      it.light.position.set(0, o.size[1] * 0.85, 0);
      root.add(it.light);
    }
    items.push(it);
    apply(it);
  }
  const byRoot = new Map(items.map(it => [it.root, it]));

  // ---- the hint and the crosshair ----
  const hint = document.createElement('div');
  Object.assign(hint.style, { position: 'fixed', left: '50%', bottom: '18%', transform: 'translateX(-50%)', padding: '6px 12px', borderRadius: '8px',
    background: 'rgba(20,22,26,0.72)', color: '#fff', font: '14px system-ui, sans-serif', pointerEvents: 'none', display: 'none', zIndex: 5 });
  const button = document.createElement('button');
  Object.assign(button.style, { position: 'fixed', right: '7%', bottom: '22%', padding: '14px 18px', borderRadius: '50px', border: 'none',
    background: 'rgba(255,233,168,0.92)', font: '600 15px system-ui, sans-serif', display: 'none', zIndex: 6, touchAction: 'none' });
  const dot = document.createElement('div');
  Object.assign(dot.style, { position: 'fixed', left: '50%', top: '50%', width: '6px', height: '6px', margin: '-3px 0 0 -3px', borderRadius: '50%',
    background: 'rgba(255,255,255,0.85)', boxShadow: '0 0 2px rgba(0,0,0,0.6)', pointerEvents: 'none', zIndex: 5 });
  const backButton = button.cloneNode();
  Object.assign(backButton.style, { right: 'auto', left: '7%', background: 'rgba(235,238,242,0.92)' });
  backButton.textContent = 'Put back';
  document.body.append(hint, button, backButton, dot);
  let flash = null, flashUntil = 0;
  const say = (text, seconds = 1.2) => { flash = text; flashUntil = performance.now() + seconds * 1000; };

  const words = it => {
    const label = it.o.interact.label?.split('/').map(s => s.trim()).filter(Boolean);
    if (it.type === 'pickup') return it.held ? 'put down' : 'pick up';
    if (label?.length === 2) return it.value < 0.5 ? label[0] : label[1];
    if (it.light) return it.value < 0.5 ? 'turn on' : 'turn off';
    return it.value < 0.5 ? 'open' : 'close';
  };

  // ---- applying a value ----
  function apply(it) {
    const o = it.o;
    if (it.light) { it.light.intensity = it.value * 3.5; return; }
    if (it.type === 'pickup' || !o.generator || !gen) return;
    const parts = gen.buildParametric(o.generator, { named: { ...o.params, open: it.value } }).parts;
    const glowing = current === it;
    if (glowing) unglow();
    for (const child of [...it.root.children]) if (!child.isLight) { child.removeFromParent(); child.traverse(m => m.geometry?.dispose()); }
    const model = buildParts(THREE, parts, style, o.tint);
    model.traverse(m => { if (m.isMesh) { m.castShadow = !m.userData.seeThrough; m.receiveShadow = true; } });
    it.root.add(model);
    if (glowing) glow(it.root);
    if (o.generator === 'door') collision.setMoving(o.id, leafFootprint(o, it.value), resolved.rooms.find(r => r.id === o.room)?.level ?? 0);
  }

  // where a door's leaf stands (world footprint for collision). A shut outside door needs none (beyond it is
  // outside the building anyway); a shut door between rooms blocks its doorway.
  function leafFootprint(o, value) {
    const inner = o.params?.hall === 'no';
    if (value < 0.05 && !inner) return null;
    if (value < 0.05) value = 0;
    const W = o.params?.width ?? 0.9, s = o.params?.swing === 'right' ? 1 : -1, a = value * Math.PI * (95 / 180);
    const ux = -s * Math.cos(a), uz = Math.sin(a), lx = s * W / 2 + ux * W / 2, lz = -0.005 + uz * W / 2;
    const r = o.rotationY, c = Math.cos(r), sn = Math.sin(r);
    return { x: o.position[0] + lx * c + lz * sn, z: o.position[2] - lx * sn + lz * c, w: W, d: 0.05, rot: r + (s === -1 ? -a : a) };
  }
  // a door may not move onto the visitor: check the end value and the way there
  const doorBlocked = (it, to) => {
    if (it.o.generator !== 'door') return false;
    for (const v of [to, (it.value + to) / 2]) { const f = leafFootprint(it.o, v); if (f && collision.covers(f, cam.position.x, cam.position.z)) return true; }
    return false;
  };

  // ---- looking ----
  const ray = new THREE.Raycaster();
  ray.layers.enableAll();
  const centre = new THREE.Vector2(0, 0);
  const look = () => {
    ray.setFromCamera(centre, cam);
    ray.far = REACH;
    return ray.intersectObjects(scene3.children, true).filter(h => h.object.visible && !h.object.userData.ignoreRaycast && !(held && isUnder(h.object, held.root)));
  };
  const yawOf = () => new THREE.Euler().setFromQuaternion(cam.quaternion, 'YXZ').y;
  const isUnder = (obj, root) => { for (let p = obj; p; p = p.parent) if (p === root) return true; return false; };
  const rootOf = obj => { for (let p = obj; p; p = p.parent) if (byRoot.has(p)) return byRoot.get(p); return null; };

  // ---- acting ----
  function press() {
    if (held) return putDown();
    const it = current;
    if (!it) return;
    if (it.type === 'pickup') return pickUp(it);
    if (it.type === 'toggle') {
      const to = it.value >= 0.5 ? 0 : 1;
      if (doorBlocked(it, to)) return say('Step back to open the door');
      it.target = to;
    } else {
      it.dir = it.value >= 0.999 ? -1 : it.value <= 0.001 ? 1 : -it.dir;   // each press goes the other way
      it.sliding = true;
    }
  }
  const release = () => { for (const it of items) it.sliding = false; };

  // ---- carrying and putting down ----
  const objById = new Map(resolved.objects.map(o => [o.id, o]));
  let ghost = null, ghostMat = null, obstacles = [], plan = null;
  const inside = (q, o2, m, size = o2.size) => {
    const dx = q.x - o2.position[0], dz = q.z - o2.position[2], r = o2.rotationY;
    const lx = dx * Math.cos(r) - dz * Math.sin(r), lz = dx * Math.sin(r) + dz * Math.cos(r);
    return Math.abs(lx) <= size[0] / 2 - m && Math.abs(lz) <= size[2] / 2 - m;
  };

  function pickUp(it) {
    it.held = true; held = it;
    unglow(); current = null;
    it.home = { position: it.root.position.clone(), rotation: it.root.rotation.y };
    it.turn = snapTurn(it.root.rotation.y);
    merged?.detach(it.o.id);                                       // out of the merged mesh, drawn on its own while carried
    // what's in the way, measured once (nothing else moves while this is carried); architecture and flat rugs don't count
    obstacles = [];
    for (const [id, r2] of roots) {
      if (r2 === it.root || r2.userData.structure) continue;
      const b = new THREE.Box3().setFromObject(r2);
      if (!b.isEmpty() && b.max.y - b.min.y >= 0.03) obstacles.push({ id, b });
    }
    // the ghost: a see-through copy, never hit by the crosshair
    ghostMat = new THREE.MeshBasicMaterial({ color: '#46d36b', transparent: true, opacity: 0.45, depthWrite: false });
    ghost = it.root.clone(true);
    ghost.userData = { ghost: true, ignoreRaycast: true };
    ghost.traverse(m => {
      if (m !== ghost) m.userData = { ignoreRaycast: true };
      if (m.isMesh) { m.material = ghostMat; m.castShadow = m.receiveShadow = false; m.layers.set(0); m.raycast = () => {}; }
      if (m.isLight) m.visible = false;
    });
    ghost.visible = false;
    scene3.add(ghost);
    plan = null;
  }

  // What the crosshair is on, as a place to put things: a surface piece's top (whichever part of it is hit), the
  // surface under a thing standing on it, or the floor.
  function aimed() {
    const hit = look().find(h => !h.object.userData.backdrop);
    if (!hit) return null;
    let root = null;
    for (let p = hit.object; p; p = p.parent) if (p.userData?.kind === 'object') { root = p; break; }
    const up = () => { const n = hit.face?.normal.clone().transformDirection(hit.object.matrixWorld); return n && n.y > 0.8; };
    if (root && !root.userData.structure) {
      let so = objById.get(root.userData.id);
      if (so && so.surfaceY == null && so.parent) so = objById.get(so.parent);       // a mug on the counter: the counter
      if (so && so.surfaceY != null) return { kind: 'surface', so, y: so.surfaceY, x: hit.point.x, z: hit.point.z };
      if (so && !so.parent && !so.mounted) return { kind: 'floor', y: so.position[1], x: hit.point.x, z: hit.point.z };
      return null;
    }
    if ((root || hit.object.name === 'floor') && up()) return { kind: 'floor', y: hit.point.y, x: hit.point.x, z: hit.point.z };
    return null;
  }

  // Does the carried thing fit standing at (x, z) on that place, turned `rot`?
  function fits(at, x, z, rot) {
    const it = held, [w, h, d] = it.o.size, c = Math.cos(rot), s = Math.sin(rot);
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, k]) => ({ x: x + (i * w / 2) * c + (k * d / 2) * s, z: z - (i * w / 2) * s + (k * d / 2) * c }));
    if (at.kind === 'surface') { if (!corners.every(q => inside(q, at.so, 0.01))) return false; }      // no overhang
    else {
      if (!resolved.rooms.some(r => corners.every(q => Math.abs(q.x - r.position[0]) <= r.size[0] / 2 - 0.05 && Math.abs(q.z - r.position[2]) <= r.size[2] / 2 - 0.05))) return false;
      if (resolved.objects.some(o2 => o2.solid && o2.id !== it.o.id && corners.some(q => inside(q, o2, -0.02, o2.footprint ? [o2.footprint[0], 0, o2.footprint[1]] : o2.size)))) return false;
    }
    const minX = Math.min(...corners.map(q => q.x)) + 0.005, maxX = Math.max(...corners.map(q => q.x)) - 0.005;
    const minZ = Math.min(...corners.map(q => q.z)) + 0.005, maxZ = Math.max(...corners.map(q => q.z)) - 0.005;
    for (const { id, b } of obstacles) {
      if (id === at.so?.id || b.min.y > at.y + h || b.max.y < at.y + 0.005) continue;
      if (b.max.x > minX && b.min.x < maxX && b.max.z > minZ && b.min.z < maxZ) return false;
    }
    return true;
  }

  // Where it would land now: { ok, x, y, z, rot } (ok false: red, at the aimed spot), or null (nothing to aim at).
  function placement() {
    const it = held, at = aimed();
    if (!at) return null;
    const rot = it.turn, home = it.home;
    const nearHome = (x, y, z) => Math.hypot(x - home.position.x, z - home.position.z) <= HOME_SNAP && Math.abs(y - home.position.y) < 0.15;
    const homePlan = { ok: true, x: home.position.x, y: home.position.y, z: home.position.z, rot: home.rotation, home: true };
    let { x, z } = at;
    if (at.kind === 'surface') {
      // aiming at the front or a leg: pull the point in onto the top
      const so = at.so, r = so.rotationY, dx = x - so.position[0], dz = z - so.position[2];
      const m = Math.hypot(it.o.size[0], it.o.size[2]) / 2 + 0.01;
      let lx = dx * Math.cos(r) - dz * Math.sin(r), lz = dx * Math.sin(r) + dz * Math.cos(r);
      lx = Math.max(-so.size[0] / 2 + m, Math.min(so.size[0] / 2 - m, lx)); lz = Math.max(-so.size[2] / 2 + m, Math.min(so.size[2] / 2 - m, lz));
      if (so.size[0] / 2 < m) lx = 0; if (so.size[2] / 2 < m) lz = 0;
      x = so.position[0] + lx * Math.cos(r) + lz * Math.sin(r); z = so.position[2] - lx * Math.sin(r) + lz * Math.cos(r);
    }
    if (nearHome(x, at.y, z)) return homePlan;
    let found = null;
    for (const [ox, oz] of OFFSETS) if (fits(at, x + ox, z + oz, rot)) { found = [x + ox, z + oz]; break; }
    if (!found && at.kind === 'surface') {
      // the nearest free spot anywhere on this surface; red only when it's full
      const so = at.so, r = so.rotationY, spots = [];
      for (let lx = -so.size[0] / 2; lx <= so.size[0] / 2; lx += STEP) for (let lz = -so.size[2] / 2; lz <= so.size[2] / 2; lz += STEP) {
        const px = so.position[0] + lx * Math.cos(r) + lz * Math.sin(r), pz = so.position[2] - lx * Math.sin(r) + lz * Math.cos(r);
        spots.push([px, pz, Math.hypot(px - x, pz - z)]);
      }
      spots.sort((p, q) => p[2] - q[2]);
      for (const [px, pz] of spots) if (fits(at, px, pz, rot)) { found = [px, pz]; break; }
    }
    if (!found) return { ok: false, x, y: at.y, z, rot };
    if (nearHome(found[0], at.y, found[1])) return homePlan;
    return { ok: true, x: found[0], y: at.y, z: found[1], rot };
  }

  function letGo(it) {
    it.held = false; held = null; plan = null;
    ghost?.removeFromParent(); ghost = null; ghostMat?.dispose(); ghostMat = null;
    merged?.attach(it.o.id);                                       // back into the merged mesh where it now stands
  }
  function putDown() {
    const it = held;
    plan = placement();
    if (!plan?.ok) return say(plan ? 'No room here' : "Can't place here");
    it.root.position.set(plan.x, plan.y, plan.z);
    it.root.rotation.y = plan.rot;
    letGo(it);
  }
  function putBack() {
    const it = held;
    if (!it) return;
    it.root.position.copy(it.home.position);
    it.root.rotation.y = it.home.rotation;
    letGo(it);
    say('Put back', 0.8);
  }
  function turn(dir) { if (held) held.turn = snapTurn(held.turn + dir * TURN); }

  // ---- input ----
  window.addEventListener('keydown', e => {
    if (e.repeat) return;
    if (e.code === 'KeyE') press();
    else if (e.code === 'KeyR') putBack();
    else if (e.code === 'KeyQ') turn(e.shiftKey ? -1 : 1);
  });
  window.addEventListener('wheel', e => { if (held) turn(Math.sign(e.deltaY) || 1); }, { passive: true });
  backButton.addEventListener('pointerdown', e => { e.preventDefault(); putBack(); });
  window.addEventListener('keyup', e => { if (e.code === 'KeyE') release(); });
  button.addEventListener('pointerdown', e => { e.preventDefault(); press(); });
  for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) button.addEventListener(ev, release);

  // ---- each frame ----
  let frame = 0;
  return {
    update(dt) {
      frame++;
      for (const it of items) {
        let next = it.value;
        if (it.sliding) next = Math.min(1, Math.max(0, it.value + it.dir * SLIDE_PER_SECOND * dt));
        else if (it.target !== it.value) next = it.target > it.value ? Math.min(it.target, it.value + dt / TOGGLE_SECONDS) : Math.max(it.target, it.value - dt / TOGGLE_SECONDS);
        if (next === it.value) continue;
        if (doorBlocked(it, next)) { it.sliding = false; it.target = it.value; say('Step back'); continue; }
        it.value = next;
        apply(it);
      }
      if (held) {
        // carried just below and to the right of the view
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion), right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
        held.root.position.copy(cam.position).addScaledVector(fwd, 0.55).addScaledVector(right, 0.16).add(new THREE.Vector3(0, -0.28 - held.o.size[1] / 2, 0));
        held.root.rotation.y = yawOf();
        if (frame % 2 === 0) plan = placement();
        if (ghost) {
          ghost.visible = !!plan;
          if (plan) { ghost.position.set(plan.x, plan.y, plan.z); ghost.rotation.y = plan.rot; ghostMat.color.set(plan.ok ? '#46d36b' : '#e5484d'); }
        }
      } else if (frame % 3 === 0) {
        const hit = look().find(h => !h.object.userData.backdrop);
        const it = hit ? rootOf(hit.object) : null;
        if (it !== current) { unglow(); current = it; if (it) glow(it.root); }
      }
      const now = performance.now();
      const text = now < flashUntil ? flash : held ? (plan?.ok ? (isTouch ? 'Put down where the green copy is' : `E: put down${plan.home ? ' (back in its place)' : ''} · R: put back · Q: turn`) : plan ? 'No room here' : 'Look at a table, a counter or the floor') : current ? (current.type === 'slider' ? `${isTouch ? 'Hold' : 'Hold E'}: ${current.value < 0.5 ? 'open' : 'close'}` : `${isTouch ? 'Tap' : 'E'}: ${words(current)}`) : null;
      hint.style.display = text ? 'block' : 'none';
      if (text) hint.textContent = text;
      const showButton = isTouch && (held || current);
      button.style.display = showButton ? 'block' : 'none';
      backButton.style.display = isTouch && held ? 'block' : 'none';
      if (showButton) button.textContent = held ? 'Put down' : current.type === 'slider' ? 'Hold' : words(current).replace(/^./, c => c.toUpperCase());
    },
    // for screenshots in the gallery's manual check: act on a thing by id without looking at it
    act(id, how) {
      const it = items.find(x => x.o.id === id);
      if (!it) return false;
      if (how === 'pickup') { pickUp(it); return true; }
      if (how === 'place') { if (held !== it) return false; putDown(); return !it.held; }
      if (how === 'return') { if (held !== it) return false; putBack(); return true; }
      if (how === 'turn') { turn(1); return true; }
      if (typeof how === 'number') { it.value = it.target = how; apply(it); return true; }
      it.target = it.value >= 0.5 ? 0 : 1; return true;
    },
  };
}
