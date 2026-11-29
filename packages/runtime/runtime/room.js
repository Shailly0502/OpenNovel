// Procedural walls, floor, ceiling, windows and door. Geometry is merged per material to keep draw calls low.
import { mergeGeometries } from '../vendor/BufferGeometryUtils.js';

const T = 0.12; // wall thickness, built outside the room's inner faces

const WALLS = {
  north: { n: [0, 1], t: [1, 0] },
  south: { n: [0, -1], t: [-1, 0] },
  east: { n: [-1, 0], t: [0, 1] },
  west: { n: [1, 0], t: [0, -1] },
};

export function wallFrame(wall, size) {
  const [W, , D] = size;
  const { n, t } = WALLS[wall];
  const centre = wall === 'north' ? [0, -D / 2] : wall === 'south' ? [0, D / 2] : wall === 'east' ? [W / 2, 0] : [-W / 2, 0];
  return { n, t, centre, length: wall === 'north' || wall === 'south' ? W : D };
}

// Deterministic PRNG so textures are identical on every load.
function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function canvasTexture(THREE, size, draw) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  draw(c.getContext('2d'), size);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

const WALL_LOOKS = {
  'wallpaper-dark-green': { base: '#2c4434', motif: '#3a5a44', stripe: '#27402f', tile: 0.6 },
  'wallpaper-red': { base: '#6a2323', motif: '#7d2f2c', stripe: '#5e1f1f', tile: 0.6 },
  'wallpaper-cream': { base: '#d8c9a3', motif: '#c9b88e', stripe: '#cfbf97', tile: 0.6 },
  'panelled-oak': { base: '#6b4a2c', panel: '#5a3d23', tile: 1.0 },
  'plaster-white': { base: '#e4ddcd', tile: 1.0 },
};

const FLOOR_LOOKS = {
  boards: { base: '#7a5233', plank: 0.18, var: 0.12 },
  'dark-boards': { base: '#4b301f', plank: 0.18, var: 0.1 },
  flagstone: { base: '#77736b', stone: true },
  'carpet-red': { base: '#6b2024', carpet: true },
};

function wallTexture(THREE, look) {
  return canvasTexture(THREE, 256, (g, s) => {
    g.fillStyle = look.base; g.fillRect(0, 0, s, s);
    if (look.stripe) {
      g.fillStyle = look.stripe;
      for (let x = 0; x < s; x += s / 4) g.fillRect(x, 0, s / 16, s);
    }
    if (look.motif) {
      g.fillStyle = look.motif;
      for (const [cx, cy] of [[s / 4 + s / 32, s / 4], [s * 3 / 4 + s / 32, s * 3 / 4]]) {
        g.beginPath();
        g.moveTo(cx, cy - s / 7); g.quadraticCurveTo(cx + s / 9, cy, cx, cy + s / 7); g.quadraticCurveTo(cx - s / 9, cy, cx, cy - s / 7);
        g.fill();
      }
    }
    if (look.panel) {
      g.strokeStyle = look.panel; g.lineWidth = s / 28;
      g.strokeRect(s * 0.12, s * 0.1, s * 0.76, s * 0.8);
    }
  });
}

function floorTexture(THREE, look) {
  const rand = rng(7);
  return canvasTexture(THREE, 512, (g, s) => {
    g.fillStyle = look.base; g.fillRect(0, 0, s, s);
    const shade = (hex, k) => {
      const v = parseInt(hex.slice(1), 16);
      const ch = i => Math.max(0, Math.min(255, Math.round(((v >> i) & 255) * k)));
      return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
    };
    if (look.plank) {
      const rows = 8; // texture covers 8 planks across
      for (let r = 0; r < rows; r++) {
        let x = -rand() * s;
        while (x < s) {
          const len = s * (0.45 + rand() * 0.5);
          g.fillStyle = shade(look.base, 1 - look.var + rand() * look.var * 2);
          g.fillRect(x, (r * s) / rows, len, s / rows);
          g.fillStyle = 'rgba(0,0,0,.35)';
          g.fillRect(x, (r * s) / rows, 2, s / rows);
          x += len;
        }
        g.fillStyle = 'rgba(0,0,0,.4)';
        g.fillRect(0, (r * s) / rows, s, 2);
      }
    } else if (look.stone) {
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
        g.fillStyle = shade(look.base, 0.85 + rand() * 0.3);
        g.fillRect((x * s) / 4 + 3, (y * s) / 4 + 3, s / 4 - 6, s / 4 - 6);
      }
    } else if (look.carpet) {
      for (let i = 0; i < 4000; i++) {
        g.fillStyle = shade(look.base, 0.8 + rand() * 0.4);
        g.fillRect(rand() * s, rand() * s, 2, 2);
      }
    }
  });
}

// Box in wall space (s along the wall, y up, depth outward from the inner face), with world-planar UVs.
function wallBox(THREE, frame, s0, s1, y0, y1, d0, d1, uvTile) {
  const g = new THREE.BoxGeometry(s1 - s0, y1 - y0, d1 - d0);
  const theta = Math.atan2(frame.n[0], frame.n[1]);
  const along = (s0 + s1) / 2, out = (d0 + d1) / 2;
  const m = new THREE.Matrix4().makeRotationY(theta);
  // local +z is the inward normal; depth runs outward, so move by -n * out
  m.setPosition(frame.centre[0] + frame.t[0] * along - frame.n[0] * out, (y0 + y1) / 2, frame.centre[1] + frame.t[1] * along - frame.n[1] * out);
  g.applyMatrix4(m);
  if (uvTile) {
    const pos = g.attributes.position, uv = g.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      uv.setXY(i, (x * frame.t[0] + z * frame.t[1]) / uvTile, y / uvTile);
    }
  }
  return g;
}

export function buildRoom(THREE, resolved, scene3) {
  const [W, H, D] = resolved.room.size;
  const night = resolved.lights.preset !== 'overcast-day';
  const look = WALL_LOOKS[resolved.room.walls] ?? WALL_LOOKS['plaster-white'];
  const floorLook = FLOOR_LOOKS[resolved.room.floor] ?? FLOOR_LOOKS.boards;

  const mats = {
    wall: new THREE.MeshStandardMaterial({ map: wallTexture(THREE, look), roughness: 0.92 }),
    wood: new THREE.MeshStandardMaterial({ color: '#3d2416', roughness: 0.7 }),
    trim: new THREE.MeshStandardMaterial({ color: '#e8e0cf', roughness: 0.85 }),
    ceiling: new THREE.MeshStandardMaterial({ color: '#e9e2d2', roughness: 0.95 }),
    glass: new THREE.MeshStandardMaterial({
      color: night ? '#0b1428' : '#d6e4f0', emissive: night ? '#16233f' : '#cfe0f2', emissiveIntensity: night ? 0.6 : 1.4, roughness: 0.2,
    }),
    curtain: new THREE.MeshStandardMaterial({ color: '#5b1b1d', roughness: 0.95 }),
    brass: new THREE.MeshStandardMaterial({ color: '#b48a3c', roughness: 0.35, metalness: 0.8 }),
  };
  const parts = { wall: [], wood: [], trim: [], ceiling: [], glass: [], curtain: [], brass: [] };

  for (const wall of Object.keys(WALLS)) {
    const f = wallFrame(wall, [W, H, D]);
    const L = f.length;
    const ops = resolved.room.openings.filter(o => o.wall === wall).sort((a, b) => a.center - b.center);
    // full-height columns between openings, pieces below/above each opening
    let cursor = -L / 2 - T;
    for (const o of ops) {
      const a = o.center - o.width / 2, b = o.center + o.width / 2;
      if (a > cursor) parts.wall.push(wallBox(THREE, f, cursor, a, 0, H, 0, T, look.tile));
      if (o.bottom > 0) parts.wall.push(wallBox(THREE, f, a, b, 0, o.bottom, 0, T, look.tile));
      parts.wall.push(wallBox(THREE, f, a, b, o.bottom + o.height, H, 0, T, look.tile));
      cursor = b;

      const top = o.bottom + o.height;
      if (o.kind === 'window') {
        parts.glass.push(wallBox(THREE, f, a, b, o.bottom, top, T * 0.5, T * 0.5 + 0.01));
        // frame + glazing bars
        parts.trim.push(wallBox(THREE, f, a - 0.06, b + 0.06, top, top + 0.07, -0.025, 0.02));
        parts.trim.push(wallBox(THREE, f, a - 0.06, a, o.bottom, top, -0.025, 0.02));
        parts.trim.push(wallBox(THREE, f, b, b + 0.06, o.bottom, top, -0.025, 0.02));
        parts.trim.push(wallBox(THREE, f, a - 0.08, b + 0.08, o.bottom - 0.05, o.bottom, -0.12, T * 0.5));  // sill
        parts.trim.push(wallBox(THREE, f, o.center - 0.02, o.center + 0.02, o.bottom, top, T * 0.45, T * 0.5));
        parts.trim.push(wallBox(THREE, f, a, b, o.bottom + o.height * 0.55 - 0.02, o.bottom + o.height * 0.55 + 0.02, T * 0.45, T * 0.5));
        // curtains and pelmet
        const ct = Math.min(H - 0.22, top + 0.25);
        parts.curtain.push(wallBox(THREE, f, a - 0.38, a - 0.02, 0.04, ct, -0.12, -0.04));
        parts.curtain.push(wallBox(THREE, f, b + 0.02, b + 0.38, 0.04, ct, -0.12, -0.04));
        parts.wood.push(wallBox(THREE, f, a - 0.45, b + 0.45, ct, ct + 0.12, -0.16, 0));
      } else {
        // door: architrave, recessed panelled door, knob
        parts.trim.push(wallBox(THREE, f, a - 0.09, b + 0.09, top, top + 0.09, -0.025, 0));
        parts.trim.push(wallBox(THREE, f, a - 0.09, a, 0, top, -0.025, 0));
        parts.trim.push(wallBox(THREE, f, b, b + 0.09, 0, top, -0.025, 0));
        parts.wood.push(wallBox(THREE, f, a + 0.01, b - 0.01, 0, top - 0.01, T * 0.55, T * 0.55 + 0.05));
        const pw = (o.width - 0.24) / 2;
        for (const [s, y0, y1] of [[a + 0.08, 0.15, top * 0.45], [a + 0.16 + pw, 0.15, top * 0.45], [a + 0.08, top * 0.52, top - 0.12], [a + 0.16 + pw, top * 0.52, top - 0.12]]) {
          parts.trim.push(wallBox(THREE, f, s, s + pw, y0, y1, T * 0.55 - 0.012, T * 0.55));
        }
        parts.brass.push(wallBox(THREE, f, b - 0.14, b - 0.08, 1.0, 1.06, T * 0.55 - 0.05, T * 0.55));
      }
    }
    if (cursor < L / 2 + T) parts.wall.push(wallBox(THREE, f, cursor, L / 2 + T, 0, H, 0, T, look.tile));

    // skirting (with gaps at doors) and cornice
    let s = -L / 2;
    for (const o of [...ops.filter(o => o.kind === 'door'), { center: L / 2 + 1, width: 0 }]) {
      const a = o.center - o.width / 2 - 0.09;
      if (a > s) parts.wood.push(wallBox(THREE, f, s, Math.min(a, L / 2), 0, 0.18, -0.02, 0));
      s = o.center + o.width / 2 + 0.09;
    }
    parts.trim.push(wallBox(THREE, f, -L / 2, L / 2, H - 0.1, H, -0.07, 0));
  }

  const floorTex = floorTexture(THREE, floorLook);
  floorTex.repeat.set(W / 1.44, D / 1.44);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(W + 0.02, D + 0.02).rotateX(-Math.PI / 2), new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.8 }));
  floor.name = 'floor';
  floor.userData.surface = 'floor';
  scene3.add(floor);

  parts.ceiling.push(new THREE.PlaneGeometry(W + 0.02, D + 0.02).rotateX(Math.PI / 2).translate(0, H, 0));
  // ceiling rose
  parts.trim.push(new THREE.CylinderGeometry(0.28, 0.32, 0.04, 20).translate(0, H - 0.02, 0));

  const meshes = [floor];
  for (const [key, list] of Object.entries(parts)) {
    if (!list.length) continue;
    const geos = list.map(g => (g.index ? g.toNonIndexed() : g));
    for (const g of geos) if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    const merged = mergeGeometries(geos, false);
    const mesh = new THREE.Mesh(merged, mats[key]);
    mesh.name = `room-${key}`;
    mesh.userData.surface = key;
    scene3.add(mesh);
    meshes.push(mesh);
  }
  return { meshes, floor, size: [W, H, D] };
}
