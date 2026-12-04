// Named cameras: spawn, hero, two orbit views and one walk view.
import type { Scene, ResolvedObject, ResolvedAnimal, ResolvedOpening, ResolvedCamera, Vec3, Wall } from '../schema/scene.ts';
import { wallFrame, EYE_HEIGHT, occupancy, PLAYER_RADIUS } from './layout.ts';

const r4 = (n: number) => Math.round(n * 1e4) / 1e4;

interface Input {
  scene: Scene;
  size: Vec3;
  objects: ResolvedObject[];
  animals: ResolvedAnimal[];
  openings: ResolvedOpening[];
  door: { position: Vec3; wall: Wall };
  keyIds?: string[];          // objects and animals that show the brief's mustShow items
  blocks?: { id: string; x: number; z: number; w: number; d: number; h: number }[];   // outdoors: fixed solids (a hall's platform and the hall on it)
  round?: boolean;            // outdoors: the walkable area is the ellipse inside size
}

export function computeCameras({ scene, size, objects, animals, openings, door, keyIds = [], blocks = [], round = false }: Input): { cameras: Record<'spawn' | 'hero' | 'orbit-1' | 'orbit-2' | 'walk', ResolvedCamera>; warnings: string[] } {
  const warnings: string[] = [];
  const hx = size[0] / 2, hz = size[2] / 2, H = size[1];
  const fov = scene.hero.fov;
  const objById = new Map(objects.map(o => [o.id, o]));
  const animalById = new Map(animals.map(c => [c.id, c]));
  const df = wallFrame(door.wall, size);
  const clampIn = (x: number, z: number, m = 0.3): [number, number] => [Math.min(Math.max(x, -hx + m), hx - m), Math.min(Math.max(z, -hz + m), hz - m)];

  // Where to look for a landmark / object / animal, at a sensible height.
  const focus = (id: string): Vec3 => {
    if (id === 'center') return [0, 1.0, 0];
    if (id === 'door') return [door.position[0], 1.2, door.position[2]];
    if (id === 'window') {
      const w = openings.find(o => o.kind === 'window');
      if (!w) return [0, 1.2, 0];
      const f = wallFrame(w.wall, size);
      return [f.centre.x + f.t.x * w.center, w.bottom + w.height / 2, f.centre.z + f.t.z * w.center];
    }
    const c = animalById.get(id);
    if (c) return [c.position[0], c.height * 0.6, c.position[2]];
    const o = objById.get(id);
    if (o?.structure) return [o.position[0], Math.min(o.size[1] * 0.4, 3.2), o.position[2]];   // a hall: its doorway and posts, not its roof
    if (o) return [o.position[0], o.position[1] + o.size[1] * 0.6, o.position[2]];
    return [0, 1.0, 0];
  };

  // spawn: just inside the door, facing the room, moved aside if an animal lies there
  // same blocking as runtime/collision.js: furniture and animals, grown by the visitor's radius
  const grid = occupancy(size, [
    ...objects.filter(o => o.solid).map(o => ({ x: o.position[0], z: o.position[2], w: o.footprint?.[0] ?? o.size[0], d: o.footprint?.[1] ?? o.size[2], rot: o.rotationY })),
    ...animals.map(c => ({ x: c.position[0], z: c.position[2], w: c.footprint[0], d: c.footprint[1], rot: c.rotationY })),
    ...blocks.map(b => ({ x: b.x, z: b.z, w: b.w, d: b.d, rot: 0 })),
  ], 0.1, PLAYER_RADIUS, round);
  // nearest free spot to "0.8 m inside the door": a small grid of depths × offsets along the wall
  const options: [number, number, number][] = [];
  for (const d of [0.8, 0.5, 1.1, 1.4, 1.8]) for (const s of [0, 0.3, -0.3, 0.6, -0.6, 0.9, -0.9, 1.2, -1.2, 1.6, -1.6]) {
    options.push([door.position[0] + df.n.x * d + df.t.x * s, door.position[2] + df.n.z * d + df.t.z * s, Math.hypot(d - 0.8, s)]);
  }
  options.sort((a, b) => a[2] - b[2]);
  const found = options.find(([x, z]) => Math.abs(x) < hx - PLAYER_RADIUS && Math.abs(z) < hz - PLAYER_RADIUS && grid.free(grid.cell(x, z)));
  let spawn: [number, number] = [door.position[0] + df.n.x * 0.8, door.position[2] + df.n.z * 0.8];
  if (found) spawn = [found[0], found[1]];
  else warnings.push('No clear spot inside the door for the visitor to start; move furniture or animals away from the door.');
  // look along the longest open line into the room (so walking forward works), leaning towards the centre
  let best = { score: -Infinity, dx: -spawn[0], dz: -spawn[1] };
  for (let k = 0; k < 32; k++) {
    const a = (k / 32) * Math.PI * 2, dx = Math.sin(a), dz = Math.cos(a);
    let run = 0;
    while (run < 4 && grid.free(grid.cell(spawn[0] + dx * (run + 0.1), spawn[1] + dz * (run + 0.1)))) run += 0.1;
    const toCentre = Math.hypot(spawn[0], spawn[1]) > 0.1 ? (-spawn[0] * dx - spawn[1] * dz) / Math.hypot(spawn[0], spawn[1]) : 0;
    const score = Math.min(run, 2.5) + toCentre * 0.8;
    if (score > best.score) best = { score, dx, dz };
  }
  const spawnCam: ResolvedCamera = { position: [r4(spawn[0]), EYE_HEIGHT, r4(spawn[1])], target: [r4(spawn[0] + best.dx * 2), 1.4, r4(spawn[1] + best.dz * 2)], fov: 65 };

  // hero: behind an object (looking past it) or from a landmark/id
  const target = focus(scene.hero.lookAt);
  // Hero: searched over the floor at eye height. Hard rules: at least HERO_MIN_CLEAR from furniture and animals,
  // nothing in the near third of the way to the target covering more than NEAR_FILL of the frame, and no animal
  // in that near third.
  // Among the spots that pass, prefer the one that matches the plan: `behind` an object (the object sits in the
  // foreground, a little off-centre) or `from` a landmark (as close to it as the rules allow), with the brief's
  // mustShow items inside the frame.
  const hfov = 2 * Math.atan(Math.tan((fov * Math.PI) / 360) * (16 / 9));
  const footprints = [
    ...objects.filter(o => o.solid).map(o => ({ id: o.id, x: o.position[0], z: o.position[2], w: o.footprint?.[0] ?? o.size[0], d: o.footprint?.[1] ?? o.size[2], rot: o.rotationY })),
    ...animals.map(c => ({ id: c.id, x: c.position[0], z: c.position[2], w: c.footprint[0], d: c.footprint[1], rot: c.rotationY })),
    ...blocks.map(b => ({ id: b.id, x: b.x, z: b.z, w: b.w, d: b.d, rot: 0 })),
  ];
  const clearance = (x: number, z: number) => Math.min(Infinity, ...footprints.map(f => distToFootprint(x, z, f)));
  // heroClearance (docs: "something large fills the near third of the hero shot"): estimate the share of the frame
  // each solid thing in the near third covers (its width × height over distance², against the frame's size)
  const heights = new Map([...objects.map(o => [o.id, o.size[1]] as const), ...animals.map(a => [a.id, a.height] as const), ...blocks.map(b => [b.id, b.h] as const)]);
  // how wide each thing looks (a tree by its crown, not the trunk it collides with)
  const wide = new Map(objects.map(o => [o.id, Math.max(o.size[0], o.size[2], o.footprint?.[0] ?? 0, o.footprint?.[1] ?? 0)] as const));
  const vfov = (fov * Math.PI) / 180, frame = 2 * Math.tan(hfov / 2) * 2 * Math.tan(vfov / 2);
  const nearFill = (x: number, z: number) => {
    const toTarget = Math.hypot(target[0] - x, target[2] - z);
    const look = Math.atan2(target[0] - x, target[2] - z);
    let worst = 0;
    for (const f of footprints) {
      const d = Math.max(0.3, distToFootprint(x, z, f));
      if (d > toTarget / 3) continue;
      const a = Math.atan2(f.x - x, f.z - z);
      if (Math.abs(Math.atan2(Math.sin(a - look), Math.cos(a - look))) > hfov / 2 + 0.3) continue;   // behind or beside
      worst = Math.max(worst, ((wide.get(f.id) ?? Math.max(f.w, f.d)) * (heights.get(f.id) ?? 1)) / (d * d) / frame);
    }
    return worst;
  };
  const heroOk = (x: number, z: number, clear = clearance(x, z)) => clear >= HERO_MIN_CLEAR && nearFill(x, z) <= NEAR_FILL;
  const nearThird = (x: number, z: number) => {
    const toTarget = Math.hypot(target[0] - x, target[2] - z);
    const look = Math.atan2(target[0] - x, target[2] - z);
    return animals.some(c => {
      const d = Math.hypot(c.position[0] - x, c.position[2] - z);
      const a = Math.atan2(c.position[0] - x, c.position[2] - z);
      const off = Math.abs(Math.atan2(Math.sin(a - look), Math.cos(a - look)));
      return off < hfov / 2 && d < toTarget / 3;
    });
  };
  const fromPoint = scene.hero.from ? (scene.hero.from === 'door' ? [spawnCam.position[0], spawnCam.position[2]] : [focus(scene.hero.from)[0], focus(scene.hero.from)[2]]) : null;
  const behind = scene.hero.behind ? objById.get(scene.hero.behind)! : null;
  const preference = (x: number, z: number) => {
    if (behind) {
      const dObj = Math.hypot(behind.position[0] - x, behind.position[2] - z);
      const look = Math.atan2(target[0] - x, target[2] - z);
      const toObj = Math.atan2(behind.position[0] - x, behind.position[2] - z);
      const off = Math.abs(Math.atan2(Math.sin(toObj - look), Math.cos(toObj - look)));
      if (off > hfov / 2 * 0.85) return Infinity;                         // the object must be in the shot
      return Math.abs(off - 0.35) * 2 + Math.abs(dObj - 2.0) * 0.6;       // ~20° off-centre, ~2 m away
    }
    return fromPoint ? Math.hypot(fromPoint[0] - x, fromPoint[1] - z) : 0;
  };
  // Score the spots that pass the hard rules (lower is better): the plan (`behind` / `from`) plus every mustShow
  // item that falls outside the frame.
  const inFrame = (x: number, z: number, px: number, pz: number) => {
    const look = Math.atan2(target[0] - x, target[2] - z), to = Math.atan2(px - x, pz - z);
    return Math.abs(Math.atan2(Math.sin(to - look), Math.cos(to - look))) < hfov / 2 * 0.92;
  };
  const keyPoints = keyIds.map(id => objById.get(id)?.position ?? animalById.get(id)?.position).filter((p): p is Vec3 => !!p);
  // and up and down: the top of each mustShow item standing up high (a spire on a tower) inside the frame, looking at
  // the target (things on the ground show well enough by their foot: a tree's crown may leave the frame)
  const keyTops = keyIds.map((id): Vec3 | null => { const o = objById.get(id); return o && o.position[1] > 1.0 ? [o.position[0], o.position[1] + o.size[1], o.position[2]] : null; }).filter((p): p is Vec3 => !!p);
  const pitchTo = (x: number, z: number, p: Vec3) => Math.atan2(p[1] - EYE_HEIGHT, Math.max(0.1, Math.hypot(p[0] - x, p[2] - z)));
  const inFrameV = (x: number, z: number, p: Vec3, ty = target[1]) => Math.abs(pitchTo(x, z, p) - pitchTo(x, z, [target[0], ty, target[2]])) < vfov / 2 * 0.92;
  const keyScore = (x: number, z: number) => keyPoints.reduce((s, p) => s + (inFrame(x, z, p[0], p[2]) ? 0 : 3), 0) + keyTops.reduce((s, p) => s + (inFrameV(x, z, p) ? 0 : 1), 0);
  let pick: { x: number; z: number; score: number } | null = null;
  let fallback = { x: 0, z: 0, clear: -Infinity };
  for (let x = -hx + 0.3; x <= hx - 0.3 + 1e-6; x += 0.1) for (let z = -hz + 0.3; z <= hz - 0.3 + 1e-6; z += 0.1) {
    if (Math.hypot(target[0] - x, target[2] - z) < 2) continue;
    if (round && (x / (hx - 0.3)) ** 2 + (z / (hz - 0.3)) ** 2 > 1) continue;
    const clear = clearance(x, z);
    if (clear > fallback.clear) fallback = { x, z, clear };
    if (!heroOk(x, z, clear) || nearThird(x, z)) continue;
    const score = preference(x, z) + keyScore(x, z);
    if (score < (pick?.score ?? Infinity)) pick = { x, z, score };
  }
  // along: on the object's long axis, at the end away from what the camera looks at, as far back as the room
  // allows with nothing large in the near third ("looking down the table toward the screen")
  let alongAt: { x: number; z: number } | null = null;
  if (scene.hero.along) {
    const o = objById.get(scene.hero.along)!;
    const axis = o.size[0] >= o.size[2] ? { x: Math.cos(o.rotationY), z: -Math.sin(o.rotationY) } : { x: Math.sin(o.rotationY), z: Math.cos(o.rotationY) };
    const sgn = (target[0] - o.position[0]) * axis.x + (target[2] - o.position[2]) * axis.z >= 0 ? -1 : 1;
    const half = Math.max(o.size[0], o.size[2]) / 2;
    let best: { x: number; z: number; clear: number } | null = null;
    for (let t = half + 0.3; t <= Math.hypot(hx, hz) * 2; t += 0.05) {
      const x = o.position[0] + axis.x * t * sgn, z = o.position[2] + axis.z * t * sgn;
      if (Math.abs(x) > hx - 0.3 || Math.abs(z) > hz - 0.3) break;
      const clear = clearance(x, z);
      if (heroOk(x, z, clear)) alongAt = { x, z };                         // keeps the farthest one that passes
      if (!best || clear > best.clear) best = { x, z, clear };
    }
    if (!alongAt) {
      warnings.push(`There isn't enough clear floor behind the end of ${o.id} for the hero camera (the nearest chair would fill the shot); using the most open spot on its axis. Make the room longer or the table shorter.`);
      alongAt = best ?? { x: o.position[0], z: o.position[2] };
    }
  }
  if (!pick && !alongAt) warnings.push(`No spot for the hero camera has ${scene.hero.behind ?? scene.hero.from} in view with nothing large right in front of it; using the most open spot. Remove or move furniture, or change hero.`);
  const heroAt = alongAt ?? pick ?? fallback;
  // a mustShow item's top above the frame (a tall tower close up): look up just enough to take it in
  let lookY = target[1];
  for (const p of keyTops) {
    if (inFrameV(heroAt.x, heroAt.z, p, lookY)) continue;
    const d = Math.max(0.1, Math.hypot(target[0] - heroAt.x, target[2] - heroAt.z));
    const want = pitchTo(heroAt.x, heroAt.z, p) - vfov / 2 * 0.85;
    if (want > pitchTo(heroAt.x, heroAt.z, [target[0], lookY, target[2]])) lookY = Math.min(EYE_HEIGHT + Math.tan(Math.min(want, 0.6)) * d, p[1]);
  }
  // looking down a table, stand a little taller so the nearest chair sits low in the frame
  const hero: ResolvedCamera = { position: [r4(heroAt.x), alongAt ? 1.75 : EYE_HEIGHT, r4(heroAt.z)], target: [r4(target[0]), r4(lookY), r4(target[2])], fov };
  const heroPos = hero.position;

  // orbits: two opposite high corners looking at the middle of the room
  const corner = (sx: number, sz: number): ResolvedCamera => ({ position: [r4(sx * (hx - 0.25)), r4(H - 0.3), r4(sz * (hz - 0.25))], target: [0, 0.8, 0], fov: 70 });
  // pick the pair of corners that doesn't put the hero corner first, so the orbits add new angles
  const heroCorner = [Math.sign(heroPos[0]) || 1, Math.sign(heroPos[2]) || 1];
  const orbit1 = corner(-heroCorner[0], heroCorner[1]);
  const orbit2 = corner(heroCorner[0], -heroCorner[1]);

  // walk: a third of the way from spawn to the centre, at eye height, looking at the hero target
  const walk: ResolvedCamera = { position: [r4(spawn[0] * 0.66), EYE_HEIGHT, r4(spawn[1] * 0.66)], target: hero.target, fov: 60 };

  return { cameras: { spawn: spawnCam, hero, 'orbit-1': orbit1, 'orbit-2': orbit2, walk }, warnings };
}

export const HERO_MIN_CLEAR = 0.6;     // the hero camera never stands inside furniture
export const NEAR_FILL = 0.15;         // nothing in the near third of the hero shot covers more than this of the frame

// Distance on the floor from a point to a rotated footprint (0 inside it).
export function distToFootprint(x: number, z: number, f: { x: number; z: number; w: number; d: number; rot: number }): number {
  const dx = x - f.x, dz = z - f.z;
  const lx = dx * Math.cos(f.rot) - dz * Math.sin(f.rot);
  const lz = dx * Math.sin(f.rot) + dz * Math.cos(f.rot);
  return Math.hypot(Math.max(0, Math.abs(lx) - f.w / 2), Math.max(0, Math.abs(lz) - f.d / 2));
}
