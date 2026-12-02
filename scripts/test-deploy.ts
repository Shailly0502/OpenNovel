// npm run test-deploy: a free test deployment on this machine, reachable from claude.ai and phones.
//   1. Postgres 16 (docker compose) and the database migration
//   2. a test invite key (made once, kept in out/test-deploy/key.txt)
//   3. a Cloudflare Quick Tunnel to the local port (a random https://….trycloudflare.com address each run)
//   4. the MCP server (connector + worlds on one port, links built with the tunnel address) and the worker
// Then it prints the connector URL to paste into claude.ai. Ctrl+C stops the tunnel, server and worker;
// `npm run test-deploy -- --stop` also stops Postgres. Logs go to out/test-deploy/.
// docs/test-deploy.md has the full steps.
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, createWriteStream } from 'node:fs';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';

const REPO = resolve(import.meta.dirname, '..');
const OUT = join(REPO, 'out', 'test-deploy');
const PORT = Number(process.env.PORT ?? 3001);
mkdirSync(OUT, { recursive: true });

// ---- tools on this machine ----
function findExe(name: string, envVar: string, candidates: string[]): string {
  if (process.env[envVar]) return process.env[envVar]!;
  const onPath = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8' });
  if (onPath.status === 0 && onPath.stdout.trim()) return onPath.stdout.trim().split(/\r?\n/)[0];
  const found = candidates.find(p => existsSync(p));
  if (found) return found;
  throw new Error(`${name} not found. Install it (see docs/test-deploy.md) or set ${envVar} to its full path.`);
}
const LOCAL = process.env.LOCALAPPDATA ?? '', PF = process.env.ProgramFiles ?? 'C:\\Program Files', PF86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
const docker = () => findExe('docker', 'DOCKER', [join(LOCAL, 'Programs', 'DockerDesktop', 'resources', 'bin', 'docker.exe'), join(PF, 'Docker', 'Docker', 'resources', 'bin', 'docker.exe')]);
const cloudflared = () => findExe('cloudflared', 'CLOUDFLARED', [join(REPO, 'vendor-downloads', 'cloudflared.exe'), join(LOCAL, 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'), join(PF86, 'cloudflared', 'cloudflared.exe'), join(PF, 'cloudflared', 'cloudflared.exe')]);

function run(cmd: string, args: string[], what: string) {
  const r = spawnSync(cmd, args, { cwd: REPO, stdio: 'inherit' });
  if (r.status !== 0) throw new Error(`${what} failed (exit ${r.status})`);
}

if (process.argv.includes('--stop')) {
  run(docker(), ['compose', 'stop'], 'docker compose stop');
  console.log('Postgres stopped. (Tunnel, server and worker stop with Ctrl+C in the window that runs them.)');
  process.exit(0);
}

// ---- 1. Postgres ----
console.log('1/4 Postgres 16 (docker compose)…');
run(docker(), ['compose', 'up', '-d', '--wait'], 'docker compose up (is Docker Desktop running?)');
const { migrate } = await import('../db/migrate.ts');
await migrate();

// ---- 2. the test key ----
console.log('2/4 test key…');
const { db } = await import('../packages/storage/db.ts');
const { createKey } = await import('../apps/mcp/auth.ts');
const keyFile = join(OUT, 'key.txt');
let token = existsSync(keyFile) ? readFileSync(keyFile, 'utf8').trim() : '';
const known = token && (await db().query('SELECT 1 FROM keys WHERE key_hash = $1', [createHash('sha256').update(token).digest('hex')])).rowCount;
if (!known) {
  ({ token } = await createKey('test deploy', 50));
  writeFileSync(keyFile, token + '\n');
}
await db().end();

// The port must be free: an earlier run (or `npm run mcp`) still listening on it makes the new server exit at once.
const portFree = await new Promise<boolean>(ok => {
  const srv = net.createServer().once('error', () => ok(false)).once('listening', () => srv.close(() => ok(true)));
  srv.listen(PORT);
});
if (!portFree) {
  console.error(`Port ${PORT} is already in use, probably by an earlier test-deploy or \`npm run mcp\` still running.
Close that window (or stop its node.exe / cloudflared.exe in Task Manager), then run this again.`);
  process.exit(1);
}

// ---- 3. the tunnel ----
console.log('3/4 Cloudflare Quick Tunnel…');
const children: ChildProcess[] = [];
const logTo = (child: ChildProcess, file: string) => {
  const out = createWriteStream(join(OUT, file), { flags: 'w' });
  child.stdout?.pipe(out); child.stderr?.pipe(out);
};
// Quick Tunnels are free and account-less, and Cloudflare sometimes answers "429 too many requests" while
// handing one out: try a few times, waiting longer each time.
async function openTunnel(): Promise<{ proc: ChildProcess; url: string }> {
  for (let attempt = 1; ; attempt++) {
    const proc = spawn(cloudflared(), ['tunnel', '--no-autoupdate', '--url', `http://localhost:${PORT}`], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] });
    logTo(proc, 'tunnel.log');
    let seen = '';
    const url = await new Promise<string | null>(ok => {
      const timer = setTimeout(() => ok(null), 60_000);
      const scan = (chunk: Buffer) => {
        seen += chunk.toString();
        const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(seen);
        if (m) { clearTimeout(timer); ok(m[0]); }
      };
      proc.stdout!.on('data', scan);
      proc.stderr!.on('data', scan);
      proc.on('exit', () => { clearTimeout(timer); ok(null); });
    });
    if (url) return { proc, url };
    proc.kill();
    if (attempt >= 5) throw new Error('Cloudflare would not hand out a Quick Tunnel after 5 tries; see out/test-deploy/tunnel.log and try again in a few minutes.');
    const wait = 15 * attempt;
    console.log(`   the tunnel didn't start (${/429/.test(seen) ? 'Cloudflare says too many requests' : 'no address'}); trying again in ${wait} s…`);
    await new Promise(r => setTimeout(r, wait * 1000));
  }
}
const { proc: tunnel, url: publicUrl } = await openTunnel();
children.push(tunnel);

// ---- 4. server and worker ----
console.log('4/4 connector and worker…');
const env = { ...process.env, PORT: String(PORT), PUBLIC_URL: publicUrl };
for (const [script, log] of [['apps/mcp/server.ts', 'mcp.log'], ['apps/worker/main.ts', 'worker.log']] as const) {
  const child = spawn(process.execPath, [script], { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  logTo(child, log);
  child.on('exit', code => { if (!stopping) { console.error(`${script} exited (${code}); see out/test-deploy/${log}`); stop(1); } });
}

let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  console.log('\nStopping the tunnel, connector and worker… (Postgres keeps running: npm run test-deploy -- --stop)');
  for (const c of children) c.kill();
  setTimeout(() => process.exit(code), 1500);
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

// Wait until the public address answers. A new tunnel's name takes a few seconds to appear, and Windows caches a
// "no such name" answer for minutes if asked too early, so the probe asks Cloudflare's resolver (1.1.1.1) itself.
const resolver = new dns.Resolver();
resolver.setServers(['1.1.1.1', '1.0.0.1']);
const probe = (url: string) => new Promise<number>((ok, fail) => {
  const req = https.get(url, {
    timeout: 10_000,
    // newer Node asks for every address (`all`), older for one
    lookup: ((host: string, opts: { all?: boolean }, cb: (err: Error | null, address: unknown, family?: number) => void) => resolver.resolve4(host, (err, addrs) => {
      if (err) return cb(err, opts.all ? [] : '', 4);
      return opts.all ? cb(null, addrs.map(address => ({ address, family: 4 }))) : cb(null, addrs[0], 4);
    })) as never,
  }, res => { res.resume(); ok(res.statusCode ?? 0); });
  req.on('timeout', () => req.destroy(new Error('timed out')));
  req.on('error', fail);
});
let ready = false, lastError = '';
for (const until = Date.now() + 120_000; Date.now() < until && !stopping;) {
  try { const code = await probe(`${publicUrl}/`); if (code === 200) { ready = true; break; } lastError = `HTTP ${code}`; } catch (err) { lastError = (err as Error).message; }
  await new Promise(r => setTimeout(r, 3000));
}
if (stopping) await new Promise(() => {});      // a child died; stop() is exiting
if (!ready) console.warn(`
! ${publicUrl} didn't answer this machine's check within 2 minutes (${lastError}). It may still work from claude.ai; if not, Ctrl+C and run again. Logs: out/test-deploy/`);

console.log(`
${ready ? 'Ready.' : 'Running (unverified).'} Paste this into claude.ai (Customize → Connectors → Add custom connector → Remote MCP server URL):

  ${publicUrl}/mcp?key=${token}

  Key:     ${token}
  Worlds:  ${publicUrl}/worlds/<sceneId>/
  Logs:    out/test-deploy/

The address changes every time this starts; update the connector in claude.ai after a restart.
Leave this window open. Ctrl+C stops everything except Postgres.`);
