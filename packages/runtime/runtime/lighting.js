// Presets: gaslit-night, candlelit, overcast-day. Plus the visible light fixtures (gas sconces, fire, candles,
// oil lamps), merged per material so they cost a handful of draw calls.
import { mergeGeometries } from '../vendor/BufferGeometryUtils.js';
import { wallFrame } from './room.js';

const PRESETS = {
  // fill: soft light from the hero camera's side; face: a gentle light in front of each character
  'gaslit-night': { sky: '#3b4260', ground: '#2b1b12', hemi: 0.55, ambient: ['#6b4a32', 0.35], exposure: 1.2, background: '#05070d', sun: null, fill: 0.5, face: 1.6 },
  candlelit: { sky: '#2a2a3a', ground: '#24160e', hemi: 0.35, ambient: ['#5a3a22', 0.3], exposure: 1.25, background: '#030407', sun: null, fill: 0.55, face: 1.8 },
  'overcast-day': { sky: '#e3ebf3', ground: '#6b5a48', hemi: 1.3, ambient: ['#ffffff', 0.25], exposure: 1.0, background: '#c9d3dc', sun: ['#eef2f6', 1.4], fill: 0.35, face: 0.7 },
};

const SOURCES = {
  'gas-lamp': { color: '#ffd59e', intensity: 7, lift: 0.0 },
  fire: { color: '#ff8c40', intensity: 14, lift: 0.25 },
  candle: { color: '#ffc477', intensity: 1.8, lift: 0.2 },
  'oil-lamp': { color: '#ffd08a', intensity: 4, lift: 0.3 },
};

export function applyLighting(THREE, resolved, scene3, renderer) {
  const p = PRESETS[resolved.lights.preset] ?? PRESETS['gaslit-night'];
  renderer.toneMappingExposure = p.exposure;
  scene3.background = new THREE.Color(p.background);
  scene3.add(new THREE.HemisphereLight(p.sky, p.ground, p.hemi));
  scene3.add(new THREE.AmbientLight(p.ambient[0], p.ambient[1]));
  if (p.sun) {
    // daylight through the windows: one soft directional light from the first window's wall
    const win = resolved.room.openings.find(o => o.kind === 'window');
    const sun = new THREE.DirectionalLight(p.sun[0], p.sun[1]);
    if (win) {
      const f = wallFrame(win.wall, resolved.room.size);
      sun.position.set(f.centre[0] - f.n[0] * 4, 4, f.centre[1] - f.n[1] * 4);
    } else sun.position.set(2, 4, 3);
    scene3.add(sun);
  }

  // Fill from the hero camera's side, aimed at what the hero shot looks at, so faces turned to the reader
  // aren't left in the dark by a fire or candle behind them.
  const hero = resolved.cameras.hero;
  const fill = new THREE.DirectionalLight('#fff0dc', p.fill);
  fill.position.set(hero.position[0], hero.position[1] + 0.6, hero.position[2]);
  fill.target.position.set(...hero.target);
  scene3.add(fill, fill.target);
  // A soft light in front of each character's face (no shadows, short reach), so their front reads
  // whichever way the room's own lights fall.
  for (const c of resolved.characters) {
    const fwd = [Math.sin(c.rotationY), Math.cos(c.rotationY)];
    const face = new THREE.PointLight('#ffe9d0', p.face * Math.min(1, c.height / 1.6), 3.2, 2);
    face.position.set(c.position[0] + fwd[0] * 1.1, c.height * 0.85, c.position[2] + fwd[1] * 1.1);
    scene3.add(face);
  }

  for (const s of resolved.lights.sources) {
    const cfg = SOURCES[s.kind];
    const light = new THREE.PointLight(cfg.color, cfg.intensity, 0, 2);
    light.position.set(s.position[0], s.position[1] + cfg.lift, s.position[2]);
    if (s.wall) {
      const f = wallFrame(s.wall, resolved.room.size);
      light.position.x += f.n[0] * 0.15;
      light.position.z += f.n[1] * 0.15;
    }
    scene3.add(light);
  }

  return {
    addSourceMeshes() {
      const parts = { flame: [], glow: [], brass: [], dark: [], wax: [] };
      for (const s of resolved.lights.sources) addFixture(THREE, s, resolved, parts);
      const mats = {
        flame: new THREE.MeshStandardMaterial({ color: '#ffb347', emissive: '#ff9a2e', emissiveIntensity: 2.2 }),
        glow: new THREE.MeshStandardMaterial({ color: '#fff1d6', emissive: '#ffd59e', emissiveIntensity: 1.6, roughness: 0.3 }),
        brass: new THREE.MeshStandardMaterial({ color: '#b48a3c', metalness: 0.8, roughness: 0.35 }),
        dark: new THREE.MeshStandardMaterial({ color: '#2a1a12', roughness: 0.9, emissive: '#3a0e02', emissiveIntensity: 0.6 }),
        wax: new THREE.MeshStandardMaterial({ color: '#f3ead8', roughness: 0.8 }),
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
        scene3.add(mesh);
      }
    },
  };
}

function addFixture(THREE, s, resolved, parts) {
  const [x, y, z] = s.position;
  const at = (g, dx, dy, dz) => g.translate(x + dx, y + dy, z + dz);
  if (s.kind === 'gas-lamp') {
    const f = wallFrame(s.wall, resolved.room.size);
    const back = 0.12; // the resolved position is 12 cm off the wall
    const arm = new THREE.BoxGeometry(0.03, 0.03, back + 0.02);
    arm.rotateY(Math.atan2(f.n[0], f.n[1]));
    parts.brass.push(at(arm, -f.n[0] * back / 2, 0, -f.n[1] * back / 2));
    parts.brass.push(at(new THREE.CylinderGeometry(0.05, 0.06, 0.04, 12), 0, 0.0, 0));
    parts.glow.push(at(new THREE.SphereGeometry(0.085, 14, 10), 0, 0.1, 0));
    parts.brass.push(at(new THREE.BoxGeometry(0.1, 0.16, 0.02).rotateY(Math.atan2(f.n[0], f.n[1])), -f.n[0] * back, 0, -f.n[1] * back));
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
    parts.brass.push(at(new THREE.CylinderGeometry(0.05, 0.06, 0.02, 12), 0, 0.01, 0));
    parts.wax.push(at(new THREE.CylinderGeometry(0.015, 0.015, 0.16, 10), 0, 0.1, 0));
    parts.flame.push(at(new THREE.ConeGeometry(0.012, 0.04, 8), 0, 0.2, 0));
  } else if (s.kind === 'oil-lamp') {
    parts.brass.push(at(new THREE.CylinderGeometry(0.05, 0.08, 0.12, 14), 0, 0.06, 0));
    parts.glow.push(at(new THREE.CylinderGeometry(0.035, 0.045, 0.16, 14), 0, 0.2, 0));
    parts.glow.push(at(new THREE.SphereGeometry(0.1, 14, 10), 0, 0.34, 0));
  }
}
