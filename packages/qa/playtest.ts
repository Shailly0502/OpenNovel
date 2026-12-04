// test_world: our own headless playtest (Playwright + Chromium with SwiftShader).
//   1. Serve the world folder on a local port and open it at 1280×720.
//   2. Wait until phase leaves 'loading' (20 s timeout), click #start. AO stays off until step 6.
//   3. Record console errors, page errors and failed requests.
//   4. From spawn, hold W for 1.5 s, check the player moved more than 0.5 m, save walk.png.
//   5. runSelfTests().
//   6. Turn AO on; setView hero, orbit-1, orbit-2 and save a screenshot of each; getStats().
//   7. Write qa/report.json and verification.md; set the hero screenshot as hero.png.
//
// CLI:  node packages/qa/playtest.ts <world-dir>
//       node packages/qa/playtest.ts <world-dir> --inject float:<objectId>:<cm> --expect-fail grounded
//       node packages/qa/playtest.ts <world-dir> --inject remove:<objectId> --expect-fail brief.<item>
// --inject changes scene.resolved.json in flight (the folder on disk is untouched) and writes its report to
// qa-inject/ instead of qa/, so fault checks never overwrite the real result.
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { readFile, mkdir, writeFile, copyFile, stat } from 'node:fs/promises';
import { join, resolve, extname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPriority, setPriority, constants } from 'node:os';
import { chromium } from 'playwright';
import type { ResolvedScene } from '../schema/scene.ts';
import { Brief, briefChecks } from '../schema/brief.ts';
import { withMissingChecks, nextHint } from './selftests.ts';

export interface Check { pass: boolean; detail: string }
export interface Report {
  world: string;
  pass: boolean;
  startedAt: string;
  durationMs: number;
  checks: Record<string, Check>;
  stats: { fps: number; drawCalls: number; triangles: number } | null;
  screenshots: Record<string, string>;
  errors: { console: string[]; page: string[]; requests: string[] };
  injected: string[];
  timings: Record<string, number>;   // seconds per playtest step
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.glb': 'model/gltf-binary', '.png': 'image/png', '.md': 'text/markdown; charset=utf-8',
};

function serve(root: string): Promise<{ server: Server; url: string }> {
  const server = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
      const file = normalize(join(root, path === '/' ? 'index.html' : path));
      if (!file.startsWith(root + sep) && file !== root) { res.writeHead(403).end(); return; }
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  return new Promise(ok => server.listen(0, '127.0.0.1', () => {
    const addr = server.address();
    ok({ server, url: `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/` });
  }));
}

// Fault injection, to prove the checks catch real faults.
function inject(scene: ResolvedScene, specs: string[]): ResolvedScene {
  const s = structuredClone(scene);
  for (const spec of specs) {
    const [kind, id, amount] = spec.split(':');
    if (kind === 'float') {
      const lift = Number(amount ?? 14) / 100;
      const ids = new Set([id]);
      for (const o of s.objects) if (o.parent && ids.has(o.parent)) ids.add(o.id); // children rise with it
      const hit = s.objects.filter(o => ids.has(o.id));
      if (!hit.length) throw new Error(`--inject ${spec}: no object "${id}"`);
      for (const o of hit) o.position[1] += lift;
    } else if (kind === 'remove') {
      const before = s.objects.length;
      s.objects = s.objects.filter(o => o.id !== id && o.parent !== id);
      if (s.objects.length === before) throw new Error(`--inject ${spec}: no object "${id}"`);
    } else {
      throw new Error(`--inject ${spec}: use float:<id>:<cm> or remove:<id>`);
    }
  }
  return s;
}

export async function playtest(worldDir: string, opts: { inject?: string[] } = {}): Promise<Report> {
  const root = resolve(worldDir);
  await stat(join(root, 'index.html'));
  const injected = opts.inject ?? [];
  const qaDir = join(root, injected.length ? 'qa-inject' : 'qa');
  await mkdir(qaDir, { recursive: true });
  const t0 = Date.now();
  const checks: Record<string, Check> = {};
  const errors = { console: [] as string[], page: [] as string[], requests: [] as string[] };
  const screenshots: Record<string, string> = {};
  let stats: Report['stats'] = null;
  const timings: Record<string, number> = {};

  const { server, url } = await serve(root);
  // Chromium renders in software on every core: launch it at the lowest priority (its processes inherit it, the
  // renderers it starts later too), so this process, Postgres and the MCP server stay responsive during a test.
  const own = (() => { try { return getPriority(); } catch { return null; } })();
  try { setPriority(constants.priority.PRIORITY_LOW); } catch { /* not allowed: launch at our priority */ }
  const browser = await chromium.launch({
    args: ['--use-angle=swiftshader', '--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  }).finally(() => { if (own !== null) try { setPriority(own); } catch { /* stays low */ } });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.on('console', m => { if (m.type() === 'error') errors.console.push(m.text()); });
    page.on('pageerror', e => errors.page.push(e.message));
    page.on('requestfailed', r => errors.requests.push(`${r.url().replace(url, '')}: ${r.failure()?.errorText}`));
    page.on('response', r => { if (r.status() >= 400) errors.requests.push(`${r.url().replace(url, '')}: HTTP ${r.status()}`); });
    if (injected.length) {
      const scene = JSON.parse(await readFile(join(root, 'scene.resolved.json'), 'utf8')) as ResolvedScene;
      const body = JSON.stringify(inject(scene, injected));
      await page.route('**/scene.resolved.json', route => route.fulfill({ status: 200, contentType: 'application/json', body }));
    }

    let lap = Date.now();
    const mark = (step: string) => { timings[step] = +((Date.now() - lap) / 1000).toFixed(1); lap = Date.now(); };
    const frames = (n = 2) => page.evaluate(k => new Promise<void>(done => {
      const step = (i: number) => (i <= 0 ? done() : requestAnimationFrame(() => step(i - 1)));
      step(k);
    }), n);

    // 1-2. open and wait for loading to finish
    // checks run without ambient occlusion (several times faster under software rendering); step 6 turns it on
    await page.goto(`${url}?ao=0`, { waitUntil: 'domcontentloaded' });
    try {
      await page.waitForFunction(() => {
        const w = (window as unknown as { __world?: { getState(): { phase: string } } }).__world;
        return !!w && w.getState().phase !== 'loading';
      }, null, { timeout: 20000, polling: 100 });
      mark('load');
      checks.load = { pass: true, detail: `loaded in ${((Date.now() - t0) / 1000).toFixed(1)} s` };
    } catch {
      checks.load = { pass: false, detail: 'still loading after 20 s (a model failed to load or the runtime crashed; see errors)' };
    }

    if (checks.load.pass) {
      await page.click('#start');
      await frames(2);

      // 4. walk from spawn
      await page.evaluate(() => (window as any).__world.setView('spawn'));
      await frames(2);
      const p0 = await page.evaluate(() => (window as any).__world.getState().player) as { x: number; z: number };
      // hold W for 1.5 s and at least 3 frames: software rendering can take most of a second per frame
      await page.keyboard.down('KeyW');
      await Promise.all([page.waitForTimeout(1500), frames(3)]);
      await page.keyboard.up('KeyW');
      await frames(2);
      const p1 = await page.evaluate(() => (window as any).__world.getState().player) as { x: number; z: number };
      const moved = Math.hypot(p1.x - p0.x, p1.z - p0.z);
      checks.walk = { pass: moved > 0.5, detail: `holding W for 1.5 s from spawn moved the visitor ${moved.toFixed(2)} m (needs > 0.5 m)` };
      const walkFile = join(qaDir, 'walk.png');
      await page.screenshot({ path: walkFile });
      screenshots.walk = walkFile;
      mark('walk');

      // 5. self-tests (from the hero view, which is what visitors see first)
      await page.evaluate(() => (window as any).__world.setView('hero'));
      await frames(2);
      const self = await page.evaluate(() => (window as any).__world.runSelfTests()) as Record<string, Check>;
      Object.assign(checks, self);
      mark('selfTests');

      // 6. the screenshots show the real look, ambient occlusion included; stats are a whole AO frame
      await page.evaluate(() => (window as any).__world.setAO(true));
      const extraViews = await page.evaluate(() => ['floor-1', 'floor-2'].filter(v => (window as any).__world.views?.includes(v))) as string[];
      for (const view of ['hero', 'orbit-1', 'orbit-2', ...extraViews]) {
        await page.evaluate(v => (window as any).__world.setView(v), view);
        await frames(2);
        const file = join(qaDir, `${view}.png`);
        await page.screenshot({ path: file });
        screenshots[view] = file;
      }
      await page.evaluate(() => (window as any).__world.setView('hero'));
      await frames(2);
      stats = await page.evaluate(() => (window as any).__world.getStats());
      mark('screenshots');

      // 768 px hero for the agent (test_world returns this one)
      await page.setViewportSize({ width: 768, height: 432 });
      await frames(2);
      const small = join(qaDir, 'hero-768.png');
      await page.screenshot({ path: small });
      screenshots['hero-768'] = small;
      mark('hero768');
    }
  } finally {
    await browser.close();
    server.close();
  }

  // 3. errors seen from outside the page count too
  const outside = [...errors.console, ...errors.page, ...errors.requests];
  if (outside.length) {
    const prev = checks.noErrors;
    checks.noErrors = { pass: false, detail: [prev && !prev.pass ? prev.detail : '', ...outside.slice(0, 5)].filter(Boolean).join(' | ') };
  } else if (!checks.noErrors) {
    checks.noErrors = { pass: true, detail: 'no errors' };
  }

  const brief = Brief.parse(JSON.parse(await readFile(join(root, 'brief.json'), 'utf8')));
  const exterior = !!(JSON.parse(await readFile(join(root, 'scene.resolved.json'), 'utf8')) as ResolvedScene).exterior;
  const allChecks = withMissingChecks(checks, briefChecks(brief), exterior);
  const report: Report = {
    world: root,
    pass: Object.values(allChecks).every(c => c.pass),
    startedAt: new Date(t0).toISOString(),
    durationMs: Date.now() - t0,
    checks: allChecks,
    stats,
    screenshots: Object.fromEntries(Object.entries(screenshots).map(([k, v]) => [k, v.slice(root.length + 1).replaceAll('\\', '/')])),
    errors,
    injected,
    timings,
  };

  // 7. report, verification.md, hero.png
  await writeFile(join(qaDir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  if (!injected.length) {
    await writeFile(join(root, 'verification.md'), verificationMd(report));
    if (screenshots.hero) await copyFile(screenshots.hero, join(root, 'hero.png'));
  }
  return report;
}

export function verificationMd(r: Report): string {
  const rows = Object.entries(r.checks).map(([k, c]) => `| \`${k}\` | ${c.pass ? 'pass' : '**FAIL**'} | ${c.detail.replaceAll('|', '\\|')} |`);
  return [
    '# Verification',
    '',
    `Playtest ${r.startedAt} · ${(r.durationMs / 1000).toFixed(1)} s · **${r.pass ? 'PASS' : 'FAIL'}**`,
    '',
    '## Verified by the headless playtest',
    '',
    'Chromium with SwiftShader at 1280×720: the world loads, the visitor can walk, and the self-tests below ran inside the page.',
    '',
    '| Check | Result | Detail |',
    '| --- | --- | --- |',
    ...rows,
    '',
    r.stats ? `Stats from the hero view: ${r.stats.drawCalls} draw calls, ${r.stats.triangles} triangles, ${r.stats.fps} fps under SwiftShader (software rendering; not a phone measurement).` : 'No stats: the world did not finish loading.',
    '',
    `Screenshots: ${Object.values(r.screenshots).join(', ') || 'none'}.`,
    '',
    '## Not verified',
    '',
    '- Real phone performance. Budgets (draw calls, triangles) are a proxy; frame rate on an actual phone was not measured.',
    '- Whether the world feels right. Claude compares the hero screenshot with the brief in the chat; no one here judged it.',
    '- Touch controls. The playtest drives the keyboard only.',
    '',
  ].join('\n');
}

// What test_world says back to Claude: pass/fail, what failed, and what to do next.
export function reportText(r: Report): string {
  const failed = Object.entries(r.checks).filter(([, c]) => !c.pass);
  if (!failed.length) return `Test passed (${Object.keys(r.checks).length} checks).`;
  return [
    `Test failed (${failed.length} of ${Object.keys(r.checks).length} checks):`,
    ...failed.map(([k, c]) => `- ${k}: ${c.detail}. ${nextHint(k, c)}`),
  ].join('\n');
}

// ---- CLI ----
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dir = args.find((a, i) => !a.startsWith('--') && !['--inject', '--expect-fail'].includes(args[i - 1]));
  if (!dir) {
    console.error('usage: node packages/qa/playtest.ts <world-dir> [--inject float:<id>:<cm> | remove:<id>]... [--expect-fail <check>]...');
    process.exit(2);
  }
  const values = (flag: string) => args.flatMap((a, i) => (a === flag && args[i + 1] ? [args[i + 1]] : []));
  const report = await playtest(dir, { inject: values('--inject') });
  console.log(reportText(report));
  console.log(`\nReport: ${join(resolve(dir), report.injected.length ? 'qa-inject' : 'qa', 'report.json')}`);
  const expectFail = values('--expect-fail');
  if (expectFail.length) {
    const ok = expectFail.every(name => report.checks[name] && !report.checks[name].pass);
    console.log(ok ? `\nExpected failure confirmed: ${expectFail.join(', ')}` : `\nExpected ${expectFail.join(', ')} to FAIL, but: ${expectFail.map(n => `${n}=${report.checks[n] ? (report.checks[n].pass ? 'pass' : 'fail') : 'missing'}`).join(', ')}`);
    process.exit(ok ? 0 : 1);
  }
  process.exit(report.pass ? 0 : 1);
}
