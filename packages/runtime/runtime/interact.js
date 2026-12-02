// User-chosen interactivity (docs/ARCHITECTURE.md, "Interactivity"). Loaded only when the scene has things the
// user asked to be interactive (resolved objects with `interact`); everything else stays frozen.
//
// Look at an interactive thing within 2.5 m: it gets a soft outline and a hint ("E: open"; a button on phones).
//   toggle  its value animates 0 <-> 1 over 0.6 s. Curtains, blinds, windows and doors are rebuilt from our own
//           generator code (generate.js, written next to this file by build_world) at each in-between value, so
//           curtains gather, blinds roll, windows and doors swing; lamps switch their light.
//   slider  hold E (or the button) to move the value; each new press goes the other way.
//   pickup  E lifts it in front of the camera; E again puts it down on the surface under the crosshair if it fits
//           there without overlapping anything, else "can't place here". No physics.
// Values live in memory only and reset on reload. A door's leaf blocks the visitor wherever it is, and won't
// swing into them. The self-tests never touch any of this: they check the world as it starts.
import { buildParts } from './props.js';
import { createOutline } from './hotspots.js';

const REACH = 2.5, TOGGLE_SECONDS = 0.6, SLIDE_PER_SECOND = 0.7;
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

export async function createInteractions({ THREE, cam, scene3, resolved, roots, style, collision }) {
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
  document.body.append(hint, button, dot);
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
    if (o.generator === 'door') collision.setMoving(o.id, leafFootprint(o, it.value));
  }

  // where a door's leaf stands (world footprint for collision), or null while it's shut in its frame
  function leafFootprint(o, value) {
    if (value < 0.05) return null;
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

  function pickUp(it) {
    it.held = true; held = it;
    unglow(); current = null;
    it.home = { position: it.root.position.clone(), rotation: it.root.rotation.y };
  }
  function putDown() {
    const it = held;
    const hit = look()[0];
    const fail = () => say("Can't place here");
    if (!hit) return fail();
    const n = hit.face?.normal.clone().transformDirection(hit.object.matrixWorld);
    if (!n || n.y < 0.8) return fail();
    // the surface: a piece of furniture with a top, or the floor
    let surface = null;
    for (let p = hit.object; p; p = p.parent) if (p.userData?.kind === 'object') { surface = p; break; }
    const onFloor = !surface && hit.object.name === 'floor';
    const so = surface && resolved.objects.find(x => x.id === surface.userData.id);
    if (!onFloor && (!so || so.surfaceY === null || so.surfaceY === undefined)) return fail();
    const yaw = yawOf();                                           // face the way the visitor looks
    const [w, , d] = it.o.size, c = Math.cos(yaw), s = Math.sin(yaw);
    const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, k]) => ({ x: hit.point.x + (i * w / 2) * c + (k * d / 2) * s, z: hit.point.z - (i * w / 2) * s + (k * d / 2) * c }));
    const inside = (q, o2, m) => { const dx = q.x - o2.position[0], dz = q.z - o2.position[2], r = o2.rotationY; const lx = dx * Math.cos(r) - dz * Math.sin(r), lz = dx * Math.sin(r) + dz * Math.cos(r); return Math.abs(lx) <= o2.size[0] / 2 - m && Math.abs(lz) <= o2.size[2] / 2 - m; };
    if (so && !corners.every(q => inside(q, so, 0.01))) return fail();
    if (onFloor && resolved.objects.some(o2 => o2.solid && corners.some(q => inside(q, o2, -0.02)))) return fail();
    // nothing else already there
    const minX = Math.min(...corners.map(q => q.x)) + 0.005, maxX = Math.max(...corners.map(q => q.x)) - 0.005;
    const minZ = Math.min(...corners.map(q => q.z)) + 0.005, maxZ = Math.max(...corners.map(q => q.z)) - 0.005;
    for (const [id, r2] of roots) {
      if (r2 === it.root || r2 === surface) continue;
      const b = new THREE.Box3().setFromObject(r2);
      if (b.isEmpty() || b.min.y > hit.point.y + 0.3 || b.max.y < hit.point.y + 0.005) continue;
      if (b.max.x > minX && b.min.x < maxX && b.max.z > minZ && b.min.z < maxZ) return fail();
    }
    it.root.position.set(hit.point.x, hit.point.y, hit.point.z);
    it.root.rotation.y = yaw;
    it.held = false; held = null;
  }

  // ---- input ----
  window.addEventListener('keydown', e => { if (e.code === 'KeyE' && !e.repeat) press(); });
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
      } else if (frame % 3 === 0) {
        const hit = look().find(h => !h.object.userData.backdrop);
        const it = hit ? rootOf(hit.object) : null;
        if (it !== current) { unglow(); current = it; if (it) glow(it.root); }
      }
      const now = performance.now();
      const text = now < flashUntil ? flash : held ? `${isTouch ? 'Tap' : 'E'}: put down` : current ? (current.type === 'slider' ? `${isTouch ? 'Hold' : 'Hold E'}: ${current.value < 0.5 ? 'open' : 'close'}` : `${isTouch ? 'Tap' : 'E'}: ${words(current)}`) : null;
      hint.style.display = text ? 'block' : 'none';
      if (text) hint.textContent = text;
      const showButton = isTouch && (held || current);
      button.style.display = showButton ? 'block' : 'none';
      if (showButton) button.textContent = held ? 'Put down' : current.type === 'slider' ? 'Hold' : words(current).replace(/^./, c => c.toUpperCase());
    },
    // for screenshots in the gallery's manual check: act on a thing by id without looking at it
    act(id, how) {
      const it = items.find(x => x.o.id === id);
      if (!it) return false;
      if (how === 'pickup') { pickUp(it); return true; }
      if (how === 'place') { if (held !== it) return false; putDown(); return !it.held; }
      if (typeof how === 'number') { it.value = it.target = how; apply(it); return true; }
      it.target = it.value >= 0.5 ? 0 : 1; return true;
    },
  };
}
