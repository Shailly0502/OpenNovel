// Named cameras: spawn, hero, two orbit views and one walk view.
import type { Scene, ResolvedObject, ResolvedCharacter, ResolvedOpening, ResolvedCamera, Vec3, Wall } from '../schema/scene.ts';
import { wallFrame, EYE_HEIGHT, occupancy, PLAYER_RADIUS } from './layout.ts';

const r4 = (n: number) => Math.round(n * 1e4) / 1e4;

interface Input {
  scene: Scene;
  size: Vec3;
  objects: ResolvedObject[];
  characters: ResolvedCharacter[];
  openings: ResolvedOpening[];
  door: { position: Vec3; wall: Wall };
  keyIds?: string[];          // objects and characters the canon needs in the hero shot (key props, mustShow)
}

export function computeCameras({ scene, size, objects, characters, openings, door, keyIds = [] }: Input): { cameras: Record<'spawn' | 'hero' | 'orbit-1' | 'orbit-2' | 'walk', ResolvedCamera>; warnings: string[] } {
  const warnings: string[] = [];
  const hx = size[0] / 2, hz = size[2] / 2, H = size[1];
  const fov = scene.hero.fov;
  const objById = new Map(objects.map(o => [o.id, o]));
  const charById = new Map(characters.map(c => [c.id, c]));
  const df = wallFrame(door.wall, size);
  const clampIn = (x: number, z: number, m = 0.3): [number, number] => [Math.min(Math.max(x, -hx + m), hx - m), Math.min(Math.max(z, -hz + m), hz - m)];

  // Where to look for a landmark / object / character, at a sensible height.
  const focus = (id: string): Vec3 => {
    if (id === 'center') return [0, 1.0, 0];
    if (id === 'door') return [door.position[0], 1.2, door.position[2]];
    if (id === 'window') {
      const w = openings.find(o => o.kind === 'window');
      if (!w) return [0, 1.2, 0];
      const f = wallFrame(w.wall, size);
      return [f.centre.x + f.t.x * w.center, w.bottom + w.height / 2, f.centre.z + f.t.z * w.center];
    }
    const c = charById.get(id);
    if (c) return [c.position[0], c.height * 0.72, c.position[2]];
    const o = objById.get(id);
    if (o) return [o.position[0], o.position[1] + o.size[1] * 0.6, o.position[2]];
    return [0, 1.0, 0];
  };

  // spawn: just inside the door, facing the room, moved aside if a character stands there
  // same blocking as runtime/collision.js: furniture and characters, grown by the reader's radius
  const grid = occupancy(size, [
    ...objects.filter(o => o.solid).map(o => ({ x: o.position[0], z: o.position[2], w: o.size[0], d: o.size[2], rot: o.rotationY })),
    ...characters.map(c => ({ x: c.position[0], z: c.position[2], w: c.footprint[0], d: c.footprint[1], rot: c.rotationY })),
  ]);
  // nearest free spot to "0.8 m inside the door": a small grid of depths × offsets along the wall
  const options: [number, number, number][] = [];
  for (const d of [0.8, 0.5, 1.1, 1.4, 1.8]) for (const s of [0, 0.3, -0.3, 0.6, -0.6, 0.9, -0.9, 1.2, -1.2, 1.6, -1.6]) {
    options.push([door.position[0] + df.n.x * d + df.t.x * s, door.position[2] + df.n.z * d + df.t.z * s, Math.hypot(d - 0.8, s)]);
  }
  options.sort((a, b) => a[2] - b[2]);
  const found = options.find(([x, z]) => Math.abs(x) < hx - PLAYER_RADIUS && Math.abs(z) < hz - PLAYER_RADIUS && grid.free(grid.cell(x, z)));
  let spawn: [number, number] = [door.position[0] + df.n.x * 0.8, door.position[2] + df.n.z * 0.8];
  if (found) spawn = [found[0], found[1]];
  else warnings.push('No clear spot inside the door for the reader to start; move furniture or characters away from the door.');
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
  // Hero: searched over the floor at eye height. Hard rules: nothing (furniture or character) within
  // HERO_CLEARANCE, and no character standing in the near third of the way to what the camera looks at.
  // Among the spots that pass, prefer the one that matches the brief: `behind` an object (the object sits
  // in the foreground, a little off-centre) or `from` a landmark (as close to it as the rules allow).
  const hfov = 2 * Math.atan(Math.tan((fov * Math.PI) / 360) * (16 / 9));
  const footprints = [
    ...objects.filter(o => o.solid).map(o => ({ id: o.id, x: o.position[0], z: o.position[2], w: o.size[0], d: o.size[2], rot: o.rotationY })),
    ...characters.map(c => ({ id: c.id, x: c.position[0], z: c.position[2], w: c.footprint[0], d: c.footprint[1], rot: c.rotationY })),
  ];
  const clearance = (x: number, z: number) => Math.min(Infinity, ...footprints.map(f => distToFootprint(x, z, f)));
  const nearThird = (x: number, z: number) => {
    const toTarget = Math.hypot(target[0] - x, target[2] - z);
    const look = Math.atan2(target[0] - x, target[2] - z);
    return characters.some(c => {
      const d = Math.hypot(c.position[0] - x, c.position[2] - z);
      const off = Math.abs(Math.atan2(Math.sin(Math.atan2(c.position[0] - x, c.position[2] - z) - look), Math.cos(Math.atan2(c.position[0] - x, c.position[2] - z) - look)));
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
    return Math.hypot(fromPoint![0] - x, fromPoint![1] - z);
  };
  // Score the spots that pass the hard rules (lower is better):
  //  - the brief (`behind` an object / `from` a landmark), as before;
  //  - characters in frame should face the camera: a back costs more the nearer it is, a face earns a little;
  //  - canon key items (key props, characters with mustShow) should be inside the frame.
  // A spot where a character's back is the closest thing in view is rejected (the heroFacing self-test).
  const inFrame = (x: number, z: number, px: number, pz: number) => {
    const look = Math.atan2(target[0] - x, target[2] - z), to = Math.atan2(px - x, pz - z);
    return Math.abs(Math.atan2(Math.sin(to - look), Math.cos(to - look))) < hfov / 2 * 0.92;
  };
  const keyPoints = keyIds.map(id => objById.get(id)?.position ?? charById.get(id)?.position).filter((p): p is Vec3 => !!p);
  const facingScore = (x: number, z: number): number => {
    let s = 0, nearest = { d: Infinity, back: false };
    for (const c of characters) {
      if (!inFrame(x, z, c.position[0], c.position[2])) continue;
      const d = Math.hypot(c.position[0] - x, c.position[2] - z);
      const toCam = { x: (x - c.position[0]) / d, z: (z - c.position[2]) / d };
      const dot = Math.sin(c.rotationY) * toCam.x + Math.cos(c.rotationY) * toCam.z;   // 1 = facing the camera
      if (dot < -0.2) s += (1.5 * (-dot)) * (4 / Math.max(1.5, d)); else if (dot > 0.5) s -= 0.4;
      if (d < nearest.d) nearest = { d, back: dot < -0.3 };
    }
    for (const o of objects) {
      if (!o.solid || !inFrame(x, z, o.position[0], o.position[2])) continue;
      const d = distToFootprint(x, z, { x: o.position[0], z: o.position[2], w: o.size[0], d: o.size[2], rot: o.rotationY });
      if (d < nearest.d) nearest = { d, back: false };
    }
    return nearest.back ? Infinity : s;
  };
  const keyScore = (x: number, z: number) => keyPoints.reduce((s, p) => s + (inFrame(x, z, p[0], p[2]) ? 0 : 3), 0);
  let pick: { x: number; z: number; score: number } | null = null;
  let fallback = { x: 0, z: 0, clear: -Infinity };
  for (let x = -hx + 0.3; x <= hx - 0.3 + 1e-6; x += 0.1) for (let z = -hz + 0.3; z <= hz - 0.3 + 1e-6; z += 0.1) {
    if (Math.hypot(target[0] - x, target[2] - z) < 2) continue;
    const clear = clearance(x, z);
    if (clear > fallback.clear) fallback = { x, z, clear };
    if (clear < HERO_CLEARANCE || nearThird(x, z)) continue;
    const score = preference(x, z) + facingScore(x, z) + keyScore(x, z);
    if (score < (pick?.score ?? Infinity)) pick = { x, z, score };
  }
  if (!pick) warnings.push(`No spot for the hero camera is ${HERO_CLEARANCE} m clear of furniture and characters with ${scene.hero.behind ?? scene.hero.from} in view; using the most open spot. Remove or move furniture, or change hero.`);
  const heroAt = pick ?? fallback;
  const hero: ResolvedCamera = { position: [r4(heroAt.x), EYE_HEIGHT, r4(heroAt.z)], target: target.map(r4) as Vec3, fov };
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

export const HERO_CLEARANCE = 1.5;

// Distance on the floor from a point to a rotated footprint (0 inside it).
export function distToFootprint(x: number, z: number, f: { x: number; z: number; w: number; d: number; rot: number }): number {
  const dx = x - f.x, dz = z - f.z;
  const lx = dx * Math.cos(f.rot) - dz * Math.sin(f.rot);
  const lz = dx * Math.sin(f.rot) + dz * Math.cos(f.rot);
  return Math.hypot(Math.max(0, Math.abs(lx) - f.w / 2), Math.max(0, Math.abs(lz) - f.d / 2));
}
