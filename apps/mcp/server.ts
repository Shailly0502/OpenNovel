// npm run mcp: the remote MCP connector (Streamable HTTP) and the world host, on one port, so one tunnel or one
// hostname covers both.
//   <PUBLIC_URL>/mcp                 the connector; every request needs the invite key: the header
//                                    `Authorization: Bearer <key>`, or `?key=<key>` in the URL (claude.ai's custom
//                                    connector form takes a URL only)
//   <PUBLIC_URL>/worlds/<id>/        the live link: progress until published, then the world
// Responses are plain JSON, never Server-Sent Events: Cloudflare Quick Tunnels don't carry SSE, and every tool
// answers in one piece anyway (slow tools return `status: running` instead of streaming).
//
// Env: PORT (default 3001), PUBLIC_URL (the public address links are built with; default http://localhost:PORT),
//      ALLOWED_HOSTS (extra Host header values; PUBLIC_URL's host is always allowed).
import { readFile, stat } from 'node:fs/promises';
import { join, normalize, extname, sep } from 'node:path';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import pino from 'pino';
import {
  McpServer, createMcpHandler, hostHeaderValidationResponse, isLegacyRequest, WebStandardStreamableHTTPServerTransport,
} from '@modelcontextprotocol/server';
import type { AuthInfo } from '@modelcontextprotocol/server';
import { db, WORLDS_DIR } from '../../packages/storage/db.ts';
import { keyFor } from './auth.ts';
import { livePage } from './live-page.ts';
import type { ToolContext } from './tools/common.ts';
import { getGuide, saveBrief } from './tools/brief-tools.ts';
import { listAssetsTool, searchAssetsTool, buildWorldTool, testWorldTool, publishWorldTool, getSceneTool } from './tools/scene-tools.ts';

const log = pino({ name: 'mcp' });
const PORT = Number(process.env.PORT ?? process.env.MCP_PORT ?? 3001);
const PUBLIC_URL = (process.env.PUBLIC_URL ?? `http://localhost:${PORT}`).replace(/\/$/, '');
const ALLOWED_HOSTS = [
  'localhost', '127.0.0.1', '[::1]', new URL(PUBLIC_URL).hostname,
  ...(process.env.ALLOWED_HOSTS ?? '').split(',').map(h => h.trim()).filter(Boolean),
];
const INSTRUCTIONS = await readFile(join(import.meta.dirname, 'instructions.md'), 'utf8');

const TOOLS = [getGuide, saveBrief, listAssetsTool, searchAssetsTool, buildWorldTool, testWorldTool, publishWorldTool, getSceneTool];

// One McpServer per request, for the caller's key.
const makeServer = (keyId: string) => {
  const server = new McpServer({ name: 'openworld3d-world', version: '0.3.0' }, { instructions: INSTRUCTIONS });
  const toolCtx: ToolContext = { keyId, worldsUrl: PUBLIC_URL };
  for (const register of TOOLS) register(server, toolCtx);
  return server;
};
const onerror = (err: Error) => log.warn({ err: err.message }, 'mcp');
// current-protocol requests: always a single JSON body
const modern = createMcpHandler(ctx => {
  const keyId = ctx.authInfo?.clientId;
  if (!keyId) throw new Error('no key');
  return makeServer(keyId);
}, { legacy: 'reject', responseMode: 'json', onerror });
// 2025-era requests (what most clients send today): stateless, and JSON responses instead of an SSE stream
async function legacy(request: Request, parsedBody: unknown, authInfo: AuthInfo): Promise<Response> {
  const server = makeServer(authInfo.clientId);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request, { parsedBody, authInfo });
  } finally {
    // the JSON body is complete once handleRequest returns; nothing stays open between requests
    void transport.close().catch(() => {});
    void server.close().catch(() => {});
  }
}

// The invite key, from the Authorization header or the URL's ?key=.
function tokenOf(c: { req: { header: (n: string) => string | undefined; query: (n: string) => string | undefined } }): string | undefined {
  const auth = c.req.header('authorization');
  if (auth) return auth;
  const q = c.req.query('key');
  return q ? `Bearer ${q}` : undefined;
}

const app = new Hono();
app.get('/', c => c.text('OpenWorld3D: interactive 3D worlds from a description. Connector: /mcp   Worlds: /worlds/<sceneId>/'));

app.all('/mcp', async c => {
  const badHost = hostHeaderValidationResponse(c.req.raw, ALLOWED_HOSTS);
  if (badHost) return badHost;
  const key = await keyFor(tokenOf(c));
  if (!key) {
    return c.json({ error: 'invalid or missing key: add ?key=<your invite key> to the connector URL, or send Authorization: Bearer <key>' }, 401, { 'WWW-Authenticate': 'Bearer' });
  }
  const t0 = Date.now();
  const authInfo: AuthInfo = { token: 'redacted', clientId: key.id, scopes: [] };
  let res: Response;
  if (c.req.method === 'POST') {
    let body: unknown;
    try { body = await c.req.json(); } catch { return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400); }
    res = (await isLegacyRequest(c.req.raw, body)) ? await legacy(c.req.raw, body, authInfo) : await modern.fetch(c.req.raw, { authInfo, parsedBody: body });
  } else if (c.req.method === 'GET') {
    // no standalone event stream: everything comes back as JSON on the POST
    res = c.text('Method not allowed: this connector answers POST requests with JSON (no SSE stream).', 405, { Allow: 'POST' });
  } else if (c.req.method === 'DELETE') {
    res = c.body(null, 200);                     // stateless: there is no session to end
  } else {
    res = c.text('Method not allowed', 405, { Allow: 'POST' });
  }
  log.info({ key: key.id, ms: Date.now() - t0, status: res.status, method: c.req.method }, 'mcp request');
  return res;
});

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.glb': 'model/gltf-binary', '.png': 'image/png', '.md': 'text/markdown; charset=utf-8',
};

app.get('/worlds/:id', c => c.redirect(`/worlds/${c.req.param('id')}/`));
app.get('/worlds/:id/*', async c => {
  const id = c.req.param('id');
  if (!/^scn_[a-z0-9]{5,}$/.test(id)) return c.notFound();
  const row = (await db().query('SELECT id, brief, status, rounds, last_test_passed, last_report, published_at FROM scenes WHERE id = $1', [id])).rows[0];
  if (!row) return c.notFound();
  const dir = join(WORLDS_DIR, id);
  const rest = decodeURIComponent(c.req.path.slice(`/worlds/${id}/`.length)) || 'index.html';
  // before publishing, only the progress page and the latest test screenshot are served
  if (!row.published_at) {
    if (rest === 'hero.png') return sendFile(c, join(dir, 'hero.png'));
    const failing = row.last_report ? Object.entries(row.last_report.checks as Record<string, { pass: boolean; detail: string }>).filter(([, x]) => !x.pass).map(([k, x]) => `${k}: ${x.detail}`) : [];
    let hasHero = false;
    try { hasHero = (await stat(join(dir, 'hero.png'))).isFile(); } catch { /* not tested yet */ }
    return c.html(livePage({ id, title: row.brief.title, place: String(row.brief.place?.type ?? '').replaceAll('-', ' '), status: row.status, rounds: row.rounds, lastPass: row.last_report ? row.last_test_passed : null, failing, hasHero }));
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

serve({ fetch: app.fetch, port: PORT }, () => log.info(`connector ${PUBLIC_URL}/mcp · worlds ${PUBLIC_URL}/worlds/<sceneId>/ (listening on port ${PORT})`));
