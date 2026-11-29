// Entry: loads scene.resolved.json and canon.json, boots the runtime.
import { boot } from './runtime/boot.js';

const [scene, canon] = await Promise.all([
  fetch('./scene.resolved.json').then(r => r.json()),
  fetch('./canon.json').then(r => r.json()),
]);

boot({ scene, canon, canvas: document.getElementById('view') }).catch(err => console.error('boot failed:', err?.stack ?? err));
