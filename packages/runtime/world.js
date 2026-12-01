// Entry: loads scene.resolved.json and brief.json, boots the runtime.
import { boot } from './runtime/boot.js';

const [scene, brief] = await Promise.all([
  fetch('./scene.resolved.json').then(r => r.json()),
  fetch('./brief.json').then(r => r.json()),
]);

boot({ scene, brief, canvas: document.getElementById('view') }).catch(err => console.error('boot failed:', err?.stack ?? err));
