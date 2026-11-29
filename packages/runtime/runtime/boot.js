// Renderer, frame loop, tick counter, phase 'loading' -> 'explore'.
import * as THREE from '../vendor/three.module.min.js';
import { GLTFLoader } from '../vendor/GLTFLoader.js';
import { buildRoom } from './room.js';
import { placeProps } from './props.js';
import { placeCharacters } from './characters.js';
import { applyLighting } from './lighting.js';
import { createControls } from './controls.js';
import { createCollision } from './collision.js';
import { createViews, fitFov } from './views.js';
import { createHotspots } from './hotspots.js';
import { createSelfTests } from './selftests.js';
import { installHook } from './hook.js';

export async function boot({ scene: resolved, canon, canvas }) {
  const world = {
    phase: 'loading',
    tick: 0,
    fps: 0,
    view: 'spawn',
    errors: [],          // console errors, page errors, failed model loads
    resolved,
    canon,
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
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;

  const scene3 = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(65, window.innerWidth / window.innerHeight, 0.05, 60);
  const views = createViews(resolved, cam, world);
  const selfTests = createSelfTests({ THREE, scene3, renderer, cam, resolved, canon, world });
  installHook({ world, cam, renderer, views, selfTests });

  // Title and caption
  document.getElementById('title').textContent = canon.scene.title;
  document.getElementById('room-name').textContent = canon.room.name;
  document.getElementById('caption').textContent = `${canon.scene.title} · ${canon.room.name}`;
  document.title = `${canon.scene.title} · OpenNovel`;

  // Room, lights
  const room = buildRoom(THREE, resolved, scene3);
  const lighting = applyLighting(THREE, resolved, scene3, renderer);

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
  const props = await placeProps(THREE, resolved, scene3, load);
  const characters = await placeCharacters(THREE, resolved, scene3, load);
  lighting.addSourceMeshes(props);

  const collision = createCollision(resolved);
  const controls = createControls(THREE, cam, canvas, collision, resolved);
  const hotspots = createHotspots(THREE, cam, scene3, canon, [...props.roots.values(), ...characters.roots.values()]);
  // named views (hero, orbits) show the world only; the citation card comes back once the reader moves or looks
  let inputsAtView = 0;
  views.onChange = () => { controls.syncFromCamera(); hotspots.hide(); inputsAtView = controls.inputs; };
  selfTests.attach({ room, props, characters, collision });

  views.set('spawn');
  controls.syncFromCamera();

  window.addEventListener('resize', () => {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    cam.aspect = window.innerWidth / window.innerHeight;
    cam.fov = fitFov(views.baseFov, cam.aspect);
    cam.updateProjectionMatrix();
  });

  // Frame loop: the room is frozen in time, so the loop only moves the reader and refreshes hotspots.
  let last = performance.now(), fpsFrames = 0, fpsSince = last;
  const frame = now => {
    const dt = Math.min(0.5, (now - last) / 1000);           // movement sub-steps keep long frames safe
    last = now;
    world.tick++;
    fpsFrames++;
    if (now - fpsSince >= 500) { world.fps = Math.round((fpsFrames * 1000) / (now - fpsSince)); fpsFrames = 0; fpsSince = now; }
    if (world.started) controls.update(dt);
    if (world.started && world.tick % 6 === 0 && controls.inputs !== inputsAtView) hotspots.update();
    renderer.render(scene3, cam);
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
    document.getElementById('hint').textContent = 'Move with the left thumb, look by dragging on the right. Look at something to see where the book says so.';
  }
  startBtn.textContent = 'Walk in';
  startBtn.disabled = false;
  world.phase = 'explore';
}
