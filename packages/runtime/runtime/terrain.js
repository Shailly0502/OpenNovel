// What's beyond the walls: the gradient sky dome, light fog, and a simple backdrop seen through the windows
// (docs/ARCHITECTURE.md, "Style": simple silhouettes, no photographic images). Centred on the building.
//   - city (skyline, downtown, urban, town): the rooms sit on an upper floor; a ring of plain towers stands on a
//     street-level ground far below, fading into the haze
//   - schoolyard (school, yard, playground): a paved yard round the building with a fence, a couple of basketball
//     posts, then grass and a ring of trees
//   - anything else (garden, park, countryside…): grass at floor level and a ring of trees; exteriors (phase 3)
//     add more
// Everything here is outside the room, casts no shadows, and is merged into a couple of draw calls.
import * as THREE from '../vendor/three.module.min.js';
import { mergeGeometries } from '../vendor/BufferGeometryUtils.js';
import { buildingBox } from './rooms.js';

export const CITY_FLOOR = 18;      // metres between the street and the room's floor in a city view

// Gradient sky dome: top colour overhead, horizon colour at eye level, ground colour below. Not raycastable,
// casts no shadows, drawn behind everything.
// Big enough to hold every camera, the cutaway overview included; centred on the building.
export function skyRadius(resolved) {
  const b = buildingBox(resolved);
  return Math.max(45, Math.hypot(b.w, b.d) * 1.6 + 20);
}

export function createSky(colors, radius = 45, centre = [0, 0]) {
  const geo = new THREE.SphereGeometry(radius, 32, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false, toneMapped: false,
    uniforms: {
      top: { value: new THREE.Color(colors.top) },
      horizon: { value: new THREE.Color(colors.horizon) },
      bottom: { value: new THREE.Color(colors.bottom) },
    },
    vertexShader: `varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform vec3 top; uniform vec3 horizon; uniform vec3 bottom; varying vec3 vDir;
      void main() {
        float h = vDir.y;
        vec3 c = h > 0.0 ? mix(horizon, top, pow(smoothstep(0.0, 1.0, h), 0.6)) : mix(horizon, bottom, smoothstep(0.0, 0.25, -h));
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }`,
  });
  const sky = new THREE.Mesh(geo, mat);
  sky.position.set(centre[0], 0, centre[1]);
  sky.name = 'sky';
  sky.renderOrder = -1;
  sky.frustumCulled = false;
  sky.userData.ignoreRaycast = true;
  sky.raycast = () => {};
  return sky;
}

// Deterministic PRNG, so the same scene always shows the same skyline.
function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A facade tile: pale frame around a darker glass window (multiplied by each tower's tone).
function windowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#eef0f2'; g.fillRect(0, 0, 64, 64);
  g.fillStyle = '#6f8396'; g.fillRect(6, 10, 52, 34);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// After dark: a 4 × 4 block of facade tiles, about half of them lit warm (seeded), as a colour map and a matching
// glow map, so the city outside reads as evening or night without any light sources.
function litWindowTextures(share) {
  const rand = rng(77);
  const make = lit => {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = lit ? '#000000' : '#8a8f98'; g.fillRect(0, 0, 256, 256);
    return { c, g };
  };
  const base = make(false), glow = make(true);
  for (let i = 0; i < 4; i++) for (let k = 0; k < 4; k++) {
    const on = rand() < share, warm = rand() < 0.75 ? '#ffd49a' : '#f3efe2';
    base.g.fillStyle = on ? warm : '#3b4552';
    base.g.fillRect(i * 64 + 6, k * 64 + 10, 52, 34);
    if (on) { glow.g.fillStyle = warm; glow.g.fillRect(i * 64 + 6, k * 64 + 10, 52, 34); }
  }
  const tex = c => { const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t; };
  return { map: tex(base.c), emissiveMap: tex(glow.c) };
}

const isCity = outside => /city|skyline|downtown|urban|town|street/i.test(outside ?? '');
const isSchoolyard = outside => /school|yard|playground|playing field/i.test(outside ?? '');

// Coloured boxes and cones merged into one vertex-coloured geometry (one draw call).
function coloured(geo, color) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  g.deleteAttribute('uv');
  const c = new THREE.Color(color), col = new Float32Array(g.attributes.position.count * 3);
  for (let i = 0; i < g.attributes.position.count; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

export function createBackdrop(resolved, sky, scene3) {
  const group = new THREE.Group();
  group.name = 'backdrop';
  const hasWindows = resolved.rooms.some(r => r.openings.some(o => o.kind === 'window'));
  if (!hasWindows || !resolved.outside || resolved.outside === 'none') return group;
  const box = buildingBox(resolved);
  group.position.set(box.cx, 0, box.cz);                    // everything below is relative to the building's middle

  const horizon = new THREE.Color(sky.horizon), bottom = new THREE.Color(sky.bottom);
  scene3.fog = new THREE.Fog(horizon, 45, 140);
  const city = isCity(resolved.outside);
  const groundY = city ? -CITY_FLOOR : -0.02;

  // ground: a wide disc, the colour of the haze near the horizon for a city, a soft green for anything else
  const groundColor = city ? bottom.clone().lerp(new THREE.Color('#8f9296'), 0.6) : new THREE.Color('#8fa877').lerp(bottom, 0.2);
  const ground = new THREE.Mesh(new THREE.CircleGeometry(220, 48).rotateX(-Math.PI / 2).translate(0, groundY, 0),
    new THREE.MeshStandardMaterial({ color: groundColor, roughness: 1 }));
  ground.name = 'backdrop-ground';
  ground.userData.backdrop = true;
  group.add(ground);

  if (city) {
    // two rings of towers around the room, seeded; colours from pale stone to blue-grey glass. After dark (evening,
    // night) the towers are dusky and about half their windows glow warm.
    const dark = { evening: { tone: 0.62, lit: 0.38 }, night: { tone: 0.32, lit: 0.4 } }[resolved.lights?.preset];
    const rand = rng(1234);
    const tones = ['#c9ccd0', '#b7bec6', '#a4adb8', '#d6d2c9', '#9aa4b1', '#c3c7c2'].map(h => new THREE.Color(h).multiplyScalar(dark?.tone ?? 1));
    const tile = dark ? 4 : 1;                                   // the lit texture holds 4 × 4 windows
    const geos = [];
    const clear = Math.hypot(box.w, box.d) / 2 + 14;          // nothing closer than this to the building
    // near ring: mostly lower than the window, so the view goes over it; far ring: the skyline proper
    for (const [r0, r1, step, hMin, hMax] of [[clear + 10, clear + 22, 8, 0.4, 1.4], [clear + 32, clear + 62, 5, 1.0, 3.6]]) {
      for (let a = 0; a < 360; a += step + rand() * step * 0.6) {
        const rad = (a * Math.PI) / 180, r = r0 + rand() * (r1 - r0);
        const w = 7 + rand() * 12, d = 7 + rand() * 12;
        const h = CITY_FLOOR * (hMin + rand() * (hMax - hMin));
        const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
        // window grid: one texture repeat per 4 m across and 3.5 m up each facade; roofs take the frame colour
        const uv = g.attributes.uv;
        for (let i = 0; i < uv.count; i++) {
          const face = Math.floor(i / 6);                     // +x, -x, +y, -y, +z, -z
          const across = face < 2 ? d : w;
          if (face === 2 || face === 3) uv.setXY(i, 0.02, 0.02);
          else uv.setXY(i, (uv.getX(i) * across) / 4 / tile + (dark ? a * 0.37 : 0), (uv.getY(i) * h) / 3.5 / tile);
        }
        g.rotateY(rad + (rand() - 0.5) * 0.3);
        g.translate(Math.sin(rad) * r, groundY + h / 2, Math.cos(rad) * r);
        const c = tones[Math.floor(rand() * tones.length)];
        const col = new Float32Array(g.attributes.position.count * 3);
        for (let i = 0; i < g.attributes.position.count; i++) {
          // faces a touch darker towards the street, so the towers read as volumes
          const k = 0.82 + 0.18 * Math.min(1, (g.attributes.position.getY(i) - groundY) / h);
          col[i * 3] = c.r * k; col[i * 3 + 1] = c.g * k; col[i * 3 + 2] = c.b * k;
        }
        g.setAttribute('color', new THREE.BufferAttribute(col, 3));
        geos.push(g);
      }
    }
    const lit = dark ? litWindowTextures(dark.lit) : null;
    const towers = new THREE.Mesh(mergeGeometries(geos, false), new THREE.MeshStandardMaterial({
      vertexColors: true, roughness: 0.85, map: lit ? lit.map : windowTexture(),
      ...(lit ? { emissive: '#ffffff', emissiveMap: lit.emissiveMap, emissiveIntensity: 0.7 } : {}),
    }));
    towers.name = 'backdrop-city';
    towers.userData.backdrop = true;
    group.add(towers);
  }
  if (!city) {
    // trees all round at a distance (and a schoolyard's fence and basketball posts closer in), seeded
    const rand = rng(4321);
    const geos = [];
    const near = Math.hypot(box.w, box.d) / 2;
    if (isSchoolyard(resolved.outside)) {
      const yard = near + 14;
      const paving = new THREE.Mesh(new THREE.CircleGeometry(yard, 48).rotateX(-Math.PI / 2).translate(0, -0.01, 0),
        new THREE.MeshStandardMaterial({ color: '#b9b4a8', roughness: 1 }));
      paving.name = 'backdrop-yard';
      paving.userData.backdrop = true;
      group.add(paving);
      // a mesh fence round the yard: posts every 2.5 m and two rails
      const posts = Math.round((2 * Math.PI * yard) / 2.5);
      for (let k = 0; k < posts; k++) {
        const a = (k / posts) * Math.PI * 2;
        geos.push(coloured(new THREE.BoxGeometry(0.06, 1.8, 0.06).translate(Math.sin(a) * yard, 0.9, Math.cos(a) * yard), '#5c6166'));
      }
      for (const y of [0.15, 1.75]) geos.push(coloured(new THREE.TorusGeometry(yard, 0.025, 4, 96).rotateX(Math.PI / 2).translate(0, y, 0), '#5c6166'));
      // two basketball posts facing each other across the yard, on the side the windows see first
      for (const s of [-1, 1]) {
        const x = s * (near + 5), z = near * 0.2 + 6;
        geos.push(coloured(new THREE.CylinderGeometry(0.06, 0.06, 3.05, 8).translate(x, 1.525, z), '#5c6166'));
        geos.push(coloured(new THREE.BoxGeometry(0.05, 1.05, 1.8).translate(x - s * 0.5, 3.3, z), '#f2f0ea'));
        geos.push(coloured(new THREE.TorusGeometry(0.23, 0.02, 4, 16).rotateX(Math.PI / 2).translate(x - s * 0.8, 3.05, z), '#d0663a'));
      }
    }
    const r0 = near + 22;
    for (let a = 0; a < 360; a += 6 + rand() * 6) {
      const rad = (a * Math.PI) / 180, r = r0 + rand() * 25, h = 5 + rand() * 6;
      const x = Math.sin(rad) * r, z = Math.cos(rad) * r;
      geos.push(coloured(new THREE.CylinderGeometry(0.18, 0.25, h * 0.35, 6).translate(x, h * 0.175, z), '#6c5440'));
      geos.push(coloured(new THREE.ConeGeometry(h * 0.28, h * 0.75, 8).translate(x, h * 0.35 + h * 0.375, z), rand() < 0.5 ? '#5f8a4f' : '#6f9a58'));
    }
    const trees = new THREE.Mesh(mergeGeometries(geos, false), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }));
    trees.name = 'backdrop-landscape';
    trees.userData.backdrop = true;
    group.add(trees);
  }
  for (const m of group.children) { m.castShadow = false; m.receiveShadow = false; }
  return group;
}
