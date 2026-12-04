// 2D occupancy grids over the whole building, one per storey: the visitor walks on room floors and through the
// doorways between rooms, and slides along walls, furniture and animals. One room is a building of one.
// Exteriors (the ground storey): the walkable area (its edge all round: nothing past it is floor), minus a
// building's platform; the platform's deck round the building's walls; the steps up to it; the doorways through
// its walls; its rooms' floors. heightAt() says how high the floor is under a point (the steps rise, the deck and
// hall are raised, stairs climb).
// Storeys: every level has its own grid over the same cells. A stair (resolved.stairs) is floor on both of its
// levels: on the lower one you step onto it at its foot, on the upper one off it at its top; railings and walls
// close its other sides. The visitor is on one level at a time and changes level halfway up the stair. Cell keys
// carry the level (level × cells + cell), so floods run up and down stairs.
// Same rules as the compiler's blockedPath check (packages/compiler/layout.ts occupancy()).
export const PLAYER_RADIUS = 0.25;
export const PATH_CLEARANCE = 0.5;   // the walkable check wants a 1.0 m wide path (same as the compiler)
const CELL = 0.1;
const PARTITION = 0.24;              // two 12 cm walls between neighbouring rooms
const RAIL = 0.06;                   // a stair's railing or side wall, inside its box

const levelOf = r => r.level ?? 0;
const inRect = (x, z, q, m = 0) => Math.abs(x - q.x) <= q.w / 2 - m && Math.abs(z - q.z) <= q.d / 2 - m;
// distance from a point to a rectangle (0 inside)
const toRect = (x, z, q) => Math.hypot(Math.max(0, Math.abs(x - q.x) - q.w / 2), Math.max(0, Math.abs(z - q.z) - q.d / 2));
const UP = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };

// distance from a point to a segment
const toSeg = (x, z, ax, az, bx, bz) => {
  const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
  const t = L2 ? Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / L2)) : 0;
  return Math.hypot(x - (ax + t * dx), z - (az + t * dz));
};
// A stair box's edges as segments, less the open end you step on (lower level) or off (upper level) by.
const edgeCache = new WeakMap();
function closedEdges(st, upper) {
  const key = upper ? 'u' : 'l';
  const c = edgeCache.get(st) ?? {};
  if (c[key]) return c[key];
  const B = st.box, X0 = B.x - B.w / 2, X1 = B.x + B.w / 2, Z0 = B.z - B.d / 2, Z1 = B.z + B.d / 2;
  const o = openSide(st, upper ? st.exit : st.entry, upper);
  const edges = { north: [X0, Z0, X1, Z0], south: [X0, Z1, X1, Z1], west: [X0, Z0, X0, Z1], east: [X1, Z0, X1, Z1] };
  const out = [];
  for (const [side, [ax, az, bx, bz]] of Object.entries(edges)) {
    if (side !== o.side) { out.push([ax, az, bx, bz]); continue; }
    // split round the open stretch
    if (az === bz) { if (o.x0 > ax + 1e-3) out.push([ax, az, o.x0, az]); if (o.x1 < bx - 1e-3) out.push([o.x1, az, bx, az]); }
    else { if (o.z0 > az + 1e-3) out.push([ax, az, ax, o.z0]); if (o.z1 < bz - 1e-3) out.push([ax, o.z1, ax, bz]); }
  }
  c[key] = out; edgeCache.set(st, c);
  return out;
}

// How high a stair is at (x, z), or null off it: up its flights, flat on its landing.
export function stairHeight(st, x, z) {
  if (!inRect(x, z, st.box, -1e-3)) return null;
  let best = null;
  for (const p of st.parts) {
    if (!inRect(x, z, p, -1e-3)) continue;
    if (!p.dir) return p.y0;
    const up = UP[p.dir], len = up[0] ? p.w : p.d;
    const t = Math.min(1, Math.max(0, ((x - p.x) * up[0] + (z - p.z) * up[1]) / len + 0.5));
    best = p.y0 + (p.y1 - p.y0) * t;
  }
  return best ?? st.y0;
}

// The open side of a stair at one of its ends: the strip (a part's side on the box's edge) you step on or off by.
function openSide(st, side, upper) {
  // the foot is the first flight's low end (entry side); the top is the last flight's high end (exit side)
  const p = upper ? st.parts[st.parts.length - 1] : st.parts[0];
  return { side, x0: p.x - p.w / 2, x1: p.x + p.w / 2, z0: p.z - p.d / 2, z1: p.z + p.d / 2 };
}

// Free floor on a stair, for a body of radius r: on one of its parts, kept r off its railings and side walls (the
// box's edges and the gap between two flights), but not off the side where it meets another part or the open end.
function stairFree(st, x, z, r, upper) {
  if (!inRect(x, z, st.box, -1e-3)) return false;
  const B = st.box, bx0 = B.x - B.w / 2, bx1 = B.x + B.w / 2, bz0 = B.z - B.d / 2, bz1 = B.z + B.d / 2;
  const open = openSide(st, upper ? st.exit : st.entry, upper);
  for (const p of st.parts) {
    const px0 = p.x - p.w / 2, px1 = p.x + p.w / 2, pz0 = p.z - p.d / 2, pz1 = p.z + p.d / 2;
    // each side: closed (a railing or wall) unless another part continues past it, or it's the open end
    const closed = side => {
      const onEdge = side === 'west' ? Math.abs(px0 - bx0) < 1e-3 : side === 'east' ? Math.abs(px1 - bx1) < 1e-3 : side === 'north' ? Math.abs(pz0 - bz0) < 1e-3 : Math.abs(pz1 - bz1) < 1e-3;
      if (onEdge) {
        const isOpen = side === open.side && Math.abs(open.x0 - px0) < 1e-3 && Math.abs(open.x1 - px1) < 1e-3 && Math.abs(open.z0 - pz0) < 1e-3 && Math.abs(open.z1 - pz1) < 1e-3;
        return !isOpen;
      }
      // inside the box: open where another part touches this side
      return !st.parts.some(q => q !== p && (
        side === 'west' ? Math.abs(q.x + q.w / 2 - px0) < 1e-3 && q.z - q.d / 2 < pz1 && q.z + q.d / 2 > pz0 :
        side === 'east' ? Math.abs(q.x - q.w / 2 - px1) < 1e-3 && q.z - q.d / 2 < pz1 && q.z + q.d / 2 > pz0 :
        side === 'north' ? Math.abs(q.z + q.d / 2 - pz0) < 1e-3 && q.x - q.w / 2 < px1 && q.x + q.w / 2 > px0 :
        Math.abs(q.z - q.d / 2 - pz1) < 1e-3 && q.x - q.w / 2 < px1 && q.x + q.w / 2 > px0));
    };
    const m = r + RAIL;
    if (x >= px0 + (closed('west') ? m : 0) && x <= px1 - (closed('east') ? m : 0) &&
        z >= pz0 + (closed('north') ? m : 0) && z <= pz1 - (closed('south') ? m : 0)) return true;
  }
  return false;
}

export function createCollision(resolved) {
  const x0 = Math.min(...resolved.rooms.map(r => r.position[0] - r.size[0] / 2)) - 0.5;
  const x1 = Math.max(...resolved.rooms.map(r => r.position[0] + r.size[0] / 2)) + 0.5;
  const z0 = Math.min(...resolved.rooms.map(r => r.position[2] - r.size[2] / 2)) - 0.5;
  const z1 = Math.max(...resolved.rooms.map(r => r.position[2] + r.size[2] / 2)) + 0.5;
  const nx = Math.ceil((x1 - x0) / CELL), nz = Math.ceil((z1 - z0) / CELL);
  const N = nx * nz;
  const levels = [...new Set(resolved.rooms.map(levelOf))].sort((a, b) => a - b);
  const top = Math.max(...levels);
  const roomLevel = new Map(resolved.rooms.map(r => [r.id, levelOf(r)]));
  const stairs = resolved.stairs ?? [];
  const ext = resolved.exterior;
  const WALL = 0.12;

  // the steps, run 0.6 m onto the deck at the top and 0.6 m onto the ground at the foot, so they meet both
  // (the yard's ground stops a body's radius short of the platform)
  const stepZones = (ext?.steps ?? []).map(s => {
    const up = UP[s.dir];
    return { x: s.x, z: s.z, w: s.w + Math.abs(up[0]) * 1.2, d: s.d + Math.abs(up[1]) * 1.2, across: up[0] ? 'z' : 'x' };
  });
  const outdoorFree = (room, x, z, r) => {
    const hx = room.size[0] / 2 - r, hz = room.size[2] / 2 - r, dx = x - room.position[0], dz = z - room.position[2];
    if (Math.abs(dx) > hx || Math.abs(dz) > hz) return false;
    if (room.shape === 'round' && (dx / hx) ** 2 + (dz / hz) ** 2 > 1) return false;
    return (ext?.platforms ?? []).every(p => toRect(x, z, p) > r);
  };

  // Floor you can stand on at level `lv` with a body of radius r: inside a room (shrunk by r), in a doorway's
  // strip, or on a stair; a stair's box is a wall to the floor round it, except at its open end (foot or top).
  const floorFreeAt = lv => {
    const rooms = resolved.rooms.filter(r => levelOf(r) === lv);
    const passages = (resolved.connections ?? []).filter(c => (roomLevel.get(c.from) ?? 0) === lv)
      .map(c => ({ x: c.position[0], z: c.position[2], w: c.width, alongX: c.axis === 'x' }));
    const mine = stairs.flatMap(st => (roomLevel.get(st.lower) === lv ? [{ st, upper: false }] : roomLevel.get(st.upper) === lv ? [{ st, upper: true }] : []));
    return (x, z, r) => {
      for (const { st, upper } of mine) {
        if (inRect(x, z, st.box, -1e-3)) return stairFree(st, x, z, r, upper);
        // the floor round the box keeps a body off its railings and walls (every edge but the open end)
        if (toRect(x, z, st.box) < r + RAIL && closedEdges(st, upper).some(([ax, az, bx, bz]) => toSeg(x, z, ax, az, bx, bz) < r + RAIL)) return false;
      }
      for (const room of rooms) {
        if (room.outdoor) { if (outdoorFree(room, x, z, r)) return true; continue; }
        if (Math.abs(x - room.position[0]) <= room.size[0] / 2 - r && Math.abs(z - room.position[2]) <= room.size[2] / 2 - r) return true;
      }
      if (ext && lv === 0) {
        for (const p of ext.platforms) {
          // the deck: on the platform, clear of the building's solid wall bands (its walls and kit pieces)
          if (inRect(x, z, p, r) && (p.walls ?? []).every(w => toRect(x, z, w) > r)) return true;
        }
        for (const s of stepZones) {
          const along = s.across === 'x' ? Math.abs(x - s.x) <= s.w / 2 - r && Math.abs(z - s.z) <= s.d / 2 : Math.abs(z - s.z) <= s.d / 2 - r && Math.abs(x - s.x) <= s.w / 2;
          if (along) return true;
        }
        for (const q of ext.passages) {
          // across the wall: the strip runs through it; its width is the doorway's (axis: the way that width runs;
          // a thick wall's strip can be deeper than it is wide)
          const wide = q.axis ? q.axis === 'x' : q.w >= q.d, through = Math.max((wide ? q.d : q.w) / 2, WALL / 2 + r + 0.16);
          if (wide ? Math.abs(x - q.x) <= q.w / 2 - r && Math.abs(z - q.z) <= through : Math.abs(z - q.z) <= q.d / 2 - r && Math.abs(x - q.x) <= through) return true;
        }
      }
      for (const p of passages) {
        const along = p.alongX ? x - p.x : z - p.z, across = p.alongX ? z - p.z : x - p.x;
        if (Math.abs(along) <= p.w / 2 - r && Math.abs(across) <= PARTITION / 2 + r + 0.06) return true;
      }
      return false;
    };
  };

  const fill = (target, floorFree, list, inflate) => {
    for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
      const x = x0 + (ix + 0.5) * CELL, z = z0 + (iz + 0.5) * CELL;
      let b = !floorFree(x, z, inflate);
      for (let i = 0; !b && i < list.length; i++) {
        const s = list[i];
        const dx = x - s.x, dz = z - s.z;
        const lx = dx * Math.cos(s.rot) - dz * Math.sin(s.rot);
        const lz = dx * Math.sin(s.rot) + dz * Math.cos(s.rot);
        b = Math.abs(lx) <= s.w / 2 + inflate && Math.abs(lz) <= s.d / 2 + inflate;
      }
      target[iz * nx + ix] = b ? 1 : 0;
    }
  };
  const foot = o => ({ x: o.position[0], z: o.position[2], w: o.footprint?.[0] ?? o.size[0], d: o.footprint?.[1] ?? o.size[2], rot: o.rotationY });
  const L = new Map();                                  // level -> { blocked, base, objectsOnly }
  for (const lv of levels) {
    const ff = floorFreeAt(lv);
    const solids = resolved.objects.filter(o => o.solid && (roomLevel.get(o.room) ?? 0) === lv).map(foot);
    const animals = resolved.animals.filter(c => (roomLevel.get(c.room) ?? 0) === lv).map(c => ({ x: c.position[0], z: c.position[2], w: c.footprint[0], d: c.footprint[1], rot: c.rotationY }));
    const blocked = new Uint8Array(N);
    fill(blocked, ff, [...solids, ...animals], PLAYER_RADIUS);
    const objectsOnly = new Uint8Array(N);              // the 1.0 m path: furniture only (animals are destinations)
    fill(objectsOnly, ff, solids, PATH_CLEARANCE);
    L.set(lv, { blocked, base: blocked.slice(), objectsOnly });
  }
  const moving = new Map();                             // id -> { rect, level }
  let level = 0;                                        // the storey the visitor is on

  const cellOn = (x, z) => {
    const ix = Math.min(nx - 1, Math.max(0, Math.floor((x - x0) / CELL)));
    const iz = Math.min(nz - 1, Math.max(0, Math.floor((z - z0) / CELL)));
    return iz * nx + ix;
  };
  const cell = (x, z, lv = level) => (L.has(lv) ? lv : 0) * N + cellOn(x, z);
  // a cell's centre: [x, z, level]
  const centre = k => { const lv = Math.floor(k / N), c = k - lv * N, ix = c % nx, iz = (c - ix) / nx; return [x0 + (ix + 0.5) * CELL, z0 + (iz + 0.5) * CELL, lv]; };
  const free = (x, z, lv = level) => (L.get(lv) ?? L.get(levels[0])).blocked[cellOn(x, z)] === 0;

  // stairs link a cell on one level to the same cell on the next, where both are free on the stair
  const stairCells = new Map();                         // cell -> [[lowerLevel, upperLevel]]
  for (const st of stairs) {
    const lo = roomLevel.get(st.lower), hi = roomLevel.get(st.upper);
    const B = st.box;
    for (let x = B.x - B.w / 2 + CELL / 2; x < B.x + B.w / 2; x += CELL) for (let z = B.z - B.d / 2 + CELL / 2; z < B.z + B.d / 2; z += CELL) {
      const c = cellOn(x, z);
      if (!stairCells.has(c)) stairCells.set(c, []);
      stairCells.get(c).push([lo, hi]);
    }
  }
  const floodOn = (key, start) => {
    const seen = new Set();
    const grid = lv => L.get(lv)?.[key];
    const lv0 = Math.floor(start / N);
    if (!grid(lv0) || grid(lv0)[start - lv0 * N]) return seen;
    const queue = [start];
    seen.add(start);
    while (queue.length) {
      const k = queue.pop();
      const lv = Math.floor(k / N), c = k - lv * N, ix = c % nx, iz = (c - ix) / nx, g = grid(lv);
      for (const [ax, az] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const jx = ix + ax, jz = iz + az;
        if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) continue;
        const j = jz * nx + jx;
        if (!seen.has(lv * N + j) && !g[j]) { seen.add(lv * N + j); queue.push(lv * N + j); }
      }
      for (const [lo, hi] of stairCells.get(c) ?? []) {
        const other = lv === lo ? hi : lv === hi ? lo : null;
        if (other === null || !grid(other) || grid(other)[c]) continue;
        if (!seen.has(other * N + c)) { seen.add(other * N + c); queue.push(other * N + c); }
      }
    }
    return seen;
  };

  // How high the floor is under (x, z) on level `lv`: up a stair, the steps, the raised deck and hall, a room's
  // floor, else the ground (0).
  const heightAt = (x, z, lv = level) => {
    for (const st of stairs) {
      if (roomLevel.get(st.lower) !== lv && roomLevel.get(st.upper) !== lv) continue;
      const h = stairHeight(st, x, z);
      if (h !== null) return h;
    }
    if (ext && lv === 0) {
      for (const s of ext.steps) {
        if (!inRect(x, z, s)) continue;
        const up = UP[s.dir];
        const len = up[0] ? s.w : s.d;
        const t = ((x - s.x) * up[0] + (z - s.z) * up[1]) / len + 0.5;       // 0 at the foot, 1 at the deck
        return s.y0 + (s.y1 - s.y0) * Math.min(1, Math.max(0, t));
      }
      for (const p of ext.platforms) if (inRect(x, z, p)) return p.y;
    }
    const room = resolved.rooms.find(r => !r.outdoor && levelOf(r) === lv && Math.abs(x - r.position[0]) <= r.size[0] / 2 + 0.2 && Math.abs(z - r.position[2]) <= r.size[2] / 2 + 0.2);
    return room ? room.position[1] : 0;
  };
  // On a stair, the visitor's level follows how high they are: past halfway up, the upper one.
  const settle = (x, z) => {
    for (const st of stairs) {
      const lo = roomLevel.get(st.lower), hi = roomLevel.get(st.upper);
      if (level !== lo && level !== hi) continue;
      const h = stairHeight(st, x, z);
      if (h === null) continue;
      level = h > (st.y0 + st.y1) / 2 ? hi : lo;
      return;
    }
  };

  return {
    levels, top,
    get level() { return level; },
    set level(lv) { level = L.has(lv) ? lv : levels[0]; },
    cells: N,
    cell,
    centre,
    free,
    heightAt,
    stairHeight: (x, z) => { for (const st of stairs) { const h = stairHeight(st, x, z); if (h !== null) return h; } return null; },
    // Moves from (x, z) by (dx, dz) on the visitor's level, sliding along whatever blocks one axis.
    move(x, z, dx, dz) {
      let out;
      if (free(x + dx, z + dz)) out = { x: x + dx, z: z + dz };
      else if (free(x + dx, z)) out = { x: x + dx, z };
      else if (free(x, z + dz)) out = { x, z: z + dz };
      // if we start inside a blocked cell (e.g. a view placed us there), allow moving out
      else if (!free(x, z)) out = { x: x + dx, z: z + dz };
      else out = { x, z };
      settle(out.x, out.z);
      return out;
    },
    // The level a camera height puts the visitor on (a view placed them there): the highest floor at or below it.
    levelFor(x, z, eyeY) {
      let best = levels[0];
      for (const lv of levels) {
        const over = resolved.rooms.some(r => levelOf(r) === lv && (r.outdoor || (Math.abs(x - r.position[0]) <= r.size[0] / 2 + 0.3 && Math.abs(z - r.position[2]) <= r.size[2] / 2 + 0.3)));
        if (over && heightAt(x, z, lv) <= eyeY - 0.5) best = lv;
      }
      return best;
    },
    // Flood fill over a 1.0 m wide path free of furniture, across rooms, doorways and stairs.
    flood(x, z, lv = 0) { return floodOn('objectsOnly', cell(x, z, lv)); },
    // Something that moves (an opening door's leaf): its footprint blocks the visitor while it's there; null clears.
    setMoving(id, rect, lv = 0) {
      if (rect) moving.set(id, { rect, level: lv }); else moving.delete(id);
      for (const [k, g] of L) {
        g.blocked.set(g.base);
        for (const { rect: s, level: ml } of moving.values()) {
          if (ml !== k) continue;
          const reach = Math.hypot(s.w, s.d) / 2 + PLAYER_RADIUS;
          for (let iz = Math.max(0, Math.floor((s.z - reach - z0) / CELL)); iz <= Math.min(nz - 1, Math.ceil((s.z + reach - z0) / CELL)); iz++) {
            for (let ix = Math.max(0, Math.floor((s.x - reach - x0) / CELL)); ix <= Math.min(nx - 1, Math.ceil((s.x + reach - x0) / CELL)); ix++) {
              const dx = x0 + (ix + 0.5) * CELL - s.x, dz = z0 + (iz + 0.5) * CELL - s.z;
              const lx = dx * Math.cos(s.rot) - dz * Math.sin(s.rot), lz = dx * Math.sin(s.rot) + dz * Math.cos(s.rot);
              if (Math.abs(lx) <= s.w / 2 + PLAYER_RADIUS && Math.abs(lz) <= s.d / 2 + PLAYER_RADIUS) g.blocked[iz * nx + ix] = 1;
            }
          }
        }
      }
    },
    // Would a footprint cover the visitor standing at (x, z)? (so a door doesn't swing shut on them)
    covers(rect, x, z) {
      const dx = x - rect.x, dz = z - rect.z;
      const lx = dx * Math.cos(rect.rot) - dz * Math.sin(rect.rot), lz = dx * Math.sin(rect.rot) + dz * Math.cos(rect.rot);
      return Math.abs(lx) <= rect.w / 2 + PLAYER_RADIUS && Math.abs(lz) <= rect.d / 2 + PLAYER_RADIUS;
    },
    // Flood fill for the visitor's own body (radius 0.25 m), furniture and animals blocking. Moving things (door
    // leaves) don't count: a shut door can be opened, and the self-tests check the world as it starts.
    floodBody(x, z, lv = 0) { return floodOn('base', cell(x, z, lv)); },
    ring(x, z, radius, lv = 0) {
      const out = [];
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2;
        out.push(cell(x + Math.sin(a) * radius, z + Math.cos(a) * radius, lv));
      }
      return out;
    },
  };
}
