// npm run gallery [-- --only <example-name>]
//
// Builds and tests every scene in examples/ (brief.json + scene.json each), then writes gallery/index.html: each
// scene's hero shot and an orbit view, the brief checklist to tick by eye, pass/fail for every self-test, and the
// missing-assets list (brief items shown with a stand-in). Each passing scene's resolved layout and results are saved as a snapshot in gallery/snapshots/,
// and the gallery flags any scene whose layout or results changed since the last run.
import { readdir, readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildWorld } from '../compiler/build.ts';
import { playtest } from './playtest.ts';
import type { Report } from './playtest.ts';
import type { ResolvedScene } from '../schema/scene.ts';
import { Brief } from '../schema/brief.ts';

const ROOT = resolve(import.meta.dirname, '..', '..');
const EXAMPLES = join(ROOT, 'examples');
const GALLERY = join(ROOT, 'gallery');
const SNAPSHOTS = join(GALLERY, 'snapshots');
const OUT = join(ROOT, 'out', 'gallery');

interface Snapshot {
  layout: Record<string, { position: number[]; rotationY: number }>;
  cameras: ResolvedScene['cameras'];
  results: Record<string, boolean>;
}

interface Entry {
  name: string;
  title: string;
  theme: string;
  checklist: string[];
  pass: boolean;
  buildErrors: string[];
  warnings: string[];
  checks: Report['checks'];
  missing: string[];
  layoutChanged: string[];
  resultsChanged: string[];
  firstRun: boolean;
  seconds: number;
}

// Brief items shown with a stand-in, so the catalogue grows where people ask.
function missingAssets(brief: Brief): string[] {
  return brief.items.filter(i => i.standIn).map(i => `${i.what}: shown with ${i.standIn}`);
}

// What to tick by eye against the hero shot and orbit view.
function checklist(brief: Brief): string[] {
  return [
    ...brief.items.map(i => `${i.what}${i.source === 'user' ? '' : ' (inferred)'}`),
    ...Object.entries(brief.counts).map(([k, n]) => `exactly ${n} ${k}`),
    `${brief.timeOfDay} light${brief.mood ? `, ${brief.mood}` : ''}`,
    ...(brief.outside && brief.outside !== 'none' ? [`${brief.outside} visible outside`] : []),
    ...(brief.heroShot ? [`hero: ${brief.heroShot.looking}`] : []),
  ];
}

function snapshotOf(resolved: ResolvedScene, report: Report): Snapshot {
  const layout: Snapshot['layout'] = {};
  for (const o of [...resolved.objects, ...resolved.animals]) layout[o.id] = { position: o.position, rotationY: o.rotationY };
  return { layout, cameras: resolved.cameras, results: Object.fromEntries(Object.entries(report.checks).map(([k, c]) => [k, c.pass])) };
}

function diff(prev: Snapshot, next: Snapshot) {
  const layoutChanged: string[] = [];
  const ids = new Set([...Object.keys(prev.layout), ...Object.keys(next.layout)]);
  for (const id of ids) {
    const a = prev.layout[id], b = next.layout[id];
    if (!a) layoutChanged.push(`${id} added`);
    else if (!b) layoutChanged.push(`${id} removed`);
    else if (a.position.some((v, i) => Math.abs(v - b.position[i]) > 0.005) || Math.abs(a.rotationY - b.rotationY) > 0.005) layoutChanged.push(`${id} moved`);
  }
  if (JSON.stringify(prev.cameras) !== JSON.stringify(next.cameras)) layoutChanged.push('cameras changed');
  const resultsChanged = [...new Set([...Object.keys(prev.results), ...Object.keys(next.results)])]
    .filter(k => prev.results[k] !== next.results[k])
    .map(k => `${k}: ${prev.results[k] === undefined ? 'new' : prev.results[k] ? 'pass' : 'fail'} → ${next.results[k] === undefined ? 'gone' : next.results[k] ? 'pass' : 'fail'}`);
  return { layoutChanged, resultsChanged };
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

function page(entries: Entry[], when: string): string {
  const passed = entries.filter(e => e.pass).length;
  const cards = entries.map(e => {
    const checks = Object.entries(e.checks).map(([k, c]) =>
      `<tr class="${c.pass ? 'ok' : 'bad'}"><td>${c.pass ? '✓' : '✗'}</td><td><code>${esc(k)}</code></td><td>${esc(c.detail)}</td></tr>`).join('');
    const flags = [
      e.firstRun ? '<span class="flag new">first run</span>' : '',
      e.layoutChanged.length ? `<span class="flag warn" title="${esc(e.layoutChanged.join('; '))}">layout changed (${e.layoutChanged.length})</span>` : '',
      e.resultsChanged.length ? `<span class="flag warn" title="${esc(e.resultsChanged.join('; '))}">results changed</span>` : '',
    ].join('');
    return `<article class="card ${e.pass ? 'pass' : 'fail'}">
  <header><h2>${esc(e.title)}</h2><span class="status">${e.pass ? 'PASS' : 'FAIL'}</span></header>
  <p class="meta">${esc(e.theme)} · <code>examples/${esc(e.name)}</code> · ${e.seconds.toFixed(0)} s ${flags}</p>
  ${existsSync(join(GALLERY, e.name, 'hero.png')) ? `<img src="${esc(e.name)}/hero.png" alt="Hero shot of ${esc(e.title)}" loading="lazy">` : '<div class="noimg">no hero shot</div>'}
  ${existsSync(join(GALLERY, e.name, 'orbit.png')) ? `<img class="orbit" src="${esc(e.name)}/orbit.png" alt="Orbit view of ${esc(e.title)}" loading="lazy">` : ''}
  <details open><summary>Brief checklist (tick by eye)</summary><ul class="check">${e.checklist.map(c => `<li><label><input type="checkbox"> ${esc(c)}</label></li>`).join('')}</ul></details>
  ${e.buildErrors.length ? `<div class="errors"><b>build_world failed</b><ul>${e.buildErrors.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
  ${e.resultsChanged.length ? `<p class="changed">Changed since last run: ${esc(e.resultsChanged.join('; '))}</p>` : ''}
  ${e.layoutChanged.length ? `<p class="changed">Layout: ${esc(e.layoutChanged.join('; '))}</p>` : ''}
  <details${e.pass ? '' : ' open'}><summary>Self-tests (${Object.values(e.checks).filter(c => c.pass).length}/${Object.keys(e.checks).length})</summary><table>${checks}</table></details>
  <details${e.missing.length ? ' open' : ''}><summary>Missing assets (${e.missing.length})</summary>${e.missing.length ? `<ul>${e.missing.map(m => `<li>${esc(m)}</li>`).join('')}</ul>` : '<p>None.</p>'}</details>
  ${e.warnings.length ? `<details><summary>Build warnings (${e.warnings.length})</summary><ul>${e.warnings.map(w => `<li>${esc(w)}</li>`).join('')}</ul></details>` : ''}
</article>`;
  }).join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>World gallery</title>
<style>
  :root { --bg: #f6f3ee; --fg: #1f1b16; --muted: #6b6258; --card: #fff; --line: #e3ddd3; --ok: #2f7d4a; --bad: #b3261e; --warn: #9a6700; }
  @media (prefers-color-scheme: dark) { :root { --bg: #15130f; --fg: #eee7dc; --muted: #a39887; --card: #1f1c17; --line: #36302a; --ok: #6cc28b; --bad: #f2867d; --warn: #e3b341; } }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 24px 16px 48px; background: var(--bg); color: var(--fg); font: 15px/1.5 system-ui, sans-serif; }
  main { max-width: 1100px; margin: 0 auto; }
  h1 { margin: 0 0 4px; font-size: 24px; } .sub { color: var(--muted); margin: 0 0 24px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 480px), 1fr)); gap: 16px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px; min-width: 0; }
  .card.fail { border-color: var(--bad); }
  .card header { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
  .card h2 { margin: 0; font-size: 17px; } .status { font-weight: 700; font-size: 13px; }
  .pass .status { color: var(--ok); } .fail .status { color: var(--bad); }
  .meta { color: var(--muted); font-size: 13px; margin: 2px 0 10px; }
  img { width: 100%; height: auto; border-radius: 8px; display: block; } img.orbit { margin-top: 8px; }
  ul.check { list-style: none; padding-left: 0; margin: 6px 0 0; }
  .noimg { aspect-ratio: 16/9; display: grid; place-items: center; background: var(--line); border-radius: 8px; color: var(--muted); }
  table { width: 100%; border-collapse: collapse; font-size: 13px; } td { border-top: 1px solid var(--line); padding: 4px 6px; vertical-align: top; }
  tr.ok td:first-child { color: var(--ok); } tr.bad td:first-child, tr.bad code { color: var(--bad); }
  details { margin-top: 10px; } summary { cursor: pointer; font-weight: 600; }
  .flag { display: inline-block; font-size: 11px; padding: 1px 7px; border-radius: 99px; margin-left: 4px; border: 1px solid currentColor; }
  .flag.warn, .changed { color: var(--warn); } .flag.new { color: var(--muted); }
  .errors { color: var(--bad); margin-top: 10px; } code { font-size: 12px; overflow-wrap: anywhere; }
</style></head>
<body><main>
<h1>World gallery</h1>
<p class="sub">${entries.length ? `${passed} of ${entries.length} scenes pass` : 'No gallery scenes yet: add examples/<name>/brief.json and scene.json'} · ${esc(when)}</p>
<div class="grid">
${cards}
</div>
</main></body></html>
`;
}

const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const names = [];
for (const d of (await readdir(EXAMPLES, { withFileTypes: true })).filter(d => d.isDirectory()).map(d => d.name).sort()) {
  if (only && d !== only) continue;
  if (existsSync(join(EXAMPLES, d, 'scene.json')) && existsSync(join(EXAMPLES, d, 'brief.json'))) names.push(d);
}
await mkdir(SNAPSHOTS, { recursive: true });

const entries: Entry[] = [];
for (const name of names) {
  const t0 = Date.now();
  process.stdout.write(`${name} … `);
  const scene = JSON.parse(await readFile(join(EXAMPLES, name, 'scene.json'), 'utf8'));
  const rawBrief = JSON.parse(await readFile(join(EXAMPLES, name, 'brief.json'), 'utf8'));
  const parsed = Brief.safeParse(rawBrief);
  const outDir = join(OUT, name);
  const built = await buildWorld({ scene, brief: rawBrief, outDir, seed: name });
  const entry: Entry = {
    name, title: parsed.success ? parsed.data.title : name, theme: parsed.success ? parsed.data.theme : '?', pass: false,
    checklist: parsed.success ? checklist(parsed.data) : [],
    buildErrors: built.ok ? [] : built.errors, warnings: built.warnings, checks: {}, missing: parsed.success ? missingAssets(parsed.data) : [],
    layoutChanged: [], resultsChanged: [], firstRun: false, seconds: 0,
  };
  if (built.ok) {
    const report = await playtest(outDir);
    entry.checks = report.checks;
    entry.pass = report.pass && !built.checks.some(c => !c.pass);
    for (const c of built.checks) if (!c.pass) entry.checks[`build.${c.name}`] = { pass: false, detail: c.detail };
    await mkdir(join(GALLERY, name), { recursive: true });
    if (existsSync(join(outDir, 'hero.png'))) await copyFile(join(outDir, 'hero.png'), join(GALLERY, name, 'hero.png'));
    // buildings show their cutaway overview (orbit-2), single rooms a corner view (orbit-1)
    const orbit = JSON.parse(await readFile(join(outDir, 'scene.resolved.json'), 'utf8')).cameras['orbit-2']?.cutaway ? 'orbit-2.png' : 'orbit-1.png';
    if (existsSync(join(outDir, 'qa', orbit))) await copyFile(join(outDir, 'qa', orbit), join(GALLERY, name, 'orbit.png'));
    const resolved = JSON.parse(await readFile(join(outDir, 'scene.resolved.json'), 'utf8')) as ResolvedScene;
    const snap = snapshotOf(resolved, report);
    const snapFile = join(SNAPSHOTS, `${name}.json`);
    if (existsSync(snapFile)) Object.assign(entry, diff(JSON.parse(await readFile(snapFile, 'utf8')) as Snapshot, snap));
    else entry.firstRun = true;
    if (entry.pass) await writeFile(snapFile, JSON.stringify(snap, null, 2) + '\n');
  }
  entry.seconds = (Date.now() - t0) / 1000;
  entries.push(entry);
  console.log(`${entry.pass ? 'PASS' : 'FAIL'} (${entry.seconds.toFixed(0)} s)${entry.layoutChanged.length ? ' layout changed' : ''}${entry.resultsChanged.length ? ' results changed' : ''}`);
  if (!entry.pass) {
    for (const e of entry.buildErrors) console.log(`    build: ${e}`);
    for (const [k, c] of Object.entries(entry.checks)) if (!c.pass) console.log(`    ${k}: ${c.detail}`);
  }
}

await writeFile(join(GALLERY, 'index.html'), page(entries, new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC'));
const failed = entries.filter(e => !e.pass).length;
console.log(`\n${entries.length - failed} of ${entries.length} scenes pass. Gallery: ${join(GALLERY, 'index.html')}`);
process.exit(failed ? 1 : 0);

