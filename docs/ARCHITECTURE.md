# OpenNovel — Architecture

Nov 29, 2026 · @Ayush

## Overview

OpenNovel is a hosted Claude connector that turns one moment from a book into a small 3D room you can walk through, frozen in time. The user adds our connector URL to Claude once, then asks in plain words: "Show me the moment the King of Bohemia walks into Baker Street." Their Claude does the thinking; our service supplies the book, the building blocks and the tests, and hosts the finished world at a link anyone can open.

There's no LLM in our code and no API key to an AI provider. Our service is tools plus hosting.

This document is the source of truth for scope, tools and acceptance checks. It lives in the repo as `docs/ARCHITECTURE.md`; coding agents read it before starting any milestone.

**v1 scope**

| In v1 | Not in v1 (see the later list at the end) |
| --- | --- |
| A remote MCP connector for Claude (claude.ai, desktop, mobile) | ChatGPT app directory, a REST API for other front ends |
| The user's Claude does all reasoning | Our own AI loop |
| Public-domain books from Project Gutenberg | Uploads, PDFs, photos of pages |
| One indoor room per scene, 19th-century interiors | Outdoor scenes, other eras |
| The user picks the passage and can correct the canon in the chat | — |
| KayKit rigs frozen in a pose, CC0 low-poly props, one look | Cutouts, AI-generated models, style packs |
| Headless self-tests before a world is published | Trailer video, social image sizes |
| Worlds hosted on our CDN at a shareable link | Custom domains, embeds |
| Hybrid RAG: Claude only sees ranked snippets from the book, within hard size limits | Sending whole chapters or books to the model (never) |

**Rules**

- Every object comes from a passage or is marked `inferred`.
- A world is published only after `test_world` passes.
- Every tool returns fast and tells Claude exactly what to do next, because our instructions live in the tools, not in a skill file.
- Each user has a daily build quota, since builds use our servers.

## System overview

&#91;embedded content: v1 overview · Claude connector, no LLM in our code\]

Claude calls our tools over the connector; slow work (indexing, building, testing) goes through the queue to a worker. The finished world lives on the CDN at a link the user opens and shares.

## The connector

One remote MCP server at `https://mcp.<domain>/mcp` (Streamable HTTP over HTTPS on port 443; Claude connects from Anthropic's servers, so it must be public). The user adds it in Claude under Customize → Connectors → Add custom connector.

**Tools**

| Tool | Input | Returns | Typical time |
| --- | --- | --- | --- |
| `get_guide` | `{ topic: 'workflow' \| 'canon' \| 'room-layout' \| 'fixing-tests' }` | The handbook text for that step | instant |
| `find_book` | `{ query }` | Gutenberg matches: id, title, author | < 2 s |
| `open_book` | `{ gutenbergId }` | `ready`, or `indexing` with `retryAfterSeconds` the first time a book is requested | < 2 s (indexing runs in the background) |
| `find_passage` | `{ bookId, description }` | Up to 5 candidate passages with span, position and excerpt | < 2 s |
| `search_book` | `{ bookId, query, before?, after?, limit? }` | Up to 5 ranked snippets from hybrid search, with paragraph IDs | < 1 s |
| `research_scene` | `{ bookId, span, characters?, mode? }` | One compact fact sheet: the room, lights, props, and each character's appearance and clothing, already filtered by the story-position rules, deduplicated, with paragraph IDs, at most 2,500 tokens. Replaces 8–10 separate searches | < 3 s |
| `save_canon` | `{ bookId, canon }` | `sceneId`, the live link, or schema errors | < 1 s |
| `list_assets` | `{ category? }` | The whole catalogue, one compact line per model (name, category, real size, main aliases). No images. Claude plans the room from this menu in one call | < 1 s |
| `search_assets` | `{ query }` | Matching models by name, alias or tag (typo-tolerant); a preview image only when asked | < 1 s |
| `build_world` | `{ sceneId, scene }` | Layout warnings plus fast geometry checks (floating, overlapping, blocked paths) as text, so most problems get fixed before a test | 2–10 s |
| `test_world` | `{ sceneId, views? }` | Pass/fail report plus one hero screenshot (768 px wide) Claude can see; orbit views only when asked with views | 20–60 s (see timing below) |
| `publish_world` | `{ sceneId }` | `worldUrl` and `heroImageUrl`; refused unless the last test passed | < 5 s |
| `get_scene` | `{ sceneId }` | Where a scene stands: canon, last scene.json, last test report, and the next step. Lets a user resume in a new chat | < 1 s |

Times are targets to verify in M2, not measurements.

**Instructions live in the connector.** Without a skill file, guidance reaches Claude four ways:

1. The server's `instructions` field: a short summary of the workflow and the rules.
2. Tool descriptions: when to call each tool and what good input looks like.
3. `get_guide`: the full handbooks, fetched when Claude reaches that step.
4. Every result ends with a `next` hint, for example: "Test failed: lamp-02 floats 14 cm above table-01. Move it `on: table-01` and call `build_world` again."

**Sign-in.** v1 is invite-only: each user gets a personal key, added in the connector's request headers (`Authorization: Bearer <key>`). The key sets their daily build quota. Public sign-in with OAuth comes later.

## How a build runs in the chat

1. **Find the book.** `find_book` → `open_book`. A new book indexes in the background; Claude waits `retryAfterSeconds` and calls again. Popular books are already indexed.
2. **Pick the moment.** `find_passage` returns candidates; Claude shows them and **the user picks**. This is better than the fully automatic version: a wrong passage gets caught before anything is built.
3. **Research and write the canon.** `get_guide('canon')`, one `research_scene` call for a compact fact sheet, `search_book` only for gaps, then `save_canon`. Claude shows a short summary ("from the book: mask, blue cloak, pink letter; inferred: fire, wallpaper colour") and the user can correct it.
4. **Build.** `get_guide('room-layout')`, `list_assets`, then Claude writes `scene.json` and calls `build_world`.
5. **Test and fix.** `test_world` returns the report and the hero screenshot. On failure Claude follows the `next` hint, edits `scene.json` and rebuilds, up to 3 rounds.
6. **Publish.** `publish_world` returns the world link and hero image, and Claude replies with both.

A typical build should take roughly 10–20 tool calls; M2 measures the real number. The design keeps that low so builds fit inside a Claude Free plan's usage: research and basic geometry checks run in our code, and only one small screenshot goes back per test.

**The live link.** `save_canon` already returns the scene's link. Until the world is published, that page shows progress (canon saved, building, testing, round 2 of 3); after publishing, the same link is the walkable world. The user can open it on their phone while Claude works.

**Long steps.** `test_world` waits up to 45 s. If the test is still running it returns `status: running` with `retryAfterSeconds`; calling it again with the same `sceneId` returns the finished result. No tool call ever blocks longer than that.

**Resuming.** Everything about a scene is stored on our side. If a user runs out of usage mid-build or closes the chat, they can say "continue scene scn\_8f3k2" in a new chat; Claude calls `get_scene` and picks up at the next step.

**Permissions.** Claude may ask the user to approve each tool the first time. The connector marks the read-only tools (`find_*`, `search_*`, `get_guide`, `open_book`) as read-only so users can allow them once.

## Where the code and assets come from

All OpenNovel code is our own. We don't copy any OpenGame files; OpenGame was only a reference for a few ideas, which we implement ourselves.

| What | Source | Licence |
| --- | --- | --- |
| Our code: MCP server, tools, retrieval, canon, layout, world builder, 3D runtime, tests, guides | Written by us | Ours |
| `three.module.min.js`, `GLTFLoader.js`, `SkeletonUtils.js` | three.js r183 release | MIT |
| Rig bone lookup (Head, Spine, hands) | Our own small name-matching function for KayKit and Quaternius rigs | Ours |
| Model inspection for the catalogue | `@gltf-transform/core` (setup only) | MIT |
| Characters, furniture, props, animals | KayKit, Kenney, Quaternius | CC0 |
| Fireplace, paper sheet, mantel clock | Generated by our setup script | Ours (CC0) |

**Ideas borrowed from OpenGame** (no code): a test hook on `window` that a headless browser reads; a scripted playtest with screenshots; "ready only after tests pass"; `phase: 'loading'` and a disabled `#start` until models load.

## Book brain (hybrid RAG)

The whole book lives only on our server. Claude never receives the book or whole chapters, only ranked snippets that tools return, each with its paragraph ID. Retrieval is hybrid: keyword search finds exact names and objects, meaning-based search finds paraphrases ("a mess" finds "untidy, papers strewn everywhere"). No AI API is involved.

**Ingest** (first request for a book; later requests reuse it)

1. Gutendex: resolve the `gutenbergId` or title; download the EPUB once and keep the original in storage.
2. Parse with `jszip` + `fast-xml-parser`; strip Gutenberg's header and footer.
3. Paragraph IDs (`ch03.p0127`) and `position` (0.0 first paragraph → 1.0 last); \~400-token chunks of whole paragraphs.
4. Embed every chunk locally in the worker with `@huggingface/transformers` running `Xenova/bge-small-en-v1.5` (384-dim). Store text, full-text vector and embedding in Postgres.

```sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE TABLE books (id BIGINT PRIMARY KEY, title TEXT, author TEXT, indexed_at TIMESTAMPTZ);
CREATE TABLE paragraphs (book_id BIGINT REFERENCES books, id TEXT, chapter TEXT, position REAL, text TEXT,
                         PRIMARY KEY (book_id, id));
CREATE TABLE chunks (
  book_id BIGINT REFERENCES books, id TEXT, first_par TEXT, last_par TEXT, position REAL, text TEXT,
  tsv TSVECTOR GENERATED ALWAYS AS (to_tsvector('english', text)) STORED,
  embedding VECTOR(384),
  PRIMARY KEY (book_id, id)
);
CREATE INDEX chunks_tsv ON chunks USING GIN (tsv);
CREATE INDEX chunks_emb ON chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX chunks_pos ON chunks (book_id, position);
```

**Search** (`find_passage`, `search_book`, `research_scene`)

1. Embed the query with the same local model.
2. Run full-text (`websearch_to_tsquery` + `ts_rank_cd`) and vector similarity in parallel.
3. Merge with reciprocal rank fusion; apply story-position filters; remove overlapping chunks.

**Story-position rules** (in `research_scene` and the canon guide): search inside the scene first, then before it for appearance and the room; after it only for things that don't change (marked `fromLater`); never use later facts for things that change.

**Hard size limits** (enforced in code, not by prompts)

| Tool | Limit |
| --- | --- |
| `search_book` | Max 5 snippets, \~400 tokens each |
| `find_passage` | Max 5 candidates, excerpt ≤ 120 words each |
| `research_scene` | Total ≤ 2,500 tokens; facts first, each with its paragraph ID; lowest-ranked snippets trimmed to fit |
| Any tool | Never more than one chapter-equivalent of text |

**Retrieval test.** 20 hand-written questions about books 1661 and 1400 ("what does the King wear", "what's on Miss Havisham's table"); the right paragraph must be in the top 5. Scored for keyword-only and hybrid, recorded in the M2 results.

## Scene canon

The canon lists everything the room must contain, each fact with its source paragraphs. `save_canon` validates it with Zod and rejects any fact that has neither `sources` nor `inferred: true`.

**Workflow**

1. `find_passage` returns candidate passages; Claude shows them and the user picks one.
2. Claude searches (rules above) for: who is present, the room, time of day, light sources, key props, and each character's appearance, clothing and pose.
3. Gaps are filled from period knowledge and marked `inferred` with a reason.
4. `save_canon` validates and stores it; Claude shows the user a short summary and applies any corrections before building.

**Schema**

```json
{
  "scene":   { "book": "gutenberg-1661", "title": "The masked visitor",
               "span": ["ch01.p0021", "ch01.p0058"], "position": 0.012 },
  "room":    { "name": "221B Baker Street, sitting room", "timeOfDay": "night",
               "facts": [{ "fact": "windows look onto the street", "sources": ["ch01.p0011"] }] },
  "lights":  [{ "kind": "gaslight", "sources": ["ch01.p0011"] },
              { "kind": "fire", "inferred": true, "why": "March night, sitting room" }],
  "characters": [{
    "id": "king", "name": "The King of Bohemia",
    "facts": [{ "fact": "very tall", "sources": ["ch01.p0040"] },
              { "fact": "blue cloak lined with flame-coloured silk", "sources": ["ch01.p0040"] },
              { "fact": "black vizard mask", "sources": ["ch01.p0041"] }],
    "pose": "standing just inside the door",
    "ageGroup": "adult",
    "mustShow": ["mask", "cloak"]
  }],
  "props":   [{ "id": "letter", "name": "letter on thick pink paper", "sources": ["ch01.p0024"], "key": true }],
  "heroShot": { "from": "behind Watson's chair", "looking": "at the door" }
}
```

Paragraph IDs show the format only. Every `key` prop and every `mustShow` item becomes a self-test in the world.

**Age groups.** Every canon character has an `ageGroup`: `child`, `teen` or `adult` (default). The same field goes on the character in `scene.json`; `build_world` warns if the two disagree and checks the height (see Characters).

**Fact sources.** Every fact has one of three origins: `sources` (paragraph IDs from an indexed book), `inferred: true` with a reason, or `source: "reader"` for facts the user supplies from memory or corrects in the chat. Stand-in models are recorded as inferred, for example "harpsichord shown with piano model".

## World compiler and runtime

The agent writes `scene.json`; `build_world` resolves it into a self-contained world folder. The runtime is a fixed set of ES modules copied into every world, so worlds differ only in data. No bundler, no CDN.

**Scene graph** (`scene.json`)

```json
{
  "room": { "size": [8, 3.4, 6.5], "walls": "wallpaper-dark-green", "floor": "boards",
            "openings": [{ "wall": "north", "kind": "window", "count": 2 }, { "wall": "south", "kind": "door" }] },
  "objects": [
    { "id": "fireplace", "asset": "fireplace", "against": "east" },
    { "id": "armchair-holmes", "asset": "armchair", "leftOf": "fireplace", "facing": "center" },
    { "id": "table", "asset": "side-table", "near": "armchair-holmes" },
    { "id": "letter", "asset": "paper-sheet", "tint": "#f2c4c9", "on": "table", "canonRef": "props.letter" }
  ],
  "characters": [{ "id": "king", "body": "knight", "clip": "Idle", "t": 0.4, "scale": 1.12,
                   "tints": { "cloak": "#1f2a5a" }, "accessories": ["mask", "cloak"],
                   "at": "door", "facing": "armchair-holmes", "canonRef": "characters.king" },
                 { "id": "nana", "body": "dog", "clip": "Idle", "scale": 1.4, "tints": { "body": "#1e1c1a" },
                   "at": "center", "facing": "door", "canonRef": "characters.nana" }],
  "lights": { "preset": "gaslit-night", "sources": [{ "kind": "gas-lamp", "against": "west" }, { "kind": "fire", "in": "fireplace" }] },
  "hero": { "behind": "armchair-watson", "lookAt": "door", "fov": 50 }
}
```

**`build_world` steps** (`packages/compiler/`)

1. Validate `scene.json` (Zod). Unknown asset names fail with the closest catalogue matches.
2. `layout.ts`: resolve `against`, `leftOf`/`rightOf`, `near`, `on`, `facing` into positions from each asset's bounding box; nudge overlaps apart. Deterministic, so the same input always gives the same room.
3. `cameras.ts`: compute the spawn, hero, two orbit views and one walk view. The hero camera is chosen from candidate spots at eye height (1.6 m): spots with anything within 1.5 m, or a character in the near third of the view, are dropped; the rest are scored on the brief (`behind` an object or `from` a landmark), on characters in frame facing the camera (a back costs more the nearer it is), and on canon key items being in frame. A spot where a character's back is the closest thing in view is rejected.
4. Write the world folder: runtime modules, `scene.resolved.json`, `canon.json`, and copies of the models it uses.

**World folder** (built on the worker's disk, then uploaded to object storage as `worlds/<sceneId>/` and served from the CDN)

```text
index.html            canvas, #start (disabled while loading), caption
world.js              entry: loads scene.resolved.json, boots the runtime
scene.resolved.json   canon.json
runtime/
  boot.js             renderer, frame loop, tick counter, phase 'loading' -> 'explore'
  room.js             procedural walls, floor, ceiling, windows, door
  props.js            places catalogue models from resolved transforms
  characters.js       freezes rigs, applies tints, attaches accessories
  lighting.js         presets: gaslit-night, candlelit, overcast-day; each adds a soft fill from the hero
                      camera's side and a gentle light in front of every character's face
  controls.js         pointer-lock WASD + mouse look; touch joystick + drag look
  collision.js        2D occupancy grid from object footprints; slide along walls
  views.js            named cameras for screenshots
  hotspots.js         look-at outline (a thin warm rim on the thing itself) + citation card for objects with canonRef
  selftests.js        checks listed under Verification
  hook.js             window.__world
vendor/               three.module.min.js, GLTFLoader.js, SkeletonUtils.js
models/               only the .glb files this scene uses
verification.md       written from the latest playtest report
```

**Test hook**

```js
window.__world = Object.freeze({
  getState: () => ({ phase: world.phase, tick: world.tick,
                     player: { x: cam.position.x, z: cam.position.z }, view: world.view }),
  getStats: () => ({ fps: world.fps, drawCalls: renderer.info.render.calls,
                     triangles: renderer.info.render.triangles }),
  setView: (name) => views.set(name),      // 'hero' | 'orbit-1' | 'orbit-2' | 'walk' | 'spawn'
  start: () => world.start(),
  runSelfTests: () => selfTests.run(world), // { checkName: { pass, detail } }
});
```

**Asset catalogue** (`packages/assets/catalog.json`). About 40 furniture and prop models for 19th-century interiors, plus characters and animals. Each entry has name, category, aliases, tags, real-world size in metres, licence and source URL. Example: `desk` has aliases "writing desk, worktable, workbench, drafting table, bureau".

`npm run assets:pull` builds it once; the results are stored in our own asset storage so it never has to run on workers or in Docker builds:

| Source | How it's pulled |
| --- | --- |
| Kenney Furniture Kit (CC0) | Downloaded manually once into `vendor-downloads/` (gitignored), because the site's link can't be scripted; `assets:pull` unpacks it and prints the kenney.nl link if the zip is missing |
| Quaternius furniture (CC0) | OBJ converted to GLB with `obj2gltf` (setup only). The pack ships grey, so colours come from `packages/assets/palettes/quaternius.json`, mapped by material name; unknown material names fail the pull |
| KayKit Adventurers (CC0) | Rigged character bodies, downloaded directly |
| Quaternius animated animals (CC0) | Three OpenGameArt packs: Farm Animals (ships `License.txt`), Animal Pack Vol.2 and the 5-animal pack (CC0 declared on their OpenGameArt pages, recorded as the licence evidence). FBX only, so converted with `fbx2gltf` (setup only); animals without colours get them from `packages/assets/palettes/quaternius-animals.json`. Dog, pug, cat, wolf, fox, bird, eagle, horse, cow, pig, sheep |
| Generated by us | Fireplace (with an opening for the fire), paper sheet, mantel clock, written with `@gltf-transform/core` (setup only) |

Every model is checked after the pull: it has materials and colours (no "everything is the same grey"), and it's normalised to real size with its pivot at the bottom centre. Material names are kept so `tints` in `scene.json` can recolour them per scene.

**Real-world scale.** Characters 1.70–1.80 m tall before any scene scale; armchair \~0.9 m, sofa \~0.85 × 2.0 m, fireplace \~1.2 m, side table \~0.6 m. Default sitting room 8 × 6.5 m with a 3.4 m ceiling; layout keeps 1.0 m clear around the walking path and 0.6 m between pieces, and warns if furniture covers more than 35% of the floor.

**When an asset is missing**

1. Unknown name in `scene.json`: `build_world` refuses and suggests the closest names. Nothing is guessed.
2. Object not in the catalogue: Claude uses a stand-in from the same category, a simple placeholder shape for small important props, or leaves minor items out. Stand-ins and omissions are recorded in the canon as inferred.
3. A `key` or `mustShow` item can't be silently dropped: the canon self-test fails until it's shown or the user agrees.
4. Every stand-in, placeholder and omission is logged to a `missing_assets` table, so the catalogue grows where readers ask.

## Characters and animals

Every character and animal is a rigged model, sampled at one frame of one animation clip and never updated again. People aren't individual models: a few generic bodies are dressed per character with colours, height and accessories, so any human in any book can be made.

```js
import * as THREE from '../vendor/three.module.min.js';
import { clone } from '../vendor/SkeletonUtils.js';

export function freezeRig(gltf, { clip = 'Idle', t = 0.4 }) {
  const body = clone(gltf.scene);                     // own skeleton per character
  const mixer = new THREE.AnimationMixer(body);
  const anim = THREE.AnimationClip.findByName(gltf.animations, clip);
  mixer.clipAction(anim).play();
  mixer.setTime(t * anim.duration);                   // sample one frame
  body.updateMatrixWorld(true);                       // never update the mixer again
  return body;
}
```

**Adult proportions.** KayKit bodies are chibi-style (head about a third of body height), which reads as babies. Two options were compared in M1 on the same 221B hero shot:

1. **KayKit with bone scaling (chosen):** after posing, Head bone scaled to 0.6; spine and leg bones lengthened 1.2; shoulders and upper arms 0.9; then re-normalised to 1.70–1.80 m. Values live in a per-body `proportions` preset in `catalog.json`. Head ratio ≈ 0.32, so the `headRatio` self-test is a guard at 0.36 rather than an adult target.
2. A CC0 pack with adult proportions (the Quaternius Universal Animation Library mannequin, ≈ 0.16): rejected because the faceless mannequins look like droids.

Either way, characters are scaled non-uniformly for a slimmer build (width and depth 0.85, height 1.0), and `scale` in `scene.json` is an extra multiplier ("very tall" = 1.08).

**Children and teens.** `ageGroup` picks the base height and proportions from the body's catalogue entry: adult 1.75 m with the adult preset, teen 1.6 m with the adult preset, child 1.25 m with a lighter child preset (head 0.75, about 0.8; spine and legs ×1.1, since a child's head is relatively bigger). Heights in the world must stay inside the group: child 1.00–1.45 m, teen 1.45–1.75 m, adult 1.55–1.95 m; `build_world` refuses a `scale` that leaves the range and says which range works.

**Readable in dim rooms.** Dark tints (clothes, coats, cloaks, a black dog) are lifted to a minimum perceptual lightness (`tintFloor` in the body's catalogue entry: 0.25 for people, 0.2 for animals); a mask the canon calls black stays black.

**Matching the canon**

- **Body:** chosen by build from the available bodies.
- **Pose:** a clip and a time (`Idle`, `Cheer`, `Block` held mid-motion give standing, arms-up and gesturing poses).
- **Colours:** named materials tinted to the canon's clothing.
- **Accessories:** procedural meshes attached to bones (mask, hat, cloak, coat, cane, book, letter, glasses), found with our own bone-name lookup. The frock `coat` adds the flared skirt from waist to knees; the tinted body and arms are its bodice and sleeves.
- **Clothing from the canon must show:** `build_world` warns when a character's canon mentions clothing (coat, cloak, mask, hat, glasses, cane) that isn't on the figure, ignoring things carried ("carries a hat in his hand").
- **Unusual characters:** a giant is a bigger body; a ghost is a pale, semi-transparent one (`"ghost": true` on the character). Anything else is noted as not shown.

**Animals.** Quaternius animals use the same `freezeRig`, `scale` and `tints`, so one dog model can be a small terrier or a huge black hound. They go in the `characters` list of `scene.json` with `"body": "dog"` and the same relations (`at`, `near`, `facing`); a clip can be named short (`"Idle"` finds `"DogArmature|Idle"`). The catalogue's `animal` category has aliases (dog: hound, terrier, mastiff, spaniel; horse: mare, stallion, pony, cab horse; bird: crow, raven, parrot) and each animal's real size. `scale` stays within 0.7–1.3 of that size unless a canon fact for the animal says it's big or small ("a very large dog"), which `animalSize` then allows.

## Verification

`test_world` is our own headless playtest (`packages/qa/playtest.ts`, Playwright + Chromium with SwiftShader). It returns one pass/fail report; the agent fixes `scene.json` and rebuilds on failure, up to 3 rounds, then tells the user what still fails.

**What `test_world` does**

1. Serves the world folder on a local port and opens it at 1280×720.
2. Waits until `phase` leaves `'loading'` (20 s timeout), clicks `#start`.
3. Records console errors, page errors and failed requests.
4. Calls `setView` for `hero`, `orbit-1`, `orbit-2` and saves a screenshot of each.
5. From `spawn`, holds W for 1.5 s, checks the player moved more than 0.5 m, saves `walk.png`.
6. Runs `runSelfTests()` and reads `getStats()`.
7. Writes `qa/report.json` and `verification.md`; sets the hero screenshot as `hero.png`.

**Self-tests**

| Check | How | Fails when |
| --- | --- | --- |
| `canon.<item>` | Each `key` prop and `mustShow` accessory exists and a raycast from the hero camera hits it | Something the book requires is missing or hidden |
| `grounded` | A ray down from each object's base finds a surface within 2 cm | Anything floats or sinks |
| `noOverlap` | Solid objects' boxes overlap less than 2 cm; nothing pokes through walls | Furniture clips into furniture or walls |
| `walkable` | Flood fill on the collision grid from spawn reaches the door and every character | The reader is boxed in |
| `floorSpace` | Furniture footprint ≤ 35% of floor area | The room feels cramped |
| `characterHeight` | Every person inside their age group's range in the world: child 1.00–1.45 m, teen 1.45–1.75 m, adult 1.55–1.95 m | Characters are giants or toys |
| `headRatio` | Head height (vertices the Head bone drives) ÷ total height ≤ 0.36 for teens and adults, ≤ 0.42 for children: a guard against toddler proportions (raw KayKit ≈ 0.48; adult preset ≈ 0.32; child preset ≈ 0.38–0.42) | Characters look like babies |
| `animalSize` | Each animal within ±30% of its catalogue size, unless the canon says otherwise | A dog the size of a horse by accident |
| `heroClearance` | No character or furniture within 1.5 m of the hero camera; FOV 60 | The hero shot is the back of someone's head |
| `heroFacing` | Of the characters and furniture in the hero shot, the closest is not a character's back | The reader sees a back instead of a face |
| `heroBrightness` | The hero shot as rendered: mean luminance 0.08–0.80, and each character's silhouette (masked) at least 0.10 | The scene is too dark to read, or a character is a black shape |
| `budgets` | Draw calls < 100, triangles < 300k | Too heavy for phones |
| `noErrors` | No console or page errors, no failed model loads | Anything broken |

The agent also looks at the three screenshots against the canon (is it the right room, is it too empty, is the lighting right) before calling the world done. Real phone performance and whether a reader feels the scene is right stay unverified, and `verification.md` says so.

**Test gallery.** `npm run gallery` builds and tests every scene in `examples/`, then writes `gallery/index.html`: each scene's hero screenshot, pass/fail for every self-test, and the missing-assets list. Each passing scene's resolved layout is saved as a snapshot, and the gallery flags any scene whose layout or results changed since the last run. Starting set: 221B, Miss Havisham's room (Great Expectations), Scrooge's chambers with Marley's ghost (A Christmas Carol), Harker's dinner with the Count (Dracula), the Bennets' drawing room (Pride and Prejudice), the red-room (Jane Eyre), and the Darling nursery with Nana the dog (Peter Pan).

## Infrastructure, repo and stack

Three moving parts: one Postgres (data and job queue), one storage bucket behind a CDN, and one Docker image that runs as either the MCP server or a worker. No AI provider.

**Deployment**

| Piece | What it runs | v1 size |
| --- | --- | --- |
| MCP server | Hono on Node: the `/mcp` endpoint, key checks, quotas, the live progress pages | 1 small instance |
| Worker | Same image with Chromium; runs book indexing, `build_world` and `test_world` jobs from the queue | 1–2 instances, 4 vCPU / 8 GB each (headless 3D rendering is CPU-heavy) |
| Postgres 16 (managed) | Books, chunks, scenes, keys, usage, and the job queue (`pg-boss`) | Smallest managed tier |
| Object storage + CDN | Cloudflare R2, public at `worlds.<domain>` | Pay per GB stored |

Slow tools (`open_book` on a new book, `build_world`, `test_world`) put a job on the queue and wait for it within their time limit, so the MCP server stays responsive while workers do the heavy lifting.

**Repo**

```text
opennovel/
├─ apps/
│  ├─ mcp/        server.ts, tools/*.ts, instructions.md, auth.ts, quota.ts, live-page.ts
│  └─ worker/     main.ts, jobs/index-book.ts, jobs/build.ts, jobs/test.ts
├─ packages/
│  ├─ schema/     canon.ts, scene.ts (Zod)
│  ├─ library/    gutendex.ts, epub.ts, normalize.ts, embed.ts, search.ts (hybrid, Postgres)
│  ├─ assets/     catalog.json, palettes/, pull.ts, generate.ts, inspect.ts, search.ts
│  ├─ compiler/   layout.ts, cameras.ts, build.ts
│  ├─ runtime/    browser modules + vendor/ (three.js) copied into every world
│  ├─ qa/         playtest.ts, selftests.ts, gallery.ts
│  └─ storage/    r2.ts
├─ guides/        workflow.md, canon.md, room-layout.md, fixing-tests.md (served by get_guide)
├─ db/migrations/
├─ examples/      public-domain test scenes (scene.json + canon.json each)
├─ private-examples/   gitignored; copyrighted test scenes, never published
├─ vendor-downloads/   gitignored; the manually downloaded Kenney zip
├─ gallery/       generated test gallery
├─ docs/          ARCHITECTURE.md (this document), m2-results.md
├─ docker-compose.yml   local Postgres 16 with pgvector
└─ Dockerfile     FROM mcr.microsoft.com/playwright; CMD mcp | worker
```

**Stack** (latest versions on npm, 2026-11-29)

| Area | Choice | Version |
| --- | --- | --- |
| Runtime | Node.js, TypeScript (strip-types) | ≥ 22.18, TS 5.9 |
| MCP | `@modelcontextprotocol/server`, Streamable HTTP | 2.4.0 |
| HTTP | `hono` + `@hono/node-server` | 4.13.23, 2.1.11 |
| Validation | `zod` | 4.6.7 |
| Database | PostgreSQL + `pg`, with `pgvector` and `pg_trgm` extensions | 16, 8.23.1 |
| Embeddings (local, no API) | `@huggingface/transformers` with `Xenova/bge-small-en-v1.5` | 4.3.2 |
| Job queue | `pg-boss` | 12.40.0 |
| Storage | Cloudflare R2 via `@aws-sdk/client-s3` | 3.1179.0 |
| EPUB | `jszip`, `fast-xml-parser` | 3.10.2, 5.12.1 |
| 3D runtime | three.js r183 (vendored ES modules) | 0.183.2 |
| Headless tests | `playwright` + Chromium | 1.65.1 |
| Logs | `pino` | 10.4.0 |
| Setup only: OBJ → GLB | `obj2gltf` | latest at setup |
| Setup only: write and inspect GLB | `@gltf-transform/core` | latest at setup |
| Setup only: FBX → GLB (animals) | `fbx2gltf` (FBX2glTF, BSD-3) | 0.9.7 |
| Assets | KayKit, Kenney, Quaternius (incl. animals) | CC0 |

## What it costs to run

The AI cost is gone: each user's own Claude plan pays for the thinking. We pay only for machines and storage.

| Paid part | Grows with | Cap in v1 |
| --- | --- | --- |
| Worker machines (Chromium builds and tests, book indexing) | Builds per hour | 1–2 workers; jobs queue when busy; daily build quota per user |
| MCP server instance | Fixed | One small instance |
| Managed Postgres | Books indexed, scenes stored | Smallest tier |
| R2 storage for worlds | Worlds kept | A world is a few MB; R2 doesn't charge for downloads |
| Domain and TLS | Fixed | One domain |

Still free: Gutendex and Gutenberg downloads (each book fetched once), CC0 assets, three.js and every library.

**What users need:** a Claude plan with custom connectors. All plans have them; Free allows one custom connector. Each build uses some of the user's Claude usage, and the screenshots `test_world` returns count toward it.

**Who pays us in v1:** nobody. Invite-only keys with a daily build quota while we measure server cost per scene.

## Licences and copyright

- All code is ours; the libraries we use are MIT or similar permissive licences.
- Every model is CC0 (KayKit, Kenney, Quaternius) or generated by us. `catalog.json` records source and licence for each anyway.
- The service only indexes public-domain books from Project Gutenberg. The repo, examples and published worlds never contain copyrighted text.
- Copyrighted books (for example Harry Potter) may be used only for private local tests: hand-written scenes in `private-examples/` (gitignored), facts paraphrased from memory with `source: "reader"`, no quoted text, never published, never in demos or marketing.
- Not legal advice; get a lawyer before anything commercial involving copyrighted books.

## Build plan

Four milestones, riskiest first. Each ends with checks that must pass.

**M1 — one hand-made world, locally**

Runtime, compiler and playtest with a hand-written `scene.json` for 221B. No server, no Claude.

- [ ] `npm run assets:pull` produces the full catalogue: Kenney (manual zip), Quaternius (converted and coloured), KayKit, Quaternius animals, and the generated fireplace, paper sheet and mantel clock. Every model passes the colour and real-size checks.
- [ ] `build_world` turns `examples/221b-masked-visitor/scene.json` into a world folder that opens from a plain static server and walks on desktop and phone.
- [ ] `test_world` passes every self-test, including `characterHeight`, `headRatio`, `heroClearance` and `floorSpace`.
- [ ] Proportions decided: KayKit with bone scaling vs a CC0 adult-proportion pack, chosen from side-by-side hero shots.
- [ ] A floating lamp makes `grounded` fail; a missing letter makes `canon.props.letter` fail.
- [ ] `npm run gallery` builds and tests every example scene, including one with an animal.
- [ ] Five people shown `hero.png` say they'd want to walk in.

**M2 — the connector, running locally**

- [ ] Local Postgres 16 with pgvector via `docker compose`; `npm run mcp` and `npm run worker` run as two processes sharing the `pg-boss` queue.
- [ ] `npm run book:add -- 1661` and `-- 1400` index both books with embeddings. Retrieval test: the right paragraph is in the top 5 for at least 18 of 20 questions with hybrid search (target); keyword-only score recorded for comparison.
- [ ] All 13 tools served from the local MCP server, with the size limits enforced in code.
- [ ] Connected to Claude Code at `http://localhost:3001/mcp`, and to claude.ai through a temporary HTTPS tunnel with the key in request headers. Claude builds 221B from "Show me the moment the King of Bohemia arrives at Baker Street" with no help.
- [ ] Five runs measured in `docs/m2-results.md`: tool calls, time per tool (especially `test_world`), rounds, which canon facts were visible, missing assets.
- [ ] One full build completes on a Claude Free account without hitting the usage limit; if not, move more work into `research_scene` and `build_world`, shrink the screenshot, retest.
- [ ] No tool call takes longer than 45 s. Published worlds are served locally at `http://localhost:3000/worlds/<sceneId>/` until R2 arrives in M3.

**M3 — hosted**

- [ ] Deployed: MCP server, one worker, Postgres, R2; added in claude.ai as a custom connector with an invite key.
- [ ] The live link shows progress, then the world; works on a phone.
- [ ] A user over their quota gets a clear message; a worker restart doesn't lose a build.

**M4 — v1 done**

- [ ] Ten scenes from at least two books built by invited users with no help from us.
- [ ] Ten users tried it; we record what they loved, what confused them and where Claude got stuck.

**Risks**

| Risk | What we do |
| --- | --- |
| Quality depends on the user's Claude model | Strong `next` hints and guides; test with smaller models in M2; refuse to publish without passing tests |
| Too many tool calls feel slow or eat users' limits | Combine steps where M2 shows waste; the live link gives something to watch |
| A tool call times out in the chat | Every slow tool waits at most 45 s, then returns `running` and is safe to call again |
| Rooms look empty or generic | Clutter pass in layout and the room-layout guide |
| Key sharing or abuse | Invite-only keys, daily quotas, per-key concurrency limit |

**Later, not v1** (each only if users ask for it)

1. ChatGPT: listing in its app directory, so regular users can add it.
2. Public sign-in with OAuth instead of invite keys.
3. A REST API with our own AI loop, for apps without an AI chat.
4. Uploads of the user's own books.
5. Better characters (cutouts), outdoor scenes, more eras.
6. Trailer video, social image sizes, billing.
7. Pre-built popular scenes (221B, Dracula's castle, the Mad Tea-Party) handed out instantly, using almost none of the user's usage.
