// 2D occupancy grid from object footprints; the reader slides along walls and furniture.
// Same rules as the compiler's blockedPath check (packages/compiler/layout.ts occupancy()).
export const PLAYER_RADIUS = 0.25;
export const PATH_CLEARANCE = 0.5;   // the walkable check wants a 1.0 m wide path (same as the compiler)
const CELL = 0.1;

export function createCollision(resolved) {
  const [W, , D] = resolved.room.size;
  const nx = Math.ceil(W / CELL), nz = Math.ceil(D / CELL);
  const ox = -W / 2, oz = -D / 2;
  const blocked = new Uint8Array(nx * nz);

  const footprints = [
    ...resolved.objects.filter(o => o.solid).map(o => ({ x: o.position[0], z: o.position[2], w: o.size[0], d: o.size[2], rot: o.rotationY })),
    ...resolved.characters.map(c => ({ x: c.position[0], z: c.position[2], w: c.footprint[0], d: c.footprint[1], rot: c.rotationY })),
  ];
  const objectFootprints = footprints.slice(0, resolved.objects.filter(o => o.solid).length);

  const fill = (target, list, inflate = PLAYER_RADIUS) => {
    for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
      const x = ox + (ix + 0.5) * CELL, z = oz + (iz + 0.5) * CELL;
      let b = x < ox + inflate || x > -ox - inflate || z < oz + inflate || z > -oz - inflate;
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
  fill(blocked, footprints);
  const objectsOnly = new Uint8Array(nx * nz);
  fill(objectsOnly, objectFootprints, PATH_CLEARANCE);

  const cell = (x, z) => {
    const ix = Math.min(nx - 1, Math.max(0, Math.floor((x - ox) / CELL)));
    const iz = Math.min(nz - 1, Math.max(0, Math.floor((z - oz) / CELL)));
    return iz * nx + ix;
  };
  const free = (x, z) => blocked[cell(x, z)] === 0;

  return {
    cell,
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
    // Flood fill over a 1.0 m wide path free of furniture (characters are destinations, not walls, here).
    flood(x, z) {
      const start = cell(x, z);
      const seen = new Set();
      if (objectsOnly[start]) return seen;
      const queue = [start];
      seen.add(start);
      while (queue.length) {
        const k = queue.pop();
        const ix = k % nx, iz = (k - ix) / nx;
        for (const [ax, az] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const jx = ix + ax, jz = iz + az;
          if (jx < 0 || jz < 0 || jx >= nx || jz >= nz) continue;
          const j = jz * nx + jx;
          if (!seen.has(j) && !objectsOnly[j]) { seen.add(j); queue.push(j); }
        }
      }
      return seen;
    },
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
