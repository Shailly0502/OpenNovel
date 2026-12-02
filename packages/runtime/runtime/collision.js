// 2D occupancy grid over the whole building: the visitor walks on room floors and through the doorways between
// rooms, and slides along walls, furniture and animals. One room is a building of one.
// Same rules as the compiler's blockedPath check (packages/compiler/layout.ts occupancy()).
export const PLAYER_RADIUS = 0.25;
export const PATH_CLEARANCE = 0.5;   // the walkable check wants a 1.0 m wide path (same as the compiler)
const CELL = 0.1;
const PARTITION = 0.24;              // two 12 cm walls between neighbouring rooms

export function createCollision(resolved) {
  const x0 = Math.min(...resolved.rooms.map(r => r.position[0] - r.size[0] / 2)) - 0.5;
  const x1 = Math.max(...resolved.rooms.map(r => r.position[0] + r.size[0] / 2)) + 0.5;
  const z0 = Math.min(...resolved.rooms.map(r => r.position[2] - r.size[2] / 2)) - 0.5;
  const z1 = Math.max(...resolved.rooms.map(r => r.position[2] + r.size[2] / 2)) + 0.5;
  const nx = Math.ceil((x1 - x0) / CELL), nz = Math.ceil((z1 - z0) / CELL);

  // doorways between rooms: a strip across the partition, as wide as the doorway
  const passages = (resolved.connections ?? []).map(c => ({ x: c.position[0], z: c.position[2], w: c.width, alongX: c.axis === 'x' }));

  // Floor you can stand on with a body of radius r: inside a room (shrunk by r), or in a doorway's strip.
  const floorFree = (x, z, r) => {
    for (const room of resolved.rooms) {
      if (Math.abs(x - room.position[0]) <= room.size[0] / 2 - r && Math.abs(z - room.position[2]) <= room.size[2] / 2 - r) return true;
    }
    for (const p of passages) {
      const along = p.alongX ? x - p.x : z - p.z, across = p.alongX ? z - p.z : x - p.x;
      if (Math.abs(along) <= p.w / 2 - r && Math.abs(across) <= PARTITION / 2 + r + 0.06) return true;
    }
    return false;
  };

  const solids = resolved.objects.filter(o => o.solid).map(o => ({ x: o.position[0], z: o.position[2], w: o.size[0], d: o.size[2], rot: o.rotationY }));
  const animals = resolved.animals.map(c => ({ x: c.position[0], z: c.position[2], w: c.footprint[0], d: c.footprint[1], rot: c.rotationY }));
  const fill = (target, list, inflate) => {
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
  const blocked = new Uint8Array(nx * nz);
  fill(blocked, [...solids, ...animals], PLAYER_RADIUS);
  const base = blocked.slice();                         // without moving things (door leaves)
  const moving = new Map();                             // id -> footprint { x, z, w, d, rot }
  const objectsOnly = new Uint8Array(nx * nz);          // the 1.0 m path: furniture only (animals are destinations)
  fill(objectsOnly, solids, PATH_CLEARANCE);

  const cell = (x, z) => {
    const ix = Math.min(nx - 1, Math.max(0, Math.floor((x - x0) / CELL)));
    const iz = Math.min(nz - 1, Math.max(0, Math.floor((z - z0) / CELL)));
    return iz * nx + ix;
  };
  const centre = k => { const ix = k % nx, iz = (k - ix) / nx; return [x0 + (ix + 0.5) * CELL, z0 + (iz + 0.5) * CELL]; };
  const free = (x, z) => blocked[cell(x, z)] === 0;

  const floodOn = (grid, start) => {
    const seen = new Set();
    if (grid[start]) return seen;
    const queue = [start];
    seen.add(start);
    while (queue.length) {
      const k = queue.pop();
      const ix = k % nx, iz = (k - ix) / nx;
      for (const [ax, az] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const jx = ix + ax, jz = iz + az;
        if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) continue;
        const j = jz * nx + jx;
        if (!seen.has(j) && !grid[j]) { seen.add(j); queue.push(j); }
      }
    }
    return seen;
  };

  return {
    cell,
    centre,
    free,
    // Moves from (x, z) by (dx, dz), sliding along whatever blocks one axis.
    move(x, z, dx, dz) {
      if (free(x + dx, z + dz)) return { x: x + dx, z: z + dz };
      if (free(x + dx, z)) return { x: x + dx, z };
      if (free(x, z + dz)) return { x, z: z + dz };
      // if we start inside a blocked cell (e.g. a view placed us there), allow moving out
      if (!free(x, z)) return { x: x + dx, z: z + dz };
      return { x, z };
    },
    // Flood fill over a 1.0 m wide path free of furniture, across rooms and doorways.
    flood(x, z) { return floodOn(objectsOnly, cell(x, z)); },
    // Something that moves (an opening door's leaf): its footprint blocks the visitor while it's there; null clears.
    setMoving(id, rect) {
      if (rect) moving.set(id, rect); else moving.delete(id);
      blocked.set(base);
      for (const s of moving.values()) {
        const reach = Math.hypot(s.w, s.d) / 2 + PLAYER_RADIUS;
        for (let iz = Math.max(0, Math.floor((s.z - reach - z0) / CELL)); iz <= Math.min(nz - 1, Math.ceil((s.z + reach - z0) / CELL)); iz++) {
          for (let ix = Math.max(0, Math.floor((s.x - reach - x0) / CELL)); ix <= Math.min(nx - 1, Math.ceil((s.x + reach - x0) / CELL)); ix++) {
            const dx = x0 + (ix + 0.5) * CELL - s.x, dz = z0 + (iz + 0.5) * CELL - s.z;
            const lx = dx * Math.cos(s.rot) - dz * Math.sin(s.rot), lz = dx * Math.sin(s.rot) + dz * Math.cos(s.rot);
            if (Math.abs(lx) <= s.w / 2 + PLAYER_RADIUS && Math.abs(lz) <= s.d / 2 + PLAYER_RADIUS) blocked[iz * nx + ix] = 1;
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
    // Flood fill for the visitor's own body (radius 0.25 m), furniture and animals blocking.
    floodBody(x, z) { return floodOn(blocked, cell(x, z)); },
    ring(x, z, radius) {
      const out = [];
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2;
        out.push(cell(x + Math.sin(a) * radius, z + Math.cos(a) * radius));
      }
      return out;
    },
  };
}
