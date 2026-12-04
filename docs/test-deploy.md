# Test deployment (free, from this machine)

Run the whole service on this computer and reach it from claude.ai and any phone through a free Cloudflare Quick Tunnel. For testing only: the address changes every time it starts, and it works only while this computer is on and the window is open.

What runs:

| Piece | Where |
| --- | --- |
| Postgres 16 | Docker (`docker-compose.yml`) |
| MCP server: connector at `/mcp`, worlds at `/worlds/<sceneId>/` | `node apps/mcp/server.ts`, port 3001 |
| Worker (builds and tests worlds, headless Chromium) | `node apps/worker/main.ts` |
| Public HTTPS address | `cloudflared tunnel --url http://localhost:3001` (Quick Tunnel, no account) |

The connector and the worlds share one port, so one tunnel covers both and world links open on phones. Responses are plain JSON (Quick Tunnels don't carry Server-Sent Events). Links in tool results use the tunnel's address, never localhost.

## One-time setup

1. **Docker Desktop**, running (the whale icon says "Engine running").
2. **cloudflared**: on this machine it's `vendor-downloads/cloudflared.exe` (Cloudflare's signed Windows build from https://github.com/cloudflare/cloudflared/releases; the folder isn't committed). Elsewhere: `winget install --id Cloudflare.cloudflared`, or put `cloudflared.exe` in `vendor-downloads/`, or set `CLOUDFLARED` to its full path.
3. **Node 22.18+** and `npm install` in the repo folder (already done on this machine), plus the asset catalogue: `npm run assets:pull` (already done; models live in `packages/assets/models/`).

## Start everything

In a terminal in the repo folder:

```sh
npm run test-deploy
```

It starts Postgres, runs the database migration, makes your test key the first time (kept in `out/test-deploy/key.txt` and reused after that), opens the tunnel, starts the MCP server and the worker, waits until the public address answers, and prints:

```
Ready. Paste this into claude.ai (Customize → Connectors → Add custom connector → Remote MCP server URL):

  https://<random-words>.trycloudflare.com/mcp?key=on_…

  Key:     on_…
  Worlds:  https://<random-words>.trycloudflare.com/worlds/<sceneId>/
```

Leave that window open while you test.

## Add the connector in claude.ai

1. Copy the whole connector URL from the terminal, including `?key=…`.
2. In claude.ai: **Customize → Connectors → Add custom connector**.
3. Name it (e.g. "Worlds"), paste the URL as the **Remote MCP server URL**, leave OAuth empty, and add it.
4. In a chat, open the tools menu and make sure the connector is on. Then ask for a world, e.g. "Make a conference room for 12 with a city view." Claude saves the brief, builds, tests and publishes, and replies with a world link you can open on your phone.

The key travels in the URL because claude.ai's connector form takes only a URL (no custom headers). The server still accepts `Authorization: Bearer <key>` from other clients. Anyone with the full URL can use your build quota (50 builds a day), so share it only with testers.

**After a restart** the tunnel has a new address: edit the connector in claude.ai and paste the new URL. Worlds published earlier stay stored, but their old links stop working; they open again at the new address (`…/worlds/<sceneId>/`).

## Stop everything

1. **Ctrl+C** in the `npm run test-deploy` window stops the tunnel, the MCP server and the worker.
2. `npm run test-deploy -- --stop` stops Postgres too (its data stays in the Docker volume for next time).

To wipe all test data (scenes, keys, usage): `docker compose down -v`, then delete `out/storage/` and `out/test-deploy/key.txt`.

## Logs and troubleshooting

- `out/test-deploy/mcp.log`, `worker.log`, `tunnel.log`.
- **"docker compose up failed"**: start Docker Desktop and wait for "Engine running".
- **"Port 3001 is already in use"** (or `mcp/server.ts exited (1)` with `EADDRINUSE` in `mcp.log`): an earlier run is still going. Close its window, or end its `node.exe` and `cloudflared.exe` in Task Manager, then start again.
- **"cloudflared not found"**: install it (above) or set `CLOUDFLARED`.
- **claude.ai can't connect / 401**: the URL is missing `?key=…`, or it's an old tunnel address.
- **A test takes a minute**: normal on this laptop (software rendering in headless Chromium). `test_world` answers "running" after 8 s and Claude asks again until it's done.

## Run by hand (without the script)

```sh
docker compose up -d --wait
npm run db:migrate
npm run key:add -- "tester"                          # prints a key once
cloudflared tunnel --url http://localhost:3001       # note the https://….trycloudflare.com address
PUBLIC_URL=https://<address>.trycloudflare.com npm run mcp      # PowerShell: $env:PUBLIC_URL="https://…"; npm run mcp
npm run worker
```
