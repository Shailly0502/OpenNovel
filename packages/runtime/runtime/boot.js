// Renderer, frame loop, tick counter, phase 'loading' -> 'explore'.
import * as THREE from '../vendor/three.module.min.js';
import { GLTFLoader } from '../vendor/GLTFLoader.js';
import { buildRooms, buildingBox } from './rooms.js';
import { placeProps } from './props.js';
import { placeAnimals } from './animals.js';
import { applyLighting } from './lighting.js';
import { createStyle, setupRenderer, createAO } from './style.js';
import { createSky, createBackdrop, skyRadius } from './terrain.js';
import { createControls } from './controls.js';
import { createCollision } from './collision.js';
import { createViews, fitFov } from './views.js';
import { createHotspots } from './hotspots.js';
import { createSelfTests } from './selftests.js';
import { installHook } from './hook.js';

export async function boot({ scene: resolved, brief, canvas }) {
  const world = {
    phase: 'loading',
    tick: 0,
    fps: 0,
    view: 'spawn',
    errors: [],          // console errors, page errors, failed model loads
    resolved,
    brief,
    started: false,
    start: () => {},
  };

  // Record errors for the noErrors self-test (the playtest also records them from outside).
  const origError = console.error.bind(console);
  console.error = (...args) => { world.errors.push(args.map(String).join(' ')); origError(...args); };
  window.addEventListener('error', e => world.errors.push(`page error: ${e.message}`));
  window.addEventListener('unhandledrejection', e => world.errors.push(`unhandled rejection: ${e.reason?.message ?? e.reason}`));

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  setupRenderer(renderer);
  // counters cover a whole frame (scene, shadows and AO passes), reset once per frame below
  renderer.info.autoReset = false;

  const scene3 = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(65, window.innerWidth / window.innerHeight, 0.05, 160);
  const views = createViews(resolved, cam, world);
  const selfTests = createSelfTests({ THREE, scene3, renderer, cam, resolved, brief, world });
  installHook({ world, cam, renderer, views, selfTests });

  // Title and caption
  document.getElementById('title').textContent = brief.title;
  document.getElementById('subtitle').textContent = [brief.mood, brief.outside && brief.outside !== 'none' ? `${brief.outside} view` : ''].filter(Boolean).join(' · ');
  document.getElementById('caption').textContent = brief.title;
  document.title = brief.title;

  // Look, room, lights, sky
  const style = createStyle(resolved, renderer);
  const room = buildRooms(THREE, resolved, scene3, style);
  const lighting = applyLighting(THREE, resolved, scene3, renderer, style);
  const box = buildingBox(resolved);
  scene3.add(createSky(lighting.sky, skyRadius(resolved), [box.cx, box.cz]));
  cam.far = Math.max(160, skyRadius(resolved) * 2 + 10);
  cam.updateProjectionMatrix();
  scene3.add(createBackdrop(resolved, lighting.sky, scene3, brief));

  // Models
  const loader = new GLTFLoader();
  const cache = new Map();
  const load = file => {
    if (!cache.has(file)) {
      cache.set(file, loader.loadAsync(`./${file}`).catch(err => {
        world.errors.push(`failed to load ${file}: ${err?.message ?? err}`);
        return null;
      }));
    }
    return cache.get(file);
  };
  const props = await placeProps(THREE, resolved, scene3, load, style);
  const animals = await placeAnimals(resolved, scene3, load, style);
  lighting.addSourceMeshes();
  // shadow cameras also see the merged shadow caster's layer (props.js); the main camera never does
  scene3.traverse(o => { if (o.isLight && o.castShadow) o.shadow.camera.layers.enable(2); });

  const collision = createCollision(resolved);
  const controls = createControls(THREE, cam, canvas, collision, resolved);
  const hotspots = createHotspots(THREE, cam, scene3, brief, [...props.roots.values(), ...animals.roots.values()]);
  // things the user asked to be interactive (none unless they did): the module loads only then
  const interactions = resolved.objects.some(o => o.interact)
    ? await (await import('./interact.js')).createInteractions({ THREE, cam, scene3, resolved, roots: props.roots, merged: props.merged, style, collision })
    : null;
  world.interact = interactions ? (id, how) => interactions.act(id, how) : () => false;
  // named views (hero, orbits) show the world only; the label card comes back once the visitor moves or looks
  let inputsAtView = 0;
  // the building overview looks in from above: ceilings and ceiling fittings hide while it's on
  views.onCutaway = (on, clipY) => {
    // a storey's cutaway (clipY) keeps the ceilings of the storeys below: they are the tops of the rooms down there
    scene3.traverse(o => { if (o.isMesh && o.userData.ceiling) o.visible = !on || (clipY !== undefined && o.userData.ceilingTop !== undefined && o.userData.ceilingTop < clipY - 0.5); });
    renderer.clippingPlanes = on && clipY !== undefined ? [new THREE.Plane(new THREE.Vector3(0, -1, 0), clipY)] : [];
  };
  views.onChange = () => { collision.level = collision.levelFor(cam.position.x, cam.position.z, cam.position.y); controls.syncFromCamera(); hotspots.hide(); inputsAtView = controls.inputs; };
  selfTests.attach({ room, props, animals, collision });

  views.set('spawn');
  controls.syncFromCamera();

  // AO is on unless the page is opened with ?ao=0; the headless test turns it on only for its screenshots
  let ao = new URLSearchParams(location.search).get('ao') === '0' ? null : createAO(renderer, scene3, cam, resolved);
  world.setAO = on => { ao = on ? ao ?? createAO(renderer, scene3, cam, resolved) : null; return !!ao; };
  window.addEventListener('resize', () => {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    ao?.setSize(window.innerWidth, window.innerHeight);
    cam.aspect = window.innerWidth / window.innerHeight;
    cam.fov = fitFov(views.baseFov, cam.aspect);
    cam.updateProjectionMatrix();
  });

  // Frame loop: the world is frozen in time, so the loop only moves the visitor and refreshes hotspots.
  let last = performance.now(), fpsFrames = 0, fpsSince = last;
  const frame = now => {
    const dt = Math.min(0.5, (now - last) / 1000);           // movement sub-steps keep long frames safe
    last = now;
    world.tick++;
    fpsFrames++;
    if (now - fpsSince >= 500) { world.fps = Math.round((fpsFrames * 1000) / (now - fpsSince)); fpsFrames = 0; fpsSince = now; }
    if (world.started) controls.update(dt);
    if (world.started && interactions) interactions.update(dt);
    if (world.started && world.tick % 6 === 0 && controls.inputs !== inputsAtView) hotspots.update();
    renderer.info.reset();
    if (ao) ao.render(); else renderer.render(scene3, cam);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  // Ready: enable #start
  const startBtn = document.getElementById('start');
  world.start = () => {
    if (world.started) return;
    world.started = true;
    document.getElementById('overlay').classList.add('hidden');
    document.body.classList.add('exploring');
    controls.enable();
  };
  startBtn.addEventListener('click', () => world.start());
  if ('ontouchstart' in window) {
    document.body.classList.add('touch');
    document.getElementById('hint').textContent = 'Move with the left thumb, look by dragging on the right.';
  }
  startBtn.textContent = 'Walk in';
  startBtn.disabled = false;
  world.phase = 'explore';
}
