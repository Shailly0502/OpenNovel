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

// A rectangle (x0..x1, z0..z1) less some holes (centre-size rects), as rectangles.
function subtractRects(a, holes) {
  let out = [a];
  for (const h of holes) {
    const hx0 = h.x - h.w / 2, hx1 = h.x + h.w / 2, hz0 = h.z - h.d / 2, hz1 = h.z + h.d / 2;
    const next = [];
    for (const r of out) {
      if (hx1 <= r.x0 || hx0 >= r.x1 || hz1 <= r.z0 || hz0 >= r.z1) { next.push(r); continue; }
      if (hz0 > r.z0) next.push({ x0: r.x0, x1: r.x1, z0: r.z0, z1: hz0 });
      if (hz1 < r.z1) next.push({ x0: r.x0, x1: r.x1, z0: hz1, z1: r.z1 });
      const z0 = Math.max(r.z0, hz0), z1 = Math.min(r.z1, hz1);
      if (hx0 > r.x0) next.push({ x0: r.x0, x1: hx0, z0, z1 });
      if (hx1 < r.x1) next.push({ x0: hx1, x1: r.x1, z0, z1 });
    }
    out = next;
  }
  return out;
}

export function buildRooms(THREE, resolved, scene3, style) {
  const pal = resolved.style.palette;
  const stairs = resolved.stairs ?? [];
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
  const ceilingParts = new Map();       // one mesh per storey (the cutaway of an upper storey keeps the ones below)
  const push = (map, key, g) => { if (!map.has(key)) map.set(key, []); map.get(key).push(g); };
  const tile = 1.0;

  for (const room of resolved.rooms) {
    if (room.outdoor) continue;                      // terrain.js draws the ground and the edge
    const [W, H, D] = room.size;
    const [ox, oy, oz] = room.position;
    const at = g => g.translate(ox, oy, oz);         // room frame -> world
    const wallKey = room.walls;
    const below = resolved.rooms.filter(r => !r.outdoor && (r.level ?? 0) === (room.level ?? 0) - 1);
    const drop = below.length ? Math.max(0, oy - Math.max(...below.map(r => r.position[1] + r.size[1]))) : 0;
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
      // an upper storey's walls reach down to the top of the walls below (through the floor between them)
      if (drop > 0) push(wallParts, wallKey, at(wallBox(THREE, f, -L / 2 - T, L / 2 + T, -drop, 0, 0, T, tile)));

      // slim skirting with gaps at doorways
      let s = -L / 2;
      for (const o of [...ops.filter(o => o.kind !== 'window'), { center: L / 2 + 1, width: 0 }]) {
        const a = o.center - o.width / 2 - 0.06;
        if (a > s) parts.trim.push(at(wallBox(THREE, f, s, Math.min(a, L / 2), 0, 0.08, -0.012, 0)));
        s = o.center + o.width / 2 + 0.06;
      }
    }
    // the floor and the ceiling slab, less the stairwells through them (a stair's hole in the room above's floor)
    const holesUp = stairs.filter(st => st.upper === room.id).map(st => st.box);
    const holesDown = stairs.filter(st => st.lower === room.id).map(st => st.box);
    for (const c of subtractRects({ x0: ox - W / 2 - 0.01, x1: ox + W / 2 + 0.01, z0: oz - D / 2 - 0.01, z1: oz + D / 2 + 0.01 }, holesUp)) {
      push(floorParts, room.floor, new THREE.PlaneGeometry(c.x1 - c.x0, c.z1 - c.z0).rotateX(-Math.PI / 2).translate((c.x0 + c.x1) / 2, oy, (c.z0 + c.z1) / 2));
    }
    // the ceiling is a closed slab (its underside is the ceiling), so sunlight only comes in through windows
    for (const c of subtractRects({ x0: ox - W / 2 - T, x1: ox + W / 2 + T, z0: oz - D / 2 - T, z1: oz + D / 2 + T }, holesDown)) {
      push(ceilingParts, room.level ?? 0, new THREE.BoxGeometry(c.x1 - c.x0, 0.1, c.z1 - c.z0).translate((c.x0 + c.x1) / 2, oy + H + 0.05, (c.z0 + c.z1) / 2));
    }
  }

  // stairs: solid blocks for the steps and the landing (the lower room's wall finish, treads in its floor finish), a
  // solid balustrade between the two flights of a dog-leg, the stairwell's lining through the floor, railings on
  // every open side
  for (const st of stairs) {
    const lower = resolved.rooms.find(r => r.id === st.lower), upper = resolved.rooms.find(r => r.id === st.upper);
    const finish = lower.floor, yUp = upper.position[1], yCeil = lower.position[1] + lower.size[1];
    const B = st.box, bx0 = B.x - B.w / 2, bx1 = B.x + B.w / 2, bz0 = B.z - B.d / 2, bz1 = B.z + B.d / 2;
    const box = (x0, y0, z0, x1, y1, z1) => new THREE.BoxGeometry(Math.max(0.005, x1 - x0), Math.max(0.005, y1 - y0), Math.max(0.005, z1 - z0)).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    const UPV = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };
    // a railing from (ax, ya, az) to (bx, yb, bz): a rail 0.95 m above the walking line, posts about every 0.9 m
    const rail = (ax, az, bx, bz, ya, yb = ya) => {
      const len = Math.hypot(bx - ax, bz - az);
      if (len < 0.05) return;
      const pitch = Math.atan2(yb - ya, len), along = Math.hypot(len, yb - ya);
      parts.frame.push(new THREE.BoxGeometry(along + 0.05, 0.05, 0.05).rotateZ(pitch).rotateY(-Math.atan2(bz - az, bx - ax)).translate((ax + bx) / 2, (ya + yb) / 2 + 0.95, (az + bz) / 2));
      const posts = Math.max(1, Math.round(len / 0.9));
      for (let k = 0; k <= posts; k++) { const t = k / posts, x = ax + (bx - ax) * t, z = az + (bz - az) * t, y = ya + (yb - ya) * t; parts.frame.push(box(x - 0.02, y, z - 0.02, x + 0.02, y + 0.95, z + 0.02)); }
    };
    // solid steps and landing in the lower room's wall finish (plastered), each topped by a tread in its floor finish
    for (const p of st.parts) {
      const px0 = p.x - p.w / 2, px1 = p.x + p.w / 2, pz0 = p.z - p.d / 2, pz1 = p.z + p.d / 2;
      if (!p.dir) {
        push(wallParts, lower.walls, box(px0, st.y0, pz0, px1, p.y0 - 0.02, pz1));
        push(floorParts, finish, box(px0, p.y0 - 0.02, pz0, px1, p.y0, pz1));
        continue;
      }
      const up = UPV[p.dir];
      const len = up[0] ? p.w : p.d, n = Math.max(1, Math.round(len / st.going)), g = len / n, rise = (p.y1 - p.y0) / n;
      for (let i = 0; i < n; i++) {
        // step i: from the flight's low end, i treads along; its top i + 1 risers up
        const a = -len / 2 + i * g, b = a + g, top = p.y0 + (i + 1) * rise;
        const [x0, x1, z0, z1] = up[0] ? (up[0] > 0 ? [p.x + a, p.x + b, pz0, pz1] : [p.x - b, p.x - a, pz0, pz1])
          : (up[1] > 0 ? [px0, px1, p.z + a, p.z + b] : [px0, px1, p.z - b, p.z - a]);
        push(wallParts, lower.walls, box(x0, st.y0, z0, x1, top - 0.02, z1));
        push(floorParts, finish, box(x0, top - 0.02, z0, x1, top, z1));
        parts.trim.push(up[0] ? box(up[0] > 0 ? p.x + a : p.x - a - 0.02, top - 0.03, pz0, up[0] > 0 ? p.x + a + 0.02 : p.x - a, top + 0.002, pz1)
          : box(px0, top - 0.03, up[1] > 0 ? p.z + a : p.z - a - 0.02, px1, top + 0.002, up[1] > 0 ? p.z + a + 0.02 : p.z - a));   // a nosing
      }
    }
    // a dog-leg's two flights have a solid balustrade between them, 0.9 m above the higher flight (stepped with it):
    // it also guards the drop beside the top of the second flight
    if (st.kind === 'dog-leg') {
      const [f1, , f2] = st.parts;
      const runsZ = f1.dir === 'north' || f1.dir === 'south';
      const [l, r] = runsZ ? (f1.x < f2.x ? [f1, f2] : [f2, f1]) : (f1.z < f2.z ? [f1, f2] : [f2, f1]);
      const up2 = UPV[f2.dir], len = runsZ ? f2.d : f2.w, n = Math.max(1, Math.round(len / st.going)), g = len / n, rise = (f2.y1 - f2.y0) / n;
      for (let i = 0; i < n; i++) {
        const a = -len / 2 + i * g, b = a + g, top = f2.y0 + (i + 1) * rise + 0.9;
        if (runsZ) { const [z0, z1] = up2[1] > 0 ? [f2.z + a, f2.z + b] : [f2.z - b, f2.z - a]; push(wallParts, lower.walls, box(l.x + l.w / 2, st.y0, z0, r.x - r.w / 2, top, z1)); }
        else { const [x0, x1] = up2[0] > 0 ? [f2.x + a, f2.x + b] : [f2.x - b, f2.x - a]; push(wallParts, lower.walls, box(x0, st.y0, l.z + l.d / 2, x1, top, r.z - r.d / 2)); }
      }
    }
    // railings on the stair's open sides: the sides on the edge of the stair that don't stand against a wall of the
    // lower room (a flight's long sides, sloping with it; any side of the landing)
    const L0x = lower.position[0] - lower.size[0] / 2, L1x = lower.position[0] + lower.size[0] / 2;
    const L0z = lower.position[2] - lower.size[2] / 2, L1z = lower.position[2] + lower.size[2] / 2;
    const near = (a, b) => Math.abs(a - b) < 0.02;
    for (const p of st.parts) {
      const px0 = p.x - p.w / 2, px1 = p.x + p.w / 2, pz0 = p.z - p.d / 2, pz1 = p.z + p.d / 2;
      const up = p.dir ? UPV[p.dir] : null;
      const sides = [
        { onEdge: near(pz0, bz0), wall: near(pz0, L0z), alongX: true, c: pz0 },
        { onEdge: near(pz1, bz1), wall: near(pz1, L1z), alongX: true, c: pz1 },
        { onEdge: near(px0, bx0), wall: near(px0, L0x), alongX: false, c: px0 },
        { onEdge: near(px1, bx1), wall: near(px1, L1x), alongX: false, c: px1 },
      ];
      for (const sd of sides) {
        if (!sd.onEdge || sd.wall) continue;
        if (up && (up[0] !== 0) !== sd.alongX) continue;         // a flight's ends: where you step on and off
        if (!up) { sd.alongX ? rail(px0, sd.c, px1, sd.c, p.y0) : rail(sd.c, pz0, sd.c, pz1, p.y0); continue; }
        // sloping: low end to high end
        if (sd.alongX) { const [xa, xb] = up[0] > 0 ? [px0, px1] : [px1, px0]; rail(xa, sd.c, xb, sd.c, p.y0, p.y1); }
        else { const [za, zb] = up[1] > 0 ? [pz0, pz1] : [pz1, pz0]; rail(sd.c, za, sd.c, zb, p.y0, p.y1); }
      }
    }
    // the stairwell's lining between the lower ceiling and the upper floor
    for (const [x0, z0, x1, z1] of [[bx0, bz0, bx1, bz0 + 0.02], [bx0, bz1 - 0.02, bx1, bz1], [bx0, bz0, bx0 + 0.02, bz1], [bx1 - 0.02, bz0, bx1, bz1]]) {
      push(wallParts, upper.walls, box(x0, yCeil, z0, x1, yUp, z1));
    }
    // railings: round the hole upstairs (all but where you step off), and the stair's open sides below
    const exitP = st.parts[st.parts.length - 1];
    const side = { north: [bx0, bz0, bx1, bz0], south: [bx0, bz1, bx1, bz1], west: [bx0, bz0, bx0, bz1], east: [bx1, bz0, bx1, bz1] };
    for (const [name, [ax, az, bx, bz]] of Object.entries(side)) {
      if (name !== st.exit) { rail(ax, az, bx, bz, yUp); continue; }
      // the exit side: railing only beside the strip you step off by
      if (az === bz) { if (exitP.x - exitP.w / 2 > ax + 0.05) rail(ax, az, exitP.x - exitP.w / 2, az, yUp); if (exitP.x + exitP.w / 2 < bx - 0.05) rail(exitP.x + exitP.w / 2, az, bx, az, yUp); }
      else { if (exitP.z - exitP.d / 2 > az + 0.05) rail(ax, az, ax, exitP.z - exitP.d / 2, yUp); if (exitP.z + exitP.d / 2 < bz - 0.05) rail(ax, exitP.z + exitP.d / 2, ax, bz, yUp); }
    }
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
  for (const [lv, list] of ceilingParts) {
    const mesh = toMesh(list, mats.ceiling, 'room-ceiling', 'ceiling');
    mesh.geometry.computeBoundingBox();
    // hidden in the cutaway overview; a storey's cutaway keeps the ceilings below it (the lower rooms' tops)
    Object.assign(mesh.userData, { ceiling: true, ceilingTop: mesh.geometry.boundingBox.max.y, level: lv });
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
