// Presets: day (morning, noon, overcast, golden-hour), evening, night.
// Day presets and evening bring sunlight through the windows (soft shadows; evening's is a warm, very low sun)
// plus sky fill; every preset has a soft fill so nothing important is near-black. Evening and night add a warm
// overhead room light. Visible fixtures
// (wall lamps, lamps, candles, fire) are merged per material so they cost a handful of draw calls.
import { mergeGeometries } from '../vendor/BufferGeometryUtils.js';
import { wallFrame, buildingBox } from './rooms.js';

// sun: [colour, intensity, elevation°]; sky: gradient dome; hemi: sky fill [sky, ground, intensity];
// fill: soft light from the hero side; room: warm overhead light (evening/night)
export const PRESETS = {
  morning: { sky: { top: '#9cc4e8', horizon: '#f2e3c9', bottom: '#d9d4c8' }, hemi: ['#e4eef8', '#bfae94', 1.5], ambient: 0.35, sun: ['#ffe1b5', 2.6, 22], fill: 0.45, room: 0, exposure: 1.0 },
  noon: { sky: { top: '#7fb0e0', horizon: '#dbe9f3', bottom: '#d6d3cb' }, hemi: ['#eef4fa', '#c4b8a2', 1.6], ambient: 0.35, sun: ['#fffaf0', 3.0, 58], fill: 0.4, room: 0, exposure: 1.0 },
  overcast: { sky: { top: '#b9c3cc', horizon: '#dfe3e6', bottom: '#cfcdc7' }, hemi: ['#e9edf0', '#b7b2a8', 2.0], ambient: 0.45, sun: ['#eef1f4', 0.7, 50], fill: 0.5, room: 0, exposure: 1.05 },
  'golden-hour': { sky: { top: '#7f97c6', horizon: '#f6b77a', bottom: '#cdb9a0' }, hemi: ['#f3dcc0', '#a38f78', 1.3], ambient: 0.3, sun: ['#ffb46e', 2.6, 9], fill: 0.45, room: 0, exposure: 1.05 },
  // evening: dusk sky (deep blue above a warm horizon), the last of a warm, very low sun through the windows, and
  // the room lit from inside: a brighter warm room light and fill, so the interior reads clearly without the
  // whole scene turning golden-hour orange
  evening: { sky: { top: '#33426e', horizon: '#e39a72', bottom: '#4d4450' }, hemi: ['#b8b4c8', '#6e5a4a', 1.05], ambient: 0.36, sun: ['#ff9e62', 1.5, 4], fill: 0.6, room: 1.35, exposure: 1.12,
    // a room with no windows gets no dusk through them, so it keeps the softer original levels
    windowless: { hemi: 0.7, ambient: 0.3, fill: 0.55, room: 1.0, exposure: 1.1 } },
  night: { sky: { top: '#0b1226', horizon: '#26324f', bottom: '#15161c' }, hemi: ['#56607e', '#3a3029', 0.45], ambient: 0.25, sun: null, fill: 0.6, room: 1.1, exposure: 1.15 },
};

const SOURCES = {
  'wall-lamp': { color: '#ffe0b0', intensity: 6, lift: 0.0 },
  fire: { color: '#ff8c40', intensity: 14, lift: 0.25 },
  candle: { color: '#ffc477', intensity: 1.8, lift: 0.2 },
  lamp: { color: '#ffe2b8', intensity: 4, lift: 0.3 },
};

export function applyLighting(THREE, resolved, scene3, renderer, style) {
  const base = PRESETS[resolved.lights.preset] ?? PRESETS.noon;
  const box = buildingBox(resolved);
  const W = box.w, D = box.d;
  const windows = resolved.rooms.flatMap(r => r.openings.filter(o => o.kind === 'window'));
  const outdoor = !!resolved.exterior;         // outdoors the sun shines on everything; there are no windows to need
  const dim = !windows.length && !outdoor && base.windowless;
  const p = dim ? { ...base, ...dim, hemi: [base.hemi[0], base.hemi[1], dim.hemi] } : base;
  renderer.toneMappingExposure = p.exposure;
  scene3.background = new THREE.Color(p.sky.horizon);
  // ceiling panels add even office light: folded into the sky fill (one light, cheap on phones)
  const panels = resolved.lights.sources.some(s => s.kind === 'ceiling-panels');
  scene3.add(new THREE.HemisphereLight(p.hemi[0], p.hemi[1], p.hemi[2] + (panels ? 0.9 : 0)));
  scene3.add(new THREE.AmbientLight('#ffffff', p.ambient));

  // (evening's low sun only matters through windows; a windowless evening room skips it and its shadow pass)
  if (p.sun && (p.room === 0 || windows.length || outdoor)) {
    // the sun shines in through the first window's wall (or from the south-west when there are none)
    // (the hero room's first window if it has one: that's the light the first view shows)
    const heroRoom = resolved.rooms.find(r => Math.abs(resolved.cameras.hero.position[0] - r.position[0]) <= r.size[0] / 2 && Math.abs(resolved.cameras.hero.position[2] - r.position[2]) <= r.size[2] / 2);
    const win = heroRoom?.openings.find(o => o.kind === 'window') ?? windows[0];
    let dir = new THREE.Vector3(0.5, 0, 0.8).normalize();
    if (win && !outdoor) { const f = wallFrame(win.wall, [1, 1, 1]); dir = new THREE.Vector3(-f.n[0], 0, -f.n[1]); }
    // outdoors: the sun from behind the hero camera's shoulder, so the hero shot's subjects are lit, not backlit
    if (outdoor) {
      const h = resolved.cameras.hero, back = new THREE.Vector3(h.position[0] - h.target[0], 0, h.position[2] - h.target[2]).normalize();
      dir = back.applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.75);
    }
    const el = (p.sun[2] * Math.PI) / 180;
    const sun = new THREE.DirectionalLight(p.sun[0], p.sun[1]);
    const reach = Math.max(W, D) * 1.5 + 4;
    sun.position.set(box.cx + dir.x * Math.cos(el) * reach, Math.sin(el) * reach + 0.5, box.cz + dir.z * Math.cos(el) * reach);
    sun.target.position.set(box.cx, 0, box.cz);
    sun.castShadow = true;
    sun.shadow.mapSize.set(resolved.rooms.length > 1 || outdoor ? 2048 : 1024, resolved.rooms.length > 1 || outdoor ? 2048 : 1024);
    sun.shadow.radius = 4;
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.03;
    const half = Math.hypot(W, D) / 2 + 1;
    Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 0.5, far: reach * 2 + 10 });
    sun.shadow.camera.updateProjectionMatrix();
    scene3.add(sun, sun.target);
  }

  // Rooms without daylight get a soft fill from the hero camera's side, so the first view is never murky; so do
  // evening and night rooms, where the low sun alone leaves the side facing the camera dark.
  if (!p.sun || (!windows.length && !outdoor) || p.room > 0) {
    const hero = resolved.cameras.hero;
    const fill = new THREE.DirectionalLight('#fff4e6', p.fill);
    fill.position.set(hero.position[0], hero.position[1] + 0.6, hero.position[2]);
    fill.target.position.set(...hero.target);
    scene3.add(fill, fill.target);
  }

  // Evening and night: a warm overhead room light. One room: a few soft points spread under its ceiling; a
  // building: one in each room (point lights are costly on phones). No shadows.
  const single = resolved.rooms.length === 1;
  if (p.room > 0) for (const room of resolved.rooms.filter(r => !r.outdoor)) {
    const [rw, rh, rd] = room.size, [ox, , oz] = room.position;
    const nx = single ? Math.max(1, Math.round(rw / 4)) : 1, nz = single ? Math.max(1, Math.round(rd / 4)) : 1;
    const each = (p.room * 6) / Math.sqrt(nx * nz);
    for (let i = 0; i < nx; i++) for (let k = 0; k < nz; k++) {
      const light = new THREE.PointLight('#ffe7c7', each, Math.max(rw, rd) * 1.2, 1.5);
      light.position.set(ox - rw / 2 + (rw * (i + 0.5)) / nx, room.position[1] + rh - 0.35, oz - rd / 2 + (rd * (k + 0.5)) / nz);
      scene3.add(light);
    }
  }

  // Ceiling panels: even office light. A downward hemisphere fill does most of it (cheap on phones); soft point
  // lights give a gentle gradient: two along one room, one per room in a building. No shadows.
  for (const s of resolved.lights.sources.filter(s => s.kind === 'ceiling-panels')) {
    const panels = s.panels ?? [s.position];
    const room = resolved.rooms.find(r => r.id === s.room) ?? resolved.rooms[0];
    const [rw, rh, rd] = room.size, [ox, , oz] = room.position;
    const longX = rw >= rd;
    for (const k of single ? [-1, 1] : [0]) {
      const light = new THREE.PointLight('#fff6ea', 1.6 * Math.min(4, panels.length / 2) * (single ? 1 : 1.5), Math.max(rw, rd) * 1.6, 1.4);
      light.position.set(ox + (longX ? (k * rw) / 4 : 0), rh - 0.4, oz + (longX ? 0 : (k * rd) / 4));
      scene3.add(light);
    }
  }

  for (const s of resolved.lights.sources) {
    if (s.kind === 'ceiling-panels') continue;
    const cfg = SOURCES[s.kind];
    const light = new THREE.PointLight(cfg.color, cfg.intensity, 0, 2);
    light.position.set(s.position[0], s.position[1] + cfg.lift, s.position[2]);
    if (s.wall) {
      const f = wallFrame(s.wall, [1, 1, 1]);          // only the wall's direction matters
      light.position.x += f.n[0] * 0.15;
      light.position.z += f.n[1] * 0.15;
    }
    scene3.add(light);
  }

  return {
    sky: p.sky,
    addSourceMeshes() {
      const parts = { flame: [], glow: [], metal: [], dark: [], wax: [], panel: [], panelFrame: [] };
      for (const s of resolved.lights.sources) addFixture(THREE, s, resolved, parts);
      const mats = {
        flame: new THREE.MeshStandardMaterial({ color: '#ffb347', emissive: '#ff9a2e', emissiveIntensity: 2.2 }),
        glow: new THREE.MeshStandardMaterial({ color: '#fff4e0', emissive: '#ffe0b0', emissiveIntensity: 1.6, roughness: 0.3 }),
        metal: style.surface('fixture-metal', style.palette.frame),
        dark: new THREE.MeshStandardMaterial({ color: '#2a1a12', roughness: 0.9, emissive: '#3a0e02', emissiveIntensity: 0.6 }),
        wax: new THREE.MeshStandardMaterial({ color: '#f3ead8', roughness: 0.8 }),
        panel: new THREE.MeshStandardMaterial({ color: '#ffffff', emissive: '#fff8ec', emissiveIntensity: 1.3, roughness: 0.4 }),
        panelFrame: style.surface('fixture-metal', style.palette.frame),
      };
      for (const [key, list] of Object.entries(parts)) {
        if (!list.length) continue;
        const geos = list.map(g => {
          const ng = g.index ? g.toNonIndexed() : g;
          ng.deleteAttribute('uv');
          return ng;
        });
        const mesh = new THREE.Mesh(mergeGeometries(geos, false), mats[key]);
        mesh.name = `light-${key}`;
        mesh.userData.lightFixture = true;
        if (key === 'panel' || key === 'panelFrame') mesh.userData.ceiling = true;   // hidden in the cutaway overview
        scene3.add(mesh);
      }
    },
  };
}

function addFixture(THREE, s, resolved, parts) {
  if (s.kind === 'ceiling-panels') {
    // 1.2 × 0.3 m panels flush with the ceiling: a slim frame and a glowing face
    for (const [x, y, z] of s.panels ?? [s.position]) {
      parts.panelFrame.push(new THREE.BoxGeometry(1.2, 0.04, 0.3).translate(x, y + 0.02, z));
      parts.panel.push(new THREE.BoxGeometry(1.16, 0.004, 0.26).translate(x, y - 0.002, z));
    }
    return;
  }
  const [x, y, z] = s.position;
  const at = (g, dx, dy, dz) => g.translate(x + dx, y + dy, z + dz);
  if (s.kind === 'wall-lamp') {
    const f = wallFrame(s.wall, [1, 1, 1]);
    const back = 0.12; // the resolved position is 12 cm off the wall
    const arm = new THREE.BoxGeometry(0.03, 0.03, back + 0.02);
    arm.rotateY(Math.atan2(f.n[0], f.n[1]));
    parts.metal.push(at(arm, -f.n[0] * back / 2, 0, -f.n[1] * back / 2));
    parts.metal.push(at(new THREE.CylinderGeometry(0.05, 0.06, 0.04, 12), 0, 0.0, 0));
    parts.glow.push(at(new THREE.SphereGeometry(0.085, 14, 10), 0, 0.1, 0));
    parts.metal.push(at(new THREE.BoxGeometry(0.1, 0.16, 0.02).rotateY(Math.atan2(f.n[0], f.n[1])), -f.n[0] * back, 0, -f.n[1] * back));
  } else if (s.kind === 'fire') {
    // logs, embers and a few flames sized for a 0.76 m firebox, turned to match the fireplace
    const rot = resolved.objects.find(o => o.id === s.host)?.rotationY ?? 0;
    const local = (g, dx, dy, dz) => at(g.translate(dx, dy, dz).rotateY(rot), 0, 0, 0);
    parts.dark.push(local(new THREE.CylinderGeometry(0.05, 0.05, 0.42, 8).rotateZ(Math.PI / 2), 0, 0.05, 0.02));
    parts.dark.push(local(new THREE.CylinderGeometry(0.045, 0.045, 0.38, 8).rotateZ(Math.PI / 2).rotateY(0.5), 0, 0.12, -0.02));
    parts.flame.push(local(new THREE.BoxGeometry(0.36, 0.03, 0.16), 0, 0.02, 0));
    for (const [dx, h, r] of [[-0.1, 0.26, 0.07], [0.0, 0.36, 0.09], [0.11, 0.24, 0.065], [0.05, 0.18, 0.05]]) {
      parts.flame.push(local(new THREE.ConeGeometry(r, h, 8), dx, 0.1 + h / 2, 0.0));
    }
  } else if (s.kind === 'candle') {
    parts.metal.push(at(new THREE.CylinderGeometry(0.05, 0.06, 0.02, 12), 0, 0.01, 0));
    parts.wax.push(at(new THREE.CylinderGeometry(0.015, 0.015, 0.16, 10), 0, 0.1, 0));
    parts.flame.push(at(new THREE.ConeGeometry(0.012, 0.04, 8), 0, 0.2, 0));
  } else if (s.kind === 'lamp') {
    parts.metal.push(at(new THREE.CylinderGeometry(0.05, 0.08, 0.12, 14), 0, 0.06, 0));
    parts.glow.push(at(new THREE.CylinderGeometry(0.035, 0.045, 0.16, 14), 0, 0.2, 0));
    parts.glow.push(at(new THREE.SphereGeometry(0.1, 14, 10), 0, 0.34, 0));
  }
}
