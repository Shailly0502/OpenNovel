// Freezes rigs, applies tints, attaches accessories.
// Every character is a rigged body sampled at one frame of one clip and never updated again; catalogue data
// says how to tint it, name its bones and fix its proportions.
import * as THREE from '../vendor/three.module.min.js';
import { clone } from '../vendor/SkeletonUtils.js';

export function freezeRig(gltf, { clip = 'Idle', t = 0.4 }) {
  const body = clone(gltf.scene);                     // own skeleton per character
  const mixer = new THREE.AnimationMixer(body);
  const anim = THREE.AnimationClip.findByName(gltf.animations, clip);
  if (anim) {
    mixer.clipAction(anim).play();
    mixer.setTime(t * anim.duration);                 // sample one frame
  }
  body.updateMatrixWorld(true);                       // never update the mixer again
  return body;
}

// Our bone lookup: canonical name -> this rig's bone. The catalogue's `bones` map wins; otherwise names are
// matched after lower-casing and dropping prefixes and punctuation (KayKit "upperarml", Mixamo
// "mixamorig:LeftArm", Rigify "DEF-upper_arm.L" all reduce to something below).
const BONE_NAMES = {
  Hips: ['hips', 'hip', 'pelvis'],
  Spine: ['spine', 'spine1', 'spine01', 'spine001', 'abdomen'],
  Spine2: ['chest', 'spine2', 'spine02', 'spine003', 'upperchest'],
  Neck: ['neck'],
  Head: ['head'],
  LeftArm: ['upperarml', 'leftarm', 'leftupperarm', 'larm'],
  RightArm: ['upperarmr', 'rightarm', 'rightupperarm', 'rarm'],
  LeftForeArm: ['lowerarml', 'forearml', 'leftforearm'],
  RightForeArm: ['lowerarmr', 'forearmr', 'rightforearm'],
  LeftHand: ['handl', 'lefthand', 'lhand'],
  RightHand: ['handr', 'righthand', 'rhand'],
  LeftUpLeg: ['upperlegl', 'thighl', 'leftupleg', 'leftthigh'],
  RightUpLeg: ['upperlegr', 'thighr', 'rightupleg', 'rightthigh'],
  LeftLeg: ['lowerlegl', 'shinl', 'calfl', 'leftleg'],
  RightLeg: ['lowerlegr', 'shinr', 'calfr', 'rightleg'],
  LeftFoot: ['footl', 'leftfoot'],
  RightFoot: ['footr', 'rightfoot'],
};
const plain = name => name.toLowerCase().replace(/^(.*:)?(mixamorig|def|org|bip0?1)[-_ ]?/, '').replace(/[^a-z0-9]/g, '');

function boneLookup(body, map = {}) {
  const bones = [];
  body.traverse(o => { if (o.isBone) bones.push(o); });
  const byName = new Map(bones.map(b => [b.name, b]));
  const byPlain = new Map();
  for (const b of bones) if (!byPlain.has(plain(b.name))) byPlain.set(plain(b.name), b);
  const cache = new Map();
  return key => {
    if (!cache.has(key)) {
      const mapped = map[key] && byName.get(map[key]);
      cache.set(key, mapped ?? (BONE_NAMES[key] ?? [plain(key)]).map(n => byPlain.get(n)).find(Boolean) ?? byName.get(key) ?? null);
    }
    return cache.get(key);
  };
}

// The rig we work with: root (placed in the room) > mount (normalises size) > body (the frozen pose).
function makeRig(gltf, c) {
  const body = freezeRig(gltf, { clip: c.clip, t: c.t });
  body.traverse(o => { if (o.isSkinnedMesh) o.frustumCulled = false; }); // posed vertices leave the bind-pose bounds
  const root = new THREE.Group(), mount = new THREE.Group();
  root.add(mount);
  mount.add(body);
  const getBone = boneLookup(body, c.bones);
  // face +z: animals by their catalogue rotation; people by "left arm minus right arm" crossed with up
  const l = getBone('LeftArm'), r = getBone('RightArm');
  if (c.species === 'animal') body.rotation.y = c.modelRotationY ?? 0;
  else if (l && r) {
    root.updateMatrixWorld(true);
    const across = l.getWorldPosition(new THREE.Vector3()).sub(r.getWorldPosition(new THREE.Vector3()));
    const forward = across.setY(0).cross(new THREE.Vector3(0, 1, 0));
    if (forward.lengthSq() > 1e-8) body.rotation.y -= Math.atan2(forward.x, forward.z);
  }
  return { root, mount, model: body, getBone };
}

// Scale the mount so the posed body is `height` tall, centred over the root, feet on the floor.
function normaliseHeight(rig, height) {
  rig.root.updateMatrixWorld(true);
  const box = worldBox(skinnedOf(rig.model));
  const h = box.max.y - box.min.y;
  if (h > 0.01) rig.mount.scale.multiplyScalar(height / h);
  rig.root.updateMatrixWorld(true);
  const b = worldBox(skinnedOf(rig.model));
  rig.mount.position.x -= (b.min.x + b.max.x) / 2;
  rig.mount.position.z -= (b.min.z + b.max.z) / 2;
  rig.mount.position.y -= b.min.y;
  rig.root.updateMatrixWorld(true);
}

// A ghost: every material (body and accessories) washed towards a cold pale blue and made semi-transparent.
function makeGhost(root) {
  const pale = new THREE.Color('#dfe9f4');
  root.traverse(o => {
    if (!o.isMesh) return;
    const mats = (Array.isArray(o.material) ? o.material : [o.material]).map(m => {
      const g = m.clone();
      g.color = (g.color ?? new THREE.Color('#ffffff')).clone().lerp(pale, 0.65);
      if ('emissive' in g) { g.emissive = new THREE.Color('#9fb8d6'); g.emissiveIntensity = 0.25; }
      g.transparent = true;
      g.opacity = 0.5;
      g.depthWrite = false;
      return g;
    });
    o.material = Array.isArray(o.material) ? mats : mats[0];
  });
}

// KayKit bodies carry fantasy gear (swords, shields, helmet, hat, cape) as plain meshes on hand slots.
// A 19th-century room wants none of it; remove it once per loaded body before cloning.
function stripGear(gltf) {
  if (gltf.userData.opennovelStripped) return;
  const gear = [];
  gltf.scene.traverse(obj => { if (obj.isMesh && !obj.isSkinnedMesh) gear.push(obj); });
  for (const g of gear) g.removeFromParent();
  gltf.userData.opennovelStripped = true;
}


const localOf = b => (b.matrixAutoUpdate ? new THREE.Matrix4().compose(b.position, b.quaternion, b.scale) : b.matrix.clone());
const setLocal = (b, m) => { b.matrixAutoUpdate = false; b.matrix.copy(m); };

// Bone scaling on the frozen pose (catalogue "proportions"). Each bone is scaled in its own frame (y runs
// along the bone), so its skinned vertices stretch or shrink. Its child joints move with the stretch, but the
// children themselves are compensated (local matrix = T(p) · S⁻¹ · A) so they keep their own size and shape.
function applyProportions(rig, spec) {
  const entries = Object.entries(spec.proportions ?? {})
    .map(([key, p]) => ({ bone: rig.getBone(key), p }))
    .filter(e => e.bone);
  const depth = b => { let d = 0; for (let o = b; o.parent; o = o.parent) d++; return d; };
  entries.sort((a, b) => depth(a.bone) - depth(b.bone));          // parents first
  for (const { bone, p } of entries) {
    const w = p.uniform ?? p.width ?? 1, l = p.uniform ?? p.length ?? 1;
    const S = new THREE.Matrix4().makeScale(w, l, w), Sinv = new THREE.Matrix4().makeScale(1 / w, 1 / l, 1 / w);
    setLocal(bone, localOf(bone).multiply(S));
    for (const child of bone.children) {
      if (!child.isBone) continue;
      const m = localOf(child);
      const t = new THREE.Vector3().setFromMatrixPosition(m);
      const linear = m.clone().setPosition(0, 0, 0);
      setLocal(child, new THREE.Matrix4().makeTranslation(t.x, t.y, t.z).multiply(Sinv).multiply(linear));
    }
  }
  rig.root.updateMatrixWorld(true);
}

function applyTints(model, tints, parts, floor = 0) {
  // body last, so it wins where parts share one material (a single-mesh figure)
  for (const part of ['legs', 'arms', 'head', 'body']) {
    const hex = tints[part], rule = parts?.[part];
    if (!hex || !rule) continue;
    const meshRe = rule.meshes ? new RegExp(rule.meshes, 'i') : null;
    const matRe = rule.materials ? new RegExp(rule.materials, 'i') : null;
    model.traverse(obj => {
      if (!obj.isSkinnedMesh || (meshRe && !meshRe.test(obj.name))) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const next = mats.map(m => {
        if (matRe && !matRe.test(m.name)) return m;
        const c = m.clone();
        c.color = new THREE.Color(hex);
        if (floor) {
          // lift very dark tints (keeping hue and saturation) so a one-colour figure still reads in a dim room
          const hsl = c.color.getHSL({}, THREE.SRGBColorSpace);          // perceptual lightness, not linear
          if (hsl.l < floor) c.color.setHSL(hsl.h, hsl.s, floor, THREE.SRGBColorSpace);
        }
        // clothes become the canon colour; a head keeps its painted face and is only shaded
        if (part !== 'head') c.map = null;
        return c;
      });
      obj.material = Array.isArray(obj.material) ? next : next[0];
    });
  }
}

// Box of the skinned vertices whose strongest weight is one of these bones (and, unless `exact`, their
// child bones), in the posed, scaled character. headRatio and accessory placement measure the head this way.
export function boneRegionBox(model, bones, { exact = false } = {}) {
  const set = new Set();
  for (const b of bones) if (b) { if (exact) set.add(b); else b.traverse(o => { if (o.isBone) set.add(o); }); }
  const box = new THREE.Box3(), v = new THREE.Vector3();
  model.updateMatrixWorld(true);
  model.traverse(m => {
    if (!m.isSkinnedMesh || !m.visible) return;
    const si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight;
    for (let i = 0; i < si.count; i++) {
      let best = 0, bw = -1;
      for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; best = si.getComponent(i, k); } }
      if (!set.has(m.skeleton.bones[best])) continue;
      m.getVertexPosition(i, v);
      box.expandByPoint(v.applyMatrix4(m.matrixWorld));
    }
  });
  return box;
}

function worldBox(meshes) {
  const box = new THREE.Box3();
  for (const m of meshes) {
    m.computeBoundingBox();
    box.union(m.boundingBox.clone().applyMatrix4(m.matrixWorld));
  }
  return box;
}
const skinnedOf = model => { const out = []; model.traverse(o => { if (o.isSkinnedMesh) out.push(o); }); return out; };

const DEFAULT_COLOURS = { mask: '#111111', hat: '#141414', cloak: '#2a2a2a', coat: '#2a2a30', cane: '#3b2416', book: '#5a1f1a', letter: '#f1ead8', glasses: '#c9a24a' };

// Builds each accessory in the character's frame (root at origin, facing +z), then attaches it to a bone
// with Object3D.attach so it keeps that placement. Frozen pose: nothing moves afterwards.
function attachAccessories(rig, spec, accessories, tints) {
  const head = boneRegionBox(rig.model, [rig.getBone('Head')]);
  let torso = boneRegionBox(rig.model, ['Spine', 'Spine1', 'Spine2'].map(k => rig.getBone(k)), { exact: true });
  if (torso.isEmpty()) torso = worldBox(skinnedOf(rig.model));
  const hs = head.getSize(new THREE.Vector3()), hc = head.getCenter(new THREE.Vector3());
  const ts = torso.getSize(new THREE.Vector3()), tc = torso.getCenter(new THREE.Vector3());
  const bonePos = key => { const b = rig.getBone(key); return b ? b.getWorldPosition(new THREE.Vector3()) : null; };
  // clothing accessories get the same lightness floor as body tints; the mask stays as black as the canon says
  const CLOTHES = ['coat', 'cloak'];
  const mat = (name, opts = {}) => {
    const color = new THREE.Color(tints[name] ?? DEFAULT_COLOURS[name]);
    if (spec.tintFloor && CLOTHES.includes(name)) { const hsl = color.getHSL({}, THREE.SRGBColorSpace); if (hsl.l < spec.tintFloor) color.setHSL(hsl.h, hsl.s, spec.tintFloor, THREE.SRGBColorSpace); }
    return new THREE.MeshStandardMaterial({ color, roughness: 0.75, ...opts });
  };
  const attach = (boneKey, object, name) => {
    object.traverse(o => { if (o.isMesh) { o.userData.accessory = name; o.name = `${name}-${o.name || 'part'}`; } });
    object.name = name;
    const bone = rig.getBone(boneKey) ?? rig.root;
    rig.root.updateMatrixWorld(true);
    bone.attach(object);
  };

  for (const name of accessories) {
    const g = new THREE.Group();
    if (name === 'mask') {
      // black vizard across the upper face, wrapping a little round the sides
      const band = new THREE.Mesh(new THREE.BoxGeometry(hs.x * 1.04, hs.y * 0.26, 0.04), mat('mask', { roughness: 0.4 }));
      band.position.set(hc.x, head.min.y + hs.y * 0.5, head.max.z + 0.012);
      const sideL = new THREE.Mesh(new THREE.BoxGeometry(0.03, hs.y * 0.22, hs.z * 0.5), band.material);
      sideL.position.set(head.max.x + 0.008, band.position.y, hc.z + hs.z * 0.25);
      const sideR = sideL.clone();
      sideR.position.x = head.min.x - 0.008;
      g.add(band, sideL, sideR);
      attach('Head', g, name);
    } else if (name === 'hat') {
      const m = mat('hat');
      const brim = new THREE.Mesh(new THREE.CylinderGeometry(hs.x * 0.66, hs.x * 0.66, 0.025, 20), m);
      brim.position.set(hc.x, head.max.y - hs.y * 0.08, hc.z);
      const crown = new THREE.Mesh(new THREE.CylinderGeometry(hs.x * 0.43, hs.x * 0.4, hs.y * 0.6, 20), m);
      crown.position.set(hc.x, brim.position.y + hs.y * 0.3, hc.z);
      g.add(brim, crown);
      attach('Head', g, name);
    } else if (name === 'cloak') {
      // open-fronted shell from the shoulders to just above the floor, covering the back and sides
      const top = torso.max.y - ts.y * 0.05, bottom = 0.1, h = top - bottom;
      // sized from the torso (not the arms) so the hem stays inside the character's footprint
      const rTop = Math.max(ts.x, ts.z) * 0.5, rBottom = rTop * 1.3;
      const span = THREE.MathUtils.degToRad(250);
      const geo = new THREE.CylinderGeometry(rTop, rBottom, h, 24, 1, true, Math.PI - span / 2, span);
      const outer = new THREE.Mesh(geo, mat('cloak', { side: THREE.FrontSide }));
      const liningColour = outer.material.color.clone().multiplyScalar(0.55);
      const inner = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: liningColour, roughness: 0.6, side: THREE.BackSide }));
      for (const m of [outer, inner]) m.position.set(tc.x, bottom + h / 2, tc.z - ts.z * 0.1);
      g.add(outer, inner);
      attach('Spine2', g, name);
    } else if (name === 'coat') {
      // Frock coat. The tinted body and arms already read as the coat's bodice and sleeves, so this adds
      // what makes it a frock coat: the flared skirt from the waist to the knees, open at the front,
      // oval like the torso rather than round.
      const thigh = boneRegionBox(rig.model, ['LeftUpLeg', 'RightUpLeg'].map(k => rig.getBone(k)), { exact: true });
      const waist = torso.min.y + ts.y * 0.12;
      const knee = thigh.isEmpty() ? waist - ts.y * 0.6 : thigh.min.y + (thigh.max.y - thigh.min.y) * 0.1;
      const h = Math.max(0.15, waist - knee);
      const rTop = (ts.x / 2) * 1.04, rBottom = rTop * 1.32;
      const gap = THREE.MathUtils.degToRad(70);                 // open front, wider at the hem
      const geo = new THREE.CylinderGeometry(rTop, rBottom, h, 28, 1, true, gap / 2, Math.PI * 2 - gap);
      const outer = new THREE.Mesh(geo, mat('coat', { side: THREE.FrontSide }));
      const inner = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: outer.material.color.clone().multiplyScalar(0.6), roughness: 0.7, side: THREE.BackSide }));
      for (const m of [outer, inner]) {
        m.position.set(tc.x, knee + h / 2, tc.z);
        m.scale.z = THREE.MathUtils.clamp(ts.z / ts.x, 0.6, 1);   // oval, like the torso
      }
      g.add(outer, inner);
      attach('Hips', g, name);
    } else if (name === 'cane') {
      const hand = bonePos('RightHand') ?? new THREE.Vector3(tc.x - ts.x / 2, torso.min.y, tc.z);
      const len = Math.max(0.3, hand.y);
      const cane = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.012, len, 8), mat('cane'));
      cane.position.set(hand.x, len / 2, hand.z + 0.05);
      const knob = new THREE.Mesh(new THREE.SphereGeometry(0.03, 10, 8), new THREE.MeshStandardMaterial({ color: '#b48a3c', metalness: 0.8, roughness: 0.35 }));
      knob.position.set(hand.x, len, hand.z + 0.05);
      g.add(cane, knob);
      attach('RightHand', g, name);
    } else if (name === 'book') {
      const hand = bonePos('LeftHand') ?? new THREE.Vector3(tc.x + ts.x / 2, torso.min.y, tc.z);
      const book = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.23, 0.05), mat('book'));
      book.position.copy(hand).add(new THREE.Vector3(0, 0, 0.06));
      g.add(book);
      attach('LeftHand', g, name);
    } else if (name === 'letter') {
      const hand = bonePos('RightHand') ?? new THREE.Vector3(tc.x - ts.x / 2, torso.min.y, tc.z);
      const letter = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.21, 0.006), mat('letter'));
      letter.position.copy(hand).add(new THREE.Vector3(0, 0.05, 0.08));
      g.add(letter);
      attach('RightHand', g, name);
    } else if (name === 'glasses') {
      const m = mat('glasses', { metalness: 0.7, roughness: 0.3 });
      const r = hs.x * 0.11, y = head.min.y + hs.y * 0.5, z = head.max.z + 0.015;
      for (const sx of [-1, 1]) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.008, 6, 16), m);
        ring.position.set(hc.x + sx * r * 1.25, y, z);
        g.add(ring);
      }
      const bridge = new THREE.Mesh(new THREE.BoxGeometry(r * 0.6, 0.01, 0.01), m);
      bridge.position.set(hc.x, y, z);
      g.add(bridge);
      attach('Head', g, name);
    }
  }
}

export async function placeCharacters(THREE_, resolved, scene3, load) {
  const roots = new Map();
  for (const c of resolved.characters) {
    const gltf = await load(c.file);
    if (!gltf) continue;
    stripGear(gltf);
    const rig = makeRig(gltf, c);
    if (c.proportions) applyProportions(rig, c);
    normaliseHeight(rig, c.height);                              // real height, centred, feet on the floor
    applyTints(rig.model, c.tints, c.parts, c.tintFloor ?? 0);

    attachAccessories(rig, c, c.accessories, c.tints);
    if (c.ghost) makeGhost(rig.root);

    const root = rig.root;
    root.name = c.id;
    root.position.set(c.position[0], 0, c.position[2]);
    root.rotation.y = c.rotationY;
    root.scale.set(...c.slim);                                     // slimmer, same height
    root.userData = { kind: 'character', id: c.id, canonRef: c.canonRef, accessories: c.accessories, species: c.species, rig,
      headBox: () => boneRegionBox(rig.model, [rig.getBone('Head')]) };
    root.updateMatrixWorld(true);
    scene3.add(root);
    roots.set(c.id, root);
  }
  return { roots };
}
