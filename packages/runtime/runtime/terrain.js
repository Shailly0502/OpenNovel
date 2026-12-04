// What's beyond the walls: the gradient sky dome, light fog, and a simple backdrop seen through the windows
// (docs/ARCHITECTURE.md, "Style": simple silhouettes, no photographic images). Centred on the building.
//   - city (skyline, downtown, urban, town): the rooms sit on an upper floor; a ring of plain towers stands on a
//     street-level ground far below, fading into the haze
//   - schoolyard (school, yard, playground): a paved yard round the building with a fence, a couple of basketball
//     posts, then grass and a ring of trees
//   - anything else (garden, park, countryside…): grass at floor level and a ring of trees
// Exteriors get their own ground, edge, near view and far backdrop (createExterior, below).
// Everything here is outside the room, casts no shadows, and is merged into a couple of draw calls.
import * as THREE from '../vendor/three.module.min.js';
import { mergeGeometries } from '../vendor/BufferGeometryUtils.js';
import { buildingBox } from './rooms.js';

export const CITY_FLOOR = 18;      // metres between the street and the room's floor in a city view

// Gradient sky dome: top colour overhead, horizon colour at eye level, ground colour below. Not raycastable,
// casts no shadows, drawn behind everything.
// Big enough to hold every camera, the cutaway overview included; centred on the building.
export function skyRadius(resolved) {
  if (resolved.exterior) return 300;                 // the far backdrop stands up to ~250 m out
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

export function createBackdrop(resolved, sky, scene3, brief) {
  if (resolved.exterior) return createExterior(resolved, sky, scene3, brief);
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

// ---------------- exteriors (docs/ARCHITECTURE.md, "Exteriors: limited worlds") ----------------
// Three rings round the walkable area, all seeded so a scene always looks the same:
//   1. the walkable area in full detail: its ground (named 'floor', so the self-tests stand things on it), paths,
//      and the edge that visibly stops the visitor all the way round (userData.edge; a closed gate where they came in)
//   2. a near view just beyond the edge: low-detail trees as instanced copies, no collision, no shadows
//   3. the far backdrop by `vista`: mountain ridges, hills, a town, forest or the sea, as flat silhouettes fading
//      into a 360° fog under the gradient sky
// Everything static is merged into a handful of meshes.

const GROUND = { gravel: '#cfc8b8', grass: '#8ea766', moss: '#73864f', stone: '#b3ada2', dirt: '#a68a68', sand: '#d8c9a3' };

function groundTexture(finish, hex) {
  const rand = rng(11);
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d');
  g.fillStyle = hex; g.fillRect(0, 0, 256, 256);
  const dots = (n, size, alpha, light) => { for (let k = 0; k < n; k++) { g.fillStyle = `rgba(${light && rand() < 0.5 ? '255,255,255' : '0,0,0'},${(rand() * alpha).toFixed(3)})`; g.fillRect(rand() * 256, rand() * 256, size * (0.5 + rand()), size * (0.5 + rand())); } };
  if (finish === 'gravel' || finish === 'sand' || finish === 'dirt') dots(finish === 'gravel' ? 5000 : 2500, finish === 'gravel' ? 3 : 2, finish === 'gravel' ? 0.14 : 0.08, true);
  else if (finish === 'grass' || finish === 'moss') { dots(3000, 2, 0.1, true); for (let k = 0; k < 40; k++) { g.fillStyle = `rgba(0,0,0,${(rand() * 0.05).toFixed(3)})`; g.beginPath(); g.arc(rand() * 256, rand() * 256, 10 + rand() * 30, 0, Math.PI * 2); g.fill(); } }
  else if (finish === 'stone') { g.fillStyle = 'rgba(0,0,0,.09)'; for (let k = 0; k <= 4; k++) { g.fillRect(k * 64, 0, 2, 256); g.fillRect(0, k * 64, 256, 2); } dots(1500, 2, 0.06, true); }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// The boundary as a closed loop of points, clockwise seen from above, starting at the entrance side's middle.
function boundary(ext) {
  const [W, D] = ext.size, hx = W / 2, hz = D / 2;
  if (ext.shape === 'round') {
    const n = 72, start = { north: Math.PI, south: 0, east: Math.PI / 2, west: -Math.PI / 2 }[ext.edge.entrance];
    return Array.from({ length: n }, (_, k) => { const a = start + (k / n) * Math.PI * 2; return [Math.sin(a) * hx, Math.cos(a) * hz]; });
  }
  const c = { north: [[0, -hz], [-hx, -hz], [-hx, hz], [hx, hz], [hx, -hz]], south: [[0, hz], [hx, hz], [hx, -hz], [-hx, -hz], [-hx, hz]], east: [[hx, 0], [hx, hz], [-hx, hz], [-hx, -hz], [hx, -hz]], west: [[-hx, 0], [-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]] }[ext.edge.entrance];
  return c;
}

// Runs along the boundary between the gate's two sides: [{ a, b, len, ux, uz, nx, nz }] with n pointing outwards.
function edgeRuns(ext) {
  const pts = boundary(ext), gate = ext.edge.gate.width / 2;
  const loop = [...pts, pts[0]];
  const runs = [];
  for (let i = 0; i < loop.length - 1; i++) {
    let a = loop[i], b = loop[i + 1];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-6) continue;
    const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len;
    // outward normal: the loop runs clockwise seen from above (x east, z south), so outward is (-uz, ux)... checked
    // against the centre instead, to be safe for every shape
    let nx = uz, nz = -ux;
    if ((a[0] + b[0]) * nx + (a[1] + b[1]) * nz < 0) { nx = -nx; nz = -nz; }
    // the gate sits at the loop's start (the first run begins there, the last run ends there)
    let t0 = 0, t1 = len;
    if (i === 0) t0 = Math.min(len, gate);
    if (i === loop.length - 2) t1 = Math.max(0, len - gate);
    if (ext.shape === 'round') {           // the gate eats into the runs next to the loop's start point
      const d0 = Math.hypot(a[0] - pts[0][0], a[1] - pts[0][1]), d1 = Math.hypot(b[0] - pts[0][0], b[1] - pts[0][1]);
      if (d0 < gate && d1 < gate) continue;
      if (d0 < gate) t0 = Math.min(len, gate - d0);
      if (d1 < gate) t1 = Math.max(0, len - (gate - d1));
    }
    if (t1 - t0 < 0.05) continue;
    const pa = [a[0] + ux * t0, a[1] + uz * t0], pb = [a[0] + ux * t1, a[1] + uz * t1];
    runs.push({ a: pa, b: pb, len: t1 - t0, ux, uz, nx, nz });
  }
  return runs;
}

// A box spanning a run, `out0`..`out1` metres outward from the boundary line, y0..y1, as coloured geometry.
function runBox(run, out0, out1, y0, y1, color, s0 = 0, s1 = run.len) {
  const len = s1 - s0, mid = (s0 + s1) / 2, out = (out0 + out1) / 2;
  const g = new THREE.BoxGeometry(len, y1 - y0, out1 - out0);
  g.rotateY(Math.atan2(-run.uz, run.ux));
  g.translate(run.a[0] + run.ux * mid + run.nx * out, (y0 + y1) / 2, run.a[1] + run.uz * mid + run.nz * out);
  return coloured(g, color);
}

function buildEdge(ext, pal, rand, geos) {
  const runs = edgeRuns(ext);
  const plaster = pal.walls?.plain ?? '#e6ddc9', tile = '#4a4a4c', wood = '#5b3f2c', stone = '#9c968b';
  for (const run of runs) {
    switch (ext.edge.kind) {
      case 'garden-wall': {
        // tsuiji: a stone footing, plastered wall, a tiled cap with eaves both sides; pieces every ~3 m so long walls
        // still shade gently
        geos.push(runBox(run, 0, 0.55, 0, 0.45, stone));
        geos.push(runBox(run, 0.03, 0.52, 0.45, 2.05, plaster));
        geos.push(runBox(run, 0.0, 0.55, 1.62, 1.66, '#d4c9b2'));
        geos.push(runBox(run, -0.18, 0.73, 2.05, 2.12, wood));
        geos.push(runBox(run, -0.22, 0.77, 2.12, 2.22, tile));
        geos.push(runBox(run, 0.12, 0.43, 2.22, 2.38, tile));
        break;
      }
      case 'hedge': {
        const k = Math.max(1, Math.round(run.len / 1.4));
        for (let i = 0; i < k; i++) {
          const s0 = (run.len * i) / k, s1 = (run.len * (i + 1)) / k, h = 1.5 + rand() * 0.25;
          geos.push(runBox(run, 0, 1.0, 0, h, rand() < 0.5 ? '#5d7e45' : '#56763f', s0, s1 + 0.02));
        }
        break;
      }
      case 'fence': {
        // kenninji-gaki: a tight screen of split bamboo between posts, with dark tie rails
        geos.push(runBox(run, 0.02, 0.1, 0, 1.6, '#b9a868'));
        for (const y of [0.4, 0.95, 1.45]) geos.push(runBox(run, -0.03, 0.15, y, y + 0.05, '#3a3734'));
        const k = Math.max(1, Math.round(run.len / 1.8));
        for (let i = 0; i <= k; i++) { const s = (run.len * i) / k; geos.push(runBox(run, -0.04, 0.16, 0, 1.7, wood, s - 0.06, s + 0.06)); }
        break;
      }
      case 'water': {
        // a low stone kerb on the boundary; the water itself is drawn below (a band outside)
        geos.push(runBox(run, 0, 0.45, -0.05, 0.3, stone));
        break;
      }
      case 'rocks': {
        let s = 0;
        while (s < run.len) {
          const w = 0.8 + rand() * 0.9, h = 0.6 + rand() * 0.8;
          const g = new THREE.DodecahedronGeometry(0.5, 0);
          g.scale(w * 1.1, h, 0.9 + rand() * 0.4);
          g.rotateY(rand() * Math.PI);
          const m = s + w / 2;
          g.translate(run.a[0] + run.ux * m + run.nx * 0.75, h * 0.42, run.a[1] + run.uz * m + run.nz * 0.75);
          geos.push(coloured(g, rand() < 0.5 ? '#9a958b' : '#8b867c'));
          s += w * 0.85;
        }
        break;
      }
      case 'tree-line': {
        geos.push(runBox(run, 0.1, 1.0, 0, 1.0, '#5a7a44'));            // undergrowth closes the gaps between trunks
        let s = 0.4;
        while (s < run.len) {
          const h = 6 + rand() * 4, x = run.a[0] + run.ux * s + run.nx * (1.0 + rand() * 0.6), z = run.a[1] + run.uz * s + run.nz * (1.0 + rand() * 0.6);
          geos.push(coloured(new THREE.CylinderGeometry(0.16, 0.22, h * 0.45, 6).translate(x, h * 0.225, z), '#6c5440'));
          geos.push(coloured(new THREE.ConeGeometry(h * 0.22, h * 0.7, 7).translate(x, h * 0.3 + h * 0.35, z), rand() < 0.5 ? '#4f7240' : '#5a7d48'));
          s += 1.4 + rand() * 0.8;
        }
        break;
      }
    }
  }
}

// The gate the visitor came in by: always closed (the edge runs on through it), so nothing reads as a way out.
function buildGate(ext, pal, geos) {
  const pts = boundary(ext), [x, z] = pts[0];
  const n = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] }[ext.edge.entrance];
  const t = [-n[1], n[0]];
  const w = ext.edge.gate.width, wood = '#5b3f2c', tile = '#4a4a4c', leaf = '#7a5a3f';
  const put = (g, along, out, y) => { g.rotateY(Math.atan2(-t[1], t[0])); g.translate(x + t[0] * along + n[0] * out, y, z + t[1] * along + n[1] * out); return g; };
  const roofed = ext.edge.kind === 'garden-wall';
  const H = roofed ? 2.6 : 2.0;
  for (const s of [-1, 1]) geos.push(coloured(put(new THREE.BoxGeometry(0.22, H, 0.22), s * (w / 2 + 0.05), 0.25, H / 2), wood));
  geos.push(coloured(put(new THREE.BoxGeometry(w + 0.6, 0.2, 0.24), 0, 0.25, H - 0.1), wood));
  // two closed leaves with a centre seam and battens
  for (const s of [-1, 1]) {
    geos.push(coloured(put(new THREE.BoxGeometry(w / 2 - 0.02, H - 0.35, 0.07), s * (w / 4), 0.25, (H - 0.35) / 2 + 0.05), leaf));
    for (const y of [0.4, H * 0.5, H - 0.6]) geos.push(coloured(put(new THREE.BoxGeometry(w / 2 - 0.1, 0.06, 0.1), s * (w / 4), 0.25, y), wood));
  }
  // the meeting stile over the seam, so the closed gate has no see-through gap
  geos.push(coloured(put(new THREE.BoxGeometry(0.08, H - 0.35, 0.1), 0, 0.25, (H - 0.35) / 2 + 0.05), wood));
  if (roofed) {
    geos.push(coloured(put(new THREE.BoxGeometry(w + 1.6, 0.14, 1.5), 0, 0.25, H + 0.12), tile));
    geos.push(coloured(put(new THREE.BoxGeometry(w + 1.2, 0.22, 0.6), 0, 0.25, H + 0.3), tile));
  }
}

// Near view: trees just beyond the edge (no collision, no shadows), as two instanced meshes (trunks, canopies).
function buildNearRing(ext, rand, autumn) {
  const group = [];
  const [W, D] = ext.size;
  const extra = ext.edge.kind === 'water' ? 6 : ext.edge.kind === 'tree-line' ? 3 : 2;
  const spots = [];
  const n = Math.round((W + D) * 2.2);
  for (let k = 0; k < n; k++) {
    const a = rand() * Math.PI * 2, out = extra + rand() * 16;
    // a point outside the boundary along this direction
    const dx = Math.sin(a), dz = Math.cos(a);
    const tEdge = ext.shape === 'round' ? 1 / Math.hypot(dx / (W / 2), dz / (D / 2)) : Math.min(Math.abs((W / 2) / (dx || 1e-6)), Math.abs((D / 2) / (dz || 1e-6)));
    const r = tEdge + out;
    spots.push({ x: dx * r, z: dz * r, h: 5 + rand() * 7, kind: rand() });
  }
  if (!spots.length) return group;
  const trunk = new THREE.CylinderGeometry(0.15, 0.22, 1, 6).translate(0, 0.5, 0);
  const crown = new THREE.IcosahedronGeometry(0.5, 0).translate(0, 0.5, 0);
  const trunks = new THREE.InstancedMesh(trunk, new THREE.MeshStandardMaterial({ color: '#6c5440', roughness: 1 }), spots.length);
  const crowns = new THREE.InstancedMesh(crown, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, flatShading: true }), spots.length);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
  const greens = ['#5c8048', '#4f7240', '#6a8c4f', '#3f5f3d'], warm = ['#b5452f', '#c86b2f', '#d08a3c', '#5c8048'];
  spots.forEach((t, i) => {
    m.compose(p.set(t.x, 0, t.z), q.identity(), s.set(1, t.h * 0.4, 1)); trunks.setMatrixAt(i, m);
    m.compose(p.set(t.x, t.h * 0.3, t.z), q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), t.kind * 6), s.set(t.h * 0.55, t.h * 0.75, t.h * 0.55)); crowns.setMatrixAt(i, m);
    const list = autumn ? warm : greens;
    crowns.setColorAt(i, new THREE.Color(list[Math.floor(t.kind * list.length) % list.length]));
  });
  for (const mesh of [trunks, crowns]) { mesh.name = 'near-ring'; mesh.userData.backdrop = true; mesh.castShadow = false; mesh.receiveShadow = false; group.push(mesh); }
  return group;
}

// A closed ridge round the world at radius r: heights from layered sines (seeded), as a strip from below the
// ground up to the ridge line, coloured from `base` (its foot) to `top`.
function ridge(r, hMin, hMax, seed, base, top, segments = 160) {
  const rand = rng(seed), waves = Array.from({ length: 4 }, (_, k) => ({ f: 2 + k * 3 + Math.floor(rand() * 3), p: rand() * Math.PI * 2, a: 1 / (k + 1) }));
  const pos = [], col = [];
  const cb = new THREE.Color(base), ct = new THREE.Color(top);
  const h = a => { let v = 0, n = 0; for (const w of waves) { v += Math.sin(a * w.f + w.p) * w.a; n += w.a; } return hMin + (hMax - hMin) * (0.5 + 0.5 * v / n); };
  for (let k = 0; k < segments; k++) {
    const a0 = (k / segments) * Math.PI * 2, a1 = ((k + 1) / segments) * Math.PI * 2;
    const p = (a, y) => [Math.sin(a) * r, y, Math.cos(a) * r];
    const q = [p(a0, -4), p(a1, -4), p(a1, h(a1)), p(a0, -4), p(a1, h(a1)), p(a0, h(a0))];
    for (const v of q) { pos.push(...v); const c = v[1] <= -3.9 ? cb : ct.clone().lerp(cb, 0.15); col.push(c.r, c.g, c.b); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}

function buildVista(ext, sky, rand) {
  const horizon = new THREE.Color(sky.horizon), haze = (hex, k) => new THREE.Color(hex).lerp(horizon, k).getStyle();
  const geos = [];
  const size = Math.max(...ext.size);
  const R = size / 2 + 40;
  switch (ext.vista) {
    case 'mountains':
      geos.push(ridge(R + 160, 25, 80, 31, haze('#6f7f8a', 0.55), haze('#8a98a3', 0.6)));
      geos.push(ridge(R + 110, 14, 48, 32, haze('#5d7060', 0.35), haze('#6f8070', 0.4)));
      geos.push(ridge(R + 65, 5, 20, 33, haze('#577052', 0.15), haze('#62795a', 0.2)));
      break;
    case 'countryside':
      geos.push(ridge(R + 140, 8, 26, 41, haze('#73866a', 0.5), haze('#8a9b80', 0.55)));
      geos.push(ridge(R + 70, 2, 9, 42, haze('#7f9a5f', 0.2), haze('#8ba567', 0.25)));
      break;
    case 'forest':
      geos.push(ridge(R + 150, 12, 35, 51, haze('#4c6648', 0.5), haze('#5d7458', 0.55)));
      for (let k = 0; k < 260; k++) {
        const a = rand() * Math.PI * 2, r = R + 15 + rand() * 50, h = 8 + rand() * 9;
        geos.push(coloured(new THREE.ConeGeometry(h * 0.25, h, 6).translate(Math.sin(a) * r, h / 2, Math.cos(a) * r), haze(rand() < 0.5 ? '#3f5f3d' : '#4a6b45', 0.2 + (r - R) / 200)));
      }
      break;
    case 'town':
      geos.push(ridge(R + 150, 10, 30, 61, haze('#788690', 0.55), haze('#8c99a2', 0.6)));
      for (let k = 0; k < 220; k++) {
        const a = rand() * Math.PI * 2, r = R + 10 + rand() * 60, w = 5 + rand() * 6, d = 5 + rand() * 6, h = 3 + rand() * 4;
        const x = Math.sin(a) * r, z = Math.cos(a) * r, rot = a + (rand() - 0.5) * 0.4;
        const k2 = haze('#d9cfbd', 0.25 + (r - R) / 240), roof = haze('#4f4c4a', 0.2 + (r - R) / 240);
        geos.push(coloured(new THREE.BoxGeometry(w, h, d).rotateY(rot).translate(x, h / 2, z), k2));
        geos.push(coloured(new THREE.ConeGeometry(Math.hypot(w, d) * 0.55, h * 0.6, 4).rotateY(rot + Math.PI / 4).translate(x, h + h * 0.3, z), roof));
      }
      break;
    case 'sea':
      geos.push(ridge(R + 190, 4, 14, 71, haze('#7e8c96', 0.6), haze('#909ea7', 0.65)));
      break;
  }
  if (!geos.length) return null;
  const merged = mergeGeometries(geos.map(g => { const n = g.index ? g.toNonIndexed() : g; if (n.attributes.uv) n.deleteAttribute('uv'); if (n.attributes.normal) n.deleteAttribute('normal'); return n; }), false);
  const mesh = new THREE.Mesh(merged, new THREE.MeshBasicMaterial({ vertexColors: true, fog: true, side: THREE.DoubleSide }));
  mesh.name = 'backdrop-vista';
  mesh.userData.backdrop = true;
  return mesh;
}

export function createExterior(resolved, sky, scene3, brief) {
  const ext = resolved.exterior, pal = resolved.style.palette;
  const group = new THREE.Group();
  group.name = 'exterior';
  const rand = rng(2024);
  const horizon = new THREE.Color(sky.horizon);
  scene3.fog = new THREE.Fog(horizon, 40, 260);
  const [W, D] = ext.size;
  // autumn when the brief says so (maples, autumn, fall): the near trees turn red and ochre
  const said = [brief?.title, brief?.mood, ...(brief?.items ?? []).map(i => i.what)].join(' ');
  const autumn = /autumn|fall|maple|momiji/i.test(said);

  // 1. the walkable area's ground, a little past the edge so the edge stands on it
  const groundHex = pal.ground?.[ext.ground] ?? GROUND[ext.ground] ?? GROUND.grass;
  const gTex = groundTexture(ext.ground, '#ffffff');
  const shape = ext.shape === 'round'
    ? new THREE.CircleGeometry(1, 72).scale(W / 2 + 1, D / 2 + 1, 1)
    : new THREE.PlaneGeometry(W + 2, D + 2);
  shape.rotateX(-Math.PI / 2);
  const uv = shape.attributes.uv, pos = shape.attributes.position;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / 2, -pos.getZ(i) / 2);
  const ground = new THREE.Mesh(shape, new THREE.MeshStandardMaterial({ map: gTex, color: groundHex, roughness: 1 }));
  ground.name = 'floor';
  ground.userData.surface = 'floor';
  ground.receiveShadow = true;
  group.add(ground);

  // the land round it, out to the horizon (a soft green, or the beach for a sea view)
  const landHex = ext.vista === 'sea' ? '#d6c7a0' : ext.vista === 'town' ? '#9aa57c' : '#87a062';
  const land = new THREE.Mesh(new THREE.CircleGeometry(280, 64).rotateX(-Math.PI / 2).translate(0, -0.03, 0), new THREE.MeshStandardMaterial({ color: new THREE.Color(landHex).lerp(new THREE.Color(sky.bottom), 0.15), roughness: 1 }));
  land.name = 'backdrop-ground';
  land.userData.backdrop = true;
  land.receiveShadow = true;
  group.add(land);
  if (ext.vista === 'sea') {
    const seaR = Math.max(W, D) / 2 + 30;
    const sea = new THREE.Mesh(new THREE.RingGeometry(seaR, 300, 64).rotateX(-Math.PI / 2).translate(0, -0.02, 0), new THREE.MeshStandardMaterial({ color: '#6f9bb0', roughness: 0.35 }));
    sea.name = 'backdrop-sea'; sea.userData.backdrop = true;
    group.add(sea);
  }

  // paths: gravel and paving as flat strips, stepping stones as separate flat stones (all walk-over, named floor)
  const pathGeos = [], stoneGeos = [];
  for (const p of ext.paths) {
    for (let i = 0; i < p.points.length - 1; i++) {
      const [a, b] = [p.points[i], p.points[i + 1]];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.05) continue;
      const ux = (b[0] - a[0]) / len, uz = (b[1] - a[1]) / len, rot = Math.atan2(ux, uz);
      if (p.surface === 'stepping-stones') {
        const prng = rng(Math.round(a[0] * 100 + a[1] * 7 + len * 13));
        for (let s = 0.4, k = 0; s < len - 0.2; s += 0.62, k++) {
          const off = (k % 2 ? 1 : -1) * p.width * 0.12, r = 0.26 + prng() * 0.1;
          const g = new THREE.CylinderGeometry(r, r * 1.05, 0.06, 7).scale(1.15, 1, 0.85).rotateY(prng() * Math.PI);
          g.translate(a[0] + ux * s - uz * off, 0.03, a[1] + uz * s + ux * off);
          stoneGeos.push(coloured(g, prng() < 0.5 ? '#9e998f' : '#8f8a80'));
        }
      } else {
        const g = new THREE.PlaneGeometry(p.width, len).rotateX(-Math.PI / 2).rotateY(rot);
        g.translate((a[0] + b[0]) / 2, 0.006, (a[1] + b[1]) / 2);
        pathGeos.push(coloured(g, p.surface === 'stone' ? '#bdb6a9' : '#ddd6c6'));
        // a stone kerb either side of a paved path
        if (p.surface === 'stone') for (const sd of [-1, 1]) {
          const k = new THREE.BoxGeometry(0.12, 0.05, len).rotateY(rot);
          k.translate((a[0] + b[0]) / 2 - uz * sd * (p.width / 2 + 0.06), 0.025, (a[1] + b[1]) / 2 + ux * sd * (p.width / 2 + 0.06));
          stoneGeos.push(coloured(k, '#8f8a80'));
        }
      }
    }
  }
  for (const [list, name] of [[pathGeos, 'floor'], [stoneGeos, 'floor']]) {
    if (!list.length) continue;
    const mesh = new THREE.Mesh(mergeGeometries(list, false), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 }));
    mesh.name = name; mesh.userData.surface = 'path'; mesh.receiveShadow = true;
    group.add(mesh);
  }

  // the edge, all the way round, and the closed gate
  const edgeGeos = [];
  buildEdge(ext, pal, rand, edgeGeos);
  buildGate(ext, pal, edgeGeos);
  const edge = new THREE.Mesh(mergeGeometries(edgeGeos, false), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 }));
  edge.name = 'edge';
  edge.userData.edge = true;
  edge.castShadow = edge.receiveShadow = true;
  group.add(edge);
  if (ext.edge.kind === 'water') {
    // a band of water outside the kerb, then a grassy far bank
    const inner = ext.shape === 'round' ? new THREE.RingGeometry(1, 1 + 6 / (Math.min(W, D) / 2), 72) : null;
    let water;
    if (inner) { water = inner.scale(W / 2 + 0.45, D / 2 + 0.45, 1); }
    else {
      const s = new THREE.Shape([new THREE.Vector2(-W / 2 - 6.5, -D / 2 - 6.5), new THREE.Vector2(W / 2 + 6.5, -D / 2 - 6.5), new THREE.Vector2(W / 2 + 6.5, D / 2 + 6.5), new THREE.Vector2(-W / 2 - 6.5, D / 2 + 6.5)]);
      s.holes.push(new THREE.Path([new THREE.Vector2(-W / 2 - 0.45, -D / 2 - 0.45), new THREE.Vector2(-W / 2 - 0.45, D / 2 + 0.45), new THREE.Vector2(W / 2 + 0.45, D / 2 + 0.45), new THREE.Vector2(W / 2 + 0.45, -D / 2 - 0.45)]));
      water = new THREE.ShapeGeometry(s);
    }
    water.rotateX(-Math.PI / 2).translate(0, -0.12, 0);
    const mesh = new THREE.Mesh(water, new THREE.MeshStandardMaterial({ color: '#6f9bb0', roughness: 0.3, metalness: 0 }));
    mesh.name = 'edge-water'; mesh.userData.edge = true; mesh.receiveShadow = true;
    group.add(mesh);
  }

  // 2. near view, 3. far backdrop
  for (const m of buildNearRing(ext, rand, autumn)) group.add(m);
  const vista = buildVista(ext, sky, rand);
  if (vista) group.add(vista);
  for (const m of group.children) if (m.userData.backdrop) { m.castShadow = false; m.receiveShadow = false; }
  return group;
}
