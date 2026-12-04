// Clean stylized look (docs/ARCHITECTURE.md, "Style"): an architect's model.
//   - palette materials: every model material is replaced by a flat, soft-rough material in the nearest colour
//     of the theme palette, so pieces from different packs read as one set; per-object `tint` adds an accent
//   - renderer: soft shadows, gentle (neutral) tone mapping
//   - ambient occlusion: GTAO post-processing (turn off with ?ao=0)
import * as THREE from '../vendor/three.module.min.js';
import { EffectComposer } from '../vendor/EffectComposer.js';
import { RenderPass } from '../vendor/RenderPass.js';
import { GTAOPass } from '../vendor/GTAOPass.js';
import { OutputPass } from '../vendor/OutputPass.js';

// ---- colour matching in OKLab (perceptual distance) ----
const toLinear = c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
function oklab(color) {
  // color: THREE.Color in linear sRGB
  const { r, g, b } = color;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
// lightness counts half: hue and colourfulness decide which swatch a colour belongs to, so a red sofa stays
// warm and a mint plant stays green rather than snapping to the nearest pale grey
const dist = (a, b) => Math.hypot((a[0] - b[0]) * 0.5, a[1] - b[1], a[2] - b[2]);

// Average colour of a texture (Kenney-style colour maps), sampled small on a canvas; null if unreadable.
const textureMeans = new WeakMap();
function textureMean(tex) {
  const img = tex?.image;
  if (!img) return null;
  if (textureMeans.has(img)) return textureMeans.get(img);
  let mean = null;
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 16;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, 16, 16);
    const d = g.getImageData(0, 0, 16, 16).data;
    let r = 0, gg = 0, b = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) { if (d[i + 3] < 8) continue; r += toLinear(d[i] / 255); gg += toLinear(d[i + 1] / 255); b += toLinear(d[i + 2] / 255); n++; }
    if (n) mean = new THREE.Color(r / n, gg / n, b / n);
  } catch { /* cross-origin or not drawable: keep the material colour */ }
  textureMeans.set(img, mean);
  return mean;
}

export function createStyle(resolved, renderer) {
  const palette = resolved.style.palette;
  const roughness = palette.roughness ?? 0.8;
  const swatches = Object.entries(palette.swatches).map(([name, hex]) => {
    const color = new THREE.Color(hex);              // hex is sRGB; THREE.Color stores linear
    return { name, color, lab: oklab(color) };
  });
  const cache = new Map();

  // One shared material per swatch (and per tint), so merged meshes share them and draw calls stay low.
  // doubleSided: thin one-sided geometry (plant leaves, fabric) stays visible from behind
  const swatchMaterial = (name, color, opts = {}) => {
    const key = `${name}|${opts.transparent ? 't' : ''}|${opts.doubleSided ? '2' : ''}`;
    if (!cache.has(key)) {
      cache.set(key, new THREE.MeshStandardMaterial({
        name: `palette-${name}`, color, roughness, metalness: 0, flatShading: false,
        ...(opts.doubleSided ? { side: THREE.DoubleSide } : {}),
        ...(opts.transparent ? { transparent: true, opacity: Math.max(0.25, opts.opacity ?? 0.5), depthWrite: false } : {}),
      }));
    }
    return cache.get(key);
  };

  const nearest = color => {
    const lab = oklab(color);
    let best = swatches[0], d = Infinity;
    for (const s of swatches) { const k = dist(lab, s.lab); if (k < d) { d = k; best = s; } }
    return best;
  };

  // The colour a source material shows: its colour times its texture's mean colour, or its vertex colours.
  const sourceColor = (mat, mesh) => {
    const c = (mat.color ?? new THREE.Color(1, 1, 1)).clone();
    const mean = mat.map ? textureMean(mat.map) : null;
    if (mean) c.multiply(mean);
    else if (mat.vertexColors && mesh.geometry.attributes.color) {
      const a = mesh.geometry.attributes.color;
      let r = 0, g = 0, b = 0;
      const step = Math.max(1, Math.floor(a.count / 64));
      let n = 0;
      for (let i = 0; i < a.count; i += step, n++) { r += a.getX(i); g += a.getY(i); b += a.getZ(i); }
      if (n) c.multiply(new THREE.Color(r / n, g / n, b / n));
    }
    return c;
  };

  return {
    palette,
    // Replace every material in a model with its palette material.
    restyle(model) {
      model.traverse(obj => {
        if (!obj.isMesh) return;
        const swap = m => {
          const s = nearest(sourceColor(m, obj));
          return swatchMaterial(s.name, s.color, { transparent: m.transparent && m.opacity < 0.95, opacity: m.opacity, doubleSided: m.side === THREE.DoubleSide });
        };
        obj.material = Array.isArray(obj.material) ? obj.material.map(swap) : swap(obj.material);
        if (obj.geometry.attributes.color) obj.geometry.deleteAttribute('color');
      });
    },
    // An accent colour (the scene's `tint`), shared by everything tinted the same.
    tintMaterial(hex, opts = {}) {
      return swatchMaterial(`tint-${hex}`, new THREE.Color(hex), opts);
    },
    // Material for a part of one of our parametric models: snapped to the palette, or clear glass, a glow, or a
    // display that's on (a soft blue-grey glow, so a screen never reads as a black hole in dim light).
    partMaterial(hex, flag, opts = {}) {
      if (flag === 'screen') {
        if (!cache.has('screen')) cache.set('screen', new THREE.MeshStandardMaterial({ name: 'screen', color: '#26323f', emissive: '#4a6680', emissiveIntensity: 0.55, roughness: 0.35, metalness: 0 }));
        return cache.get('screen');
      }
      if (flag === 'glass') {
        if (!cache.has('glass')) cache.set('glass', new THREE.MeshStandardMaterial({ name: 'glass', color: '#dfeaf0', roughness: 0.4, metalness: 0, transparent: true, opacity: 0.18, depthWrite: false }));
        return cache.get('glass');
      }
      if (flag === 'glow') {
        if (!cache.has('glow')) cache.set('glow', new THREE.MeshStandardMaterial({ name: 'glow', color: '#ffffff', emissive: '#fff8ec', emissiveIntensity: 1.4, roughness: 0.4 }));
        return cache.get('glow');
      }
      const s = nearest(new THREE.Color(hex));
      return swatchMaterial(s.name, s.color, opts.doubleSided ? { doubleSided: true } : {});
    },
    // Flat palette material for procedural surfaces (walls, floor, trim).
    surface(name, hex, opts = {}) {
      const key = `surface-${name}`;
      if (!cache.has(key)) cache.set(key, new THREE.MeshStandardMaterial({ name: key, color: new THREE.Color(hex), roughness: opts.roughness ?? roughness, metalness: 0, ...opts }));
      return cache.get(key);
    },
    // Soft roughness and no shine for models that keep their own colours (animals).
    soften(model) {
      model.traverse(obj => {
        if (!obj.isMesh) return;
        const fix = m => { const c = m.clone(); if ('roughness' in c) { c.roughness = Math.max(roughness, c.roughness ?? 0); c.metalness = 0; } return c; };
        obj.material = Array.isArray(obj.material) ? obj.material.map(fix) : fix(obj.material);
      });
    },
  };
}

// Renderer settings for the look: soft shadows and gentle tone mapping.
export function setupRenderer(renderer) {
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;      // soft edges come from each light's shadow.radius
}

// The sky dome and the backdrop live in terrain.js.

// Ambient occlusion through post-processing. Returns render() that draws the frame from `cam` with AO.
export function createAO(renderer, scene3, cam, resolved) {
  const size = renderer.getSize(new THREE.Vector2());
  const composer = new EffectComposer(renderer);
  const renderPass = new RenderPass(scene3, cam);
  // AO at half resolution: soft contact darkening is low-frequency, and phones can't afford full size
  const gtao = new GTAOPass(scene3, cam, Math.max(1, size.x / 2), Math.max(1, size.y / 2));
  gtao.updateGtaoMaterial({ radius: 0.35, distanceExponent: 1.5, thickness: 1.0, scale: 1.0, samples: 8 });
  gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 8 });
  gtao.blendIntensity = 0.6;
  const x0 = Math.min(...resolved.rooms.map(r => r.position[0] - r.size[0] / 2)), x1 = Math.max(...resolved.rooms.map(r => r.position[0] + r.size[0] / 2));
  const z0 = Math.min(...resolved.rooms.map(r => r.position[2] - r.size[2] / 2)), z1 = Math.max(...resolved.rooms.map(r => r.position[2] + r.size[2] / 2));
  const H = Math.max(...resolved.rooms.map(r => r.size[1]));
  gtao.setSceneClipBox(new THREE.Box3(new THREE.Vector3(x0 - 0.5, -0.1, z0 - 0.5), new THREE.Vector3(x1 + 0.5, H + 0.2, z1 + 0.5)));
  composer.addPass(renderPass);
  composer.addPass(gtao);
  composer.addPass(new OutputPass());
  // the composer sizes every pass to the full drawing buffer; put the AO pass back to half
  const halve = () => { const pr = renderer.getPixelRatio(), s = renderer.getSize(new THREE.Vector2()); gtao.setSize(Math.max(1, (s.x * pr) / 2), Math.max(1, (s.y * pr) / 2)); };
  halve();
  return {
    render() { composer.render(); },
    setSize(w, h) { composer.setSize(w, h); halve(); },
  };
}
