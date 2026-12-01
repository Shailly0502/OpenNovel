// npm run mcp: the remote MCP connector (Streamable HTTP) plus the world host.
//   http://localhost:3001/mcp            the connector; every request needs Authorization: Bearer <key>
//   http://localhost:3000/worlds/<id>/   the live link: progress until published, then the world
// In M3 the world host moves to R2 + CDN and the connector sits behind HTTPS on port 443.
import { readFile, stat } from 'node:fs/promises';
import { join, normalize, extname, sep } from 'node:path';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import pino from 'pino';
import { McpServer, createMcpHandler, hostHeaderValidationResponse } from '@modelcontextprotocol/server';
import { db, WORLDS_DIR } from '../../packages/storage/db.ts';
import { keyFor } from './auth.ts';
import { livePage } from './live-page.ts';
import type { ToolContext } from './tools/common.ts';
import { getGuide, findBook, openBook, findPassageTool, searchBookTool, researchSceneTool } from './tools/book-tools.ts';
import { saveCanon, listAssetsTool, searchAssetsTool, buildWorldTool, testWorldTool, publishWorldTool, getSceneTool } from './tools/scene-tools.ts';

const log = pino({ name: 'mcp' });
const MCP_PORT = Number(process.env.MCP_PORT ?? 3001);
const WORLDS_PORT = Number(process.env.WORLDS_PORT ?? 3000);
const WORLDS_URL = (process.env.PUBLIC_WORLDS_URL ?? `http://localhost:${WORLDS_PORT}`).replace(/\/$/, '');
// localhost plus any public host (a tunnel in M2, the real domain in M3)
const ALLOWED_HOSTS = ['localhost', '127.0.0.1', '[::1]', ...(process.env.ALLOWED_HOSTS ?? '').split(',').map(h => h.trim()).filter(Boolean)];
const INSTRUCTIONS = await readFile(join(import.meta.dirname, 'instructions.md'), 'utf8');

const TOOLS = [getGuide, findBook, openBook, findPassageTool, searchBookTool, researchSceneTool, saveCanon, listAssetsTool, searchAssetsTool, buildWorldTool, testWorldTool, publishWorldTool, getSceneTool];

// One McpServer per request, for the caller's key.
const handler = createMcpHandler(ctx => {
  const keyId = ctx.authInfo?.clientId;
  if (!keyId) throw new Error('no key');
  const server = new McpServer({ name: 'opennovel', version: '0.1.0' }, { instructions: INSTRUCTIONS });
  const toolCtx: ToolContext = { keyId, worldsUrl: WORLDS_URL };
  for (const register of TOOLS) register(server, toolCtx);
  return server;
}, { onerror: err => log.warn({ err: err.message }, 'mcp') });

const mcp = new Hono();
mcp.get('/', c => c.text('OpenNovel MCP connector. Endpoint: /mcp'));
mcp.all('/mcp', async c => {
  const badHost = hostHeaderValidationResponse(c.req.raw, ALLOWED_HOSTS);
  if (badHost) return badHost;
  const key = await keyFor(c.req.header('authorization'));
  if (!key) return c.json({ error: 'invalid or missing key: send Authorization: Bearer <your OpenNovel key>' }, 401, { 'WWW-Authenticate': 'Bearer' });
  const t0 = Date.now();
  const res = await handler.fetch(c.req.raw, { authInfo: { token: 'redacted', clientId: key.id, scopes: [] } });
  log.info({ key: key.id, ms: Date.now() - t0, status: res.status }, 'mcp request');
  return res;
});

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.glb': 'model/gltf-binary', '.png': 'image/png', '.md': 'text/markdown; charset=utf-8',
};

const worlds = new Hono();
worlds.get('/', c => c.text('OpenNovel worlds'));
worlds.get('/worlds/:id', c => c.redirect(`/worlds/${c.req.param('id')}/`));
worlds.get('/worlds/:id/*', async c => {
  const id = c.req.param('id');
  if (!/^scn_[a-z0-9]{5,}$/.test(id)) return c.notFound();
  const row = (await db().query('SELECT id, canon, status, rounds, last_test_passed, last_report, published_at FROM scenes WHERE id = $1', [id])).rows[0];
  if (!row) return c.notFound();
  const dir = join(WORLDS_DIR, id);
  const rest = decodeURIComponent(c.req.path.slice(`/worlds/${id}/`.length)) || 'index.html';
  // before publishing, only the progress page and the latest test screenshot are served
  if (!row.published_at) {
    if (rest === 'hero.png') return sendFile(c, join(dir, 'hero.png'));
    const failing = row.last_report ? Object.entries(row.last_report.checks as Record<string, { pass: boolean; detail: string }>).filter(([, x]) => !x.pass).map(([k, x]) => `${k}: ${x.detail}`) : [];
    let hasHero = false;
    try { hasHero = (await stat(join(dir, 'hero.png'))).isFile(); } catch { /* not tested yet */ }
    return c.html(livePage({ id, title: row.canon.scene.title, room: row.canon.room.name, status: row.status, rounds: row.rounds, lastPass: row.last_report ? row.last_test_passed : null, failing, hasHero }));
  }
  return sendFile(c, join(dir, rest));
});

async function sendFile(c: { body: (b: Uint8Array, s: 200, h: Record<string, string>) => Response; notFound: () => Response | Promise<Response> }, file: string) {
  const path = normalize(file);
  if (!path.startsWith(WORLDS_DIR + sep)) return c.notFound();
  try {
    return c.body(new Uint8Array(await readFile(path)), 200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
  } catch {
    return c.notFound();
  }
}

serve({ fetch: mcp.fetch, port: MCP_PORT }, () => log.info(`MCP connector on http://localhost:${MCP_PORT}/mcp`));
serve({ fetch: worlds.fetch, port: WORLDS_PORT }, () => log.info(`worlds on ${WORLDS_URL}/worlds/<sceneId>/`));
