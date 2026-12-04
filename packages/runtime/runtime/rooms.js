// Procedural walls, floor, ceiling, windows and doors in the theme palette's finishes. Geometry is merged per
// material to keep draw calls low. An exterior's walkable area (an `outdoor` room) has none of these: terrain.js
// draws its ground and edge. A room may stand raised (a temple hall's floor): its position's y.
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

// Faint patterns so floors read at a glance; colours come from the theme palette's finishes.
function floorTexture(THREE, finish, hex) {
  const rand = rng(7);
  return canvasTexture(THREE, 512, (g, s) => {
    g.fillStyle = hex; g.fillRect(0, 0, s, s);
    const line = 'rgba(0,0,0,.07)';
    if (finish === 'wood') {
      const rows = 8; // the texture covers 8 planks across
      for (let r = 0; r < rows; r++) {
        let x = -rand() * s;
        while (x < s) {
          const len = s * (0.45 + rand() * 0.5);
          g.fillStyle = `rgba(${rand() < 0.5 ? '0,0,0' : '255,255,255'},${(rand() * 0.035).toFixed(3)})`;
          g.fillRect(x, (r * s) / rows, len, s / rows);
          g.fillStyle = line; g.fillRect(x, (r * s) / rows, 2, s / rows);
          x += len;
        }
        g.fillStyle = line; g.fillRect(0, (r * s) / rows, s, 2);
      }
    } else if (finish === 'tile' || finish === 'stone') {
      const n = finish === 'tile' ? 8 : 4;
      g.fillStyle = line;
      for (let k = 0; k <= n; k++) { g.fillRect((k * s) / n, 0, 2, s); g.fillRect(0, (k * s) / n, s, 2); }
    } else if (finish === 'tatami') {
      g.fillStyle = 'rgba(0,0,0,.12)';
      for (const [x, y, w, h] of [[0, 0, s / 2, s], [s / 2, 0, s / 2, s / 2], [s / 2, s / 2, s / 2, s / 2]]) { g.fillRect(x, y, w, 4); g.fillRect(x, y, 4, h); }
      g.fillStyle = 'rgba(0,0,0,.025)';
      for (let y = 0; y < s; y += 6) g.fillRect(0, y, s, 2);
    } else if (finish === 'carpet') {
      for (let k = 0; k < 3000; k++) { g.fillStyle = `rgba(0,0,0,${(rand() * 0.06).toFixed(3)})`; g.fillRect(rand() * s, rand() * s, 2, 2); }
    }
  });
}

// Shoji: washi paper in a thin wooden lattice (kumiko), one texture repeat a metre each way.
function shojiTexture(THREE, paper, wood) {
  return canvasTexture(THREE, 256, (g, s) => {
    g.fillStyle = paper; g.fillRect(0, 0, s, s);
    g.fillStyle = 'rgba(0,0,0,.025)';
    for (let y = 0; y < s; y += 4) g.fillRect(0, y, s, 1);
    g.fillStyle = wood;
    for (let k = 0; k < 3; k++) g.fillRect((k * s) / 3, 0, 5, s);          // uprights every 33 cm
    for (let k = 0; k < 4; k++) g.fillRect(0, (k * s) / 4, s, 5);          // rails every 25 cm
    g.fillRect(0, 0, s, 9); g.fillRect(0, 0, 9, s);                          // a heavier frame every metre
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

// ---- building helpers (one room is a building of one) ----
export const roomById = (resolved, id) => resolved.rooms.find(r => r.id === id) ?? resolved.rooms[0];
// The room whose floor contains (x, z), or null (walls, doorways, outside). A room standing in an exterior wins
// over the yard round it.
export function roomAt(resolved, x, z) {
  const inside = r => Math.abs(x - r.position[0]) <= r.size[0] / 2 && Math.abs(z - r.position[2]) <= r.size[2] / 2;
  return resolved.rooms.find(r => !r.outdoor && inside(r)) ?? resolved.rooms.find(r => r.outdoor && inside(r)) ?? null;
}
// Bounding box of every room's floor, walls included.
export function buildingBox(resolved) {
  const x0 = Math.min(...resolved.rooms.map(r => r.position[0] - r.size[0] / 2)) - T, x1 = Math.max(...resolved.rooms.map(r => r.position[0] + r.size[0] / 2)) + T;
  const z0 = Math.min(...resolved.rooms.map(r => r.position[2] - r.size[2] / 2)) - T, z1 = Math.max(...resolved.rooms.map(r => r.position[2] + r.size[2] / 2)) + T;
  const h = Math.max(...resolved.rooms.map(r => r.size[1]));
  return { x0, x1, z0, z1, w: x1 - x0, d: z1 - z0, h, cx: (x0 + x1) / 2, cz: (z0 + z1) / 2 };
}

export function buildRooms(THREE, resolved, scene3, style) {
  const pal = resolved.style.palette;
  const mats = {
    door: style.surface('door', pal.door),
    trim: style.surface('trim', pal.trim),
    frame: style.surface('frame', pal.frame),
    ceiling: style.surface('ceiling', pal.ceiling),
    // clear glass: the sky dome and backdrop show through
    glass: new THREE.MeshStandardMaterial({ color: '#dfeaf0', roughness: 0.4, metalness: 0, transparent: true, opacity: 0.1, depthWrite: false }),
  };
  const parts = { door: [], trim: [], frame: [], ceiling: [], glass: [] };
  const wallParts = new Map();          // one material per wall finish
  const floorParts = new Map();         // one material per floor finish
  const push = (map, key, g) => { if (!map.has(key)) map.set(key, []); map.get(key).push(g); };
  const tile = 1.0;

  for (const room of resolved.rooms) {
    if (room.outdoor) continue;                      // terrain.js draws the ground and the edge
    const [W, H, D] = room.size;
    const [ox, oy, oz] = room.position;
    const at = g => g.translate(ox, oy, oz);         // room frame -> world
    const wallKey = room.walls;
    for (const wall of Object.keys(WALLS)) {
      const f = wallFrame(wall, room.size);
      const L = f.length;
      const ops = room.openings.filter(o => o.wall === wall).sort((a, b) => a.center - b.center);
      // full-height columns between openings, pieces below/above each opening
      let cursor = -L / 2 - T;
      for (const o of ops) {
        const a = o.center - o.width / 2, b = o.center + o.width / 2;
        if (a > cursor) push(wallParts, wallKey, at(wallBox(THREE, f, cursor, a, 0, H, 0, T, tile)));
        if (o.bottom > 0) push(wallParts, wallKey, at(wallBox(THREE, f, a, b, 0, o.bottom, 0, T, tile)));
        push(wallParts, wallKey, at(wallBox(THREE, f, a, b, o.bottom + o.height, H, 0, T, tile)));
        cursor = b;

        const top = o.bottom + o.height;
        if (o.kind === 'window' && o.piece) {
          // a window object (generate.ts `window`) brings its own frame, sill and glass: only the hole is cut
        } else if (o.kind === 'window') {
          parts.glass.push(at(wallBox(THREE, f, a, b, o.bottom, top, T * 0.5, T * 0.5 + 0.01)));
          // slim frame, mullions about every 1.2 m, sill
          parts.frame.push(at(wallBox(THREE, f, a - 0.04, b + 0.04, top, top + 0.04, -0.01, T * 0.55)));
          parts.frame.push(at(wallBox(THREE, f, a - 0.04, a, o.bottom, top, -0.01, T * 0.55)));
          parts.frame.push(at(wallBox(THREE, f, b, b + 0.04, o.bottom, top, -0.01, T * 0.55)));
          const bays = Math.max(2, Math.round(o.width / 1.2));
          for (let k = 1; k < bays; k++) { const m = a + (o.width * k) / bays; parts.frame.push(at(wallBox(THREE, f, m - 0.02, m + 0.02, o.bottom, top, T * 0.45, T * 0.55))); }
          parts.trim.push(at(wallBox(THREE, f, a - 0.05, b + 0.05, o.bottom - 0.03, o.bottom, -0.06, T * 0.5)));
        } else {
          // A doorway into another room: its floor runs through the wall; doors get a frame but no leaf (open),
          // openings stay plain. The outside door is a closed leaf with a handle.
          if (o.to) push(floorParts, room.floor, at(wallBox(THREE, f, a, b, -0.002, 0, 0, T)));
          // a door object (generate.ts `door`) brings its own frame and hinged leaf: only the hole is cut
          if (o.kind === 'door' && !o.piece) {
            parts.trim.push(at(wallBox(THREE, f, a - 0.06, b + 0.06, top, top + 0.06, -0.02, 0)));
            parts.trim.push(at(wallBox(THREE, f, a - 0.06, a, 0, top, -0.02, 0)));
            parts.trim.push(at(wallBox(THREE, f, b, b + 0.06, 0, top, -0.02, 0)));
            if (!o.to) {
              parts.door.push(at(wallBox(THREE, f, a + 0.01, b - 0.01, 0, top - 0.01, T * 0.55, T * 0.55 + 0.04)));
              parts.frame.push(at(wallBox(THREE, f, b - 0.16, b - 0.06, 1.0, 1.03, T * 0.55 - 0.05, T * 0.55)));
            }
          }
        }
      }
      if (cursor < L / 2 + T) push(wallParts, wallKey, at(wallBox(THREE, f, cursor, L / 2 + T, 0, H, 0, T, tile)));

      // slim skirting with gaps at doorways
      let s = -L / 2;
      for (const o of [...ops.filter(o => o.kind !== 'window'), { center: L / 2 + 1, width: 0 }]) {
        const a = o.center - o.width / 2 - 0.06;
        if (a > s) parts.trim.push(at(wallBox(THREE, f, s, Math.min(a, L / 2), 0, 0.08, -0.012, 0)));
        s = o.center + o.width / 2 + 0.06;
      }
    }
    push(floorParts, room.floor, new THREE.PlaneGeometry(W + 0.02, D + 0.02).rotateX(-Math.PI / 2).translate(ox, oy, oz));
    // the ceiling is a closed slab (its underside is the ceiling), so sunlight only comes in through windows
    parts.ceiling.push(new THREE.BoxGeometry(W + 2 * T, 0.1, D + 2 * T).translate(ox, oy + H + 0.05, oz));
  }

  const meshes = [];
  const toMesh = (list, material, name, surface) => {
    const geos = list.map(g => (g.index ? g.toNonIndexed() : g));
    for (const g of geos) if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2));
    const mesh = new THREE.Mesh(mergeGeometries(geos, false), material);
    mesh.name = name;
    mesh.userData.surface = surface;
    scene3.add(mesh);
    meshes.push(mesh);
    return mesh;
  };
  // floors: world-planar UVs so planks and tiles run on across rooms and through doorways
  const floors = [];
  for (const [finish, list] of floorParts) {
    const tex = floorTexture(THREE, finish, '#ffffff');
    const mat = new THREE.MeshStandardMaterial({ map: tex, color: new THREE.Color(pal.floor[finish] ?? pal.floor.wood), roughness: pal.roughness ?? 0.8 });
    const mesh = toMesh(list, mat, 'floor', 'floor');
    const pos = mesh.geometry.attributes.position, uv = mesh.geometry.attributes.uv;
    for (let k = 0; k < pos.count; k++) uv.setXY(k, pos.getX(k) / 1.44, -pos.getZ(k) / 1.44);
    mesh.receiveShadow = true;
    floors.push(mesh);
  }
  for (const [finish, list] of wallParts) {
    const material = finish === 'shoji'
      ? style.surface('wall-shoji', '#ffffff', { roughness: 0.92, map: shojiTexture(THREE, pal.walls.shoji ?? '#f1ebdc', pal.trim ?? '#6e4b33') })
      : style.surface(`wall-${finish}`, pal.walls[finish] ?? pal.walls.plain, { roughness: 0.96 });   // matte
    const mesh = toMesh(list, material, 'room-wall', 'wall');
    mesh.castShadow = mesh.receiveShadow = true;
  }
  for (const [key, list] of Object.entries(parts)) {
    if (!list.length) continue;
    const mesh = toMesh(list, mats[key], `room-${key}`, key);
    if (key === 'glass') mesh.userData.seeThrough = true;     // views and visibility checks look through it
    if (key === 'ceiling') mesh.userData.ceiling = true;      // hidden in the cutaway overview
    mesh.castShadow = key !== 'glass';
    mesh.receiveShadow = key !== 'glass';
  }
  return { meshes, floors };
}
