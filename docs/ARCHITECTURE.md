# OpenWorld3D — Architecture

Dec 1, 2026 · @Ayush

## Overview

OpenWorld3D turns a plain-language description into any interactive 3D world: a hosted connector that builds walkable worlds, interactive wherever the user asks. The user adds our connector to Claude once and asks in plain words: "Make a conference room for 12 with a city view." Their Claude asks a couple of questions if needed, plans the world through our tools, and our service builds it, tests it and hosts it at a link anyone can open.

There's no LLM in our code: the user's Claude does the thinking, our service supplies building blocks, layout maths, tests and hosting. This document is the source of truth; it lives in the repo as `docs/ARCHITECTURE.md` and coding agents read it before any phase.

**What changed from the novel version.** Books, retrieval and the scene canon are gone; the user's request (the brief) replaces them. Human characters are gone. Animals stay. The connector, `scene.json`, layout maths, build/test/publish pipeline, self-tests, gallery and limited outdoor worlds carry over. The novel-era code is archived on the branch `archive/opennovel-books`.

**Scope**

| In scope | Not now |
| --- | --- |
| Worlds from any description, delivered in four phases of increasing difficulty: conference room, school, Japanese temple, Japanese village | Open-ended huge worlds; worlds bigger than the scene needs |
| Empty worlds: architecture, furniture, props, nature, and animals if asked | Humans or any characters |
| Interiors, connected multi-room buildings, and limited outdoor areas with a visible but unreachable backdrop | Walking anywhere you can see |
| One look: clean stylized, like an architect's model | Photorealistic look, style packs |
| Free CC0 assets plus our own procedural generators | AI-generated 3D models |
| Headless self-tests before publishing; worlds hosted at a shareable link | Trailer video, multiplayer, editing worlds by hand |
| Light interactivity, only where the user asks: things that toggle, slide or can be picked up | Physics, saving changes, interactivity nobody asked for |

**Rules**

- Everything the user explicitly asked for must be in the world and visible, or the build fails.
- Real-world scale for everything.
- A world is published only after `test_world` passes.
- Every tool returns fast and ends with a hint telling Claude what to do next.

## System overview

&#91;embedded content: system overview · Claude connector, no LLM in our code\]

Claude calls our tools over the connector; slow work (building and testing) goes through the queue to a worker. The finished world lives on the CDN at a link the user opens and shares.

## The connector

One remote MCP server at `https://mcp.<domain>/mcp` (Streamable HTTP over HTTPS on port 443; Claude connects from Anthropic's servers, so it must be public). The user adds it in Claude under Customize → Connectors → Add custom connector.

**Tools (8)**

| Tool | Input | Returns | Typical time |
| --- | --- | --- | --- |
| `get_guide` | `{ topic: 'workflow' \| 'brief' \| 'interior-layout' \| 'multi-room-layout' \| 'exterior-layout' \| 'style' \| 'fixing-tests' }` | The handbook for that step | instant |
| `save_brief` | `{ brief }` | `sceneId`, the live link, or schema errors | < 1 s |
| `list_assets` | `{ theme?, category? }` | The catalogue filtered by theme, one compact line per model (name, category, real size, main aliases). No images | < 1 s |
| `search_assets` | `{ query, theme? }` | Matching models by name, alias or tag (typo-tolerant); a preview image only when asked | < 1 s |
| `build_world` | `{ sceneId, scene }` | Layout warnings plus fast geometry checks (floating, overlapping, blocked paths, unreachable rooms) as text | 2–20 s |
| `test_world` | `{ sceneId, views? }` | Pass/fail report plus one hero screenshot (768 px wide); extra views only when asked | 20–60 s |
| `publish_world` | `{ sceneId }` | `worldUrl` and `heroImageUrl`; refused unless the last test passed | < 5 s |
| `get_scene` | `{ sceneId }` | Brief, last `scene.json`, last test report and the next step, so a user can resume in a new chat | < 1 s |

Times are targets to verify, not measurements. Slow tools wait at most 8 s, then return `status: running` with `retryAfterSeconds`; calling again returns the result. No request is held open longer: proxies and claude.ai give up on long-held requests.

**Instructions live in the connector**: the server's `instructions` field (workflow and rules), tool descriptions, `get_guide` handbooks, and a `next` hint at the end of every result ("Test failed: chair-07 overlaps the table by 6 cm. Increase table length or use `seats: 10`, then call `build_world`").

**Sign-in.** Invite-only keys in the connector's request headers (`Authorization: Bearer <key>`), each with a daily build quota. Read-only tools carry `readOnlyHint` so users can allow them once.

## How a build runs in the chat

1. **Understand the request.** If it's vague ("make a school"), Claude asks at most 1–3 short questions: size or capacity, must-haves, time of day, indoor or outdoor. Clear requests skip this.
2. **Save the brief.** `get_guide('brief')`, then `save_brief`. Claude shows a one-line summary ("Conference room for 12, wall screen, whiteboard, plants, city view, daytime") and the user can correct it.
3. **Plan.** `get_guide` for the right layout handbook, `list_assets` for the theme, then Claude writes `scene.json`.
4. **Build.** `build_world` returns layout warnings and geometry problems as text; Claude fixes most of them before testing.
5. **Test and fix.** `test_world` returns the report and the hero screenshot. On failure Claude follows the `next` hint, edits `scene.json` and rebuilds, up to 3 rounds.
6. **Publish.** `publish_world` returns the world link and hero image.

Target: 8–15 tool calls per world, small enough for a Claude Free plan; measured in each phase.

**Live link.** `save_brief` returns the scene's link right away. It shows progress until publishing, then becomes the world.

**Resuming.** Everything about a scene is stored on our side; "continue scene scn\_8f3k2" in a new chat makes Claude call `get_scene` and pick up at the next step.

## The brief

The brief is the user's request turned into a checklist, validated by `save_brief` (Zod). Items the user explicitly asked for are `mustShow` and become self-tests; items Claude chose are marked `inferred` with a reason.

```json
{
  "title": "Conference room for 12",
  "space": "interior",
  "theme": "modern-office",
  "place": { "type": "conference-room", "capacity": 12 },
  "timeOfDay": "day",
  "outside": "city",
  "items": [
    { "id": "table",      "what": "conference table seating 12", "source": "user", "mustShow": true },
    { "id": "screen",     "what": "large wall screen",          "source": "user", "mustShow": true },
    { "id": "whiteboard", "what": "whiteboard",                 "source": "user", "mustShow": true },
    { "id": "plants",     "what": "two tall plants",            "source": "inferred", "why": "modern office feel" }
  ],
  "counts": { "chairs": 12 },
  "mood": "bright, clean",
  "heroShot": { "looking": "down the table toward the screen" }
}
```

`counts` are checked exactly (12 chairs means 12 chairs). Anything the catalogue can't provide is still listed, with a stand-in or placeholder, and logged as a missing asset.

## Scene graph and layout

Claude writes `scene.json` with relations ("chairs around the table"); our layout code turns them into exact positions. Claude never does geometry. Layout is deterministic: the same `scene.json` always gives the same world, including seeded scattering.

**Three kinds of space**

| Kind | What it is | Phase |
| --- | --- | --- |
| `room` | One interior: `type` (free text: conference-room, classroom, office, kitchen, nave, temple-hall…; known types get a default size from `packages/schema/room-types.json`) with ceiling height, `shape` (rectangle, long, L, double-height), optional columns and stairs | 1 |
| `building` | Several rooms connected by corridors and doors, laid out as a floor plan (a room graph); up to three storeys joined by stairs | 2 |
| `exterior` | A limited walkable outdoor area with natural edges and a backdrop beyond; holds at most one enterable `building` (with an `id`, a `kit`, optional `roof` and `plinth`); villages add plots | 3–4 |

**Building kits (the outside of a building).** A building in an exterior names a `kit` (`packages/assets/kits/<id>.json`): wall, window, door, corner and roof pieces from a modular CC0 pack (Medieval Village MegaKit for old-style, Kenney Building Kit for modern), or generated pieces (posts and beams, a curved roof), plus the colours of what we generate for it. `assets:pull` extracts, flat-colours (one colour per material), turns and measures the pieces (bounds and the window or door hole). The compiler's shell builder (`packages/compiler/shell.ts`) walks the floor plan's outline, cuts each wall into module slots, snaps doors and windows into them (rewriting the openings to the pieces' holes), and adds the roof (the pack's own in fixed sizes or tiles, or generated from the outline), the plinth, steps and veranda. Kits whose roofs come in fixed sizes resize rooms to fit them, so a stretched or generated roof is the exception. A kit without pieces (`plain`) gives plain walls in the rooms' finish. Nothing in the code knows what a house, church or temple is; one-off structures (a spire) are catalogue assets placed `on` a room's roof. Complete ready-made buildings are background scenery only.

**Room graph (buildings)**

```json
"building": {
  "rooms": [
    { "id": "class-a", "type": "classroom", "size": [9, 7] },
    { "id": "class-b", "type": "classroom", "size": [9, 7] },
    { "id": "hall",    "type": "corridor",  "size": [24, 3] },
    { "id": "stairs",  "type": "stairwell", "size": [4, 6] }
  ],
  "connections": [
    { "from": "class-a", "to": "hall", "via": "door" },
    { "from": "class-b", "to": "hall", "via": "door" },
    { "from": "hall", "to": "stairs", "via": "opening" }
  ]
}
```

The floor-plan solver places rooms on a grid so connected rooms share a wall, cuts doors where they connect, and rejects overlaps.

**Storeys.** A room's `level` (0 ground, 1, 2; at most three storeys, each the building's height plus a 0.25 m floor) puts it on a floor; rooms on a level stand inside the floor below (no overhangs, no basements), and outside doors are on level 0. A connection `via: "stairs"` joins rooms one level apart: the flight stands in the lower room against a wall, under a hole with a railing in the upper room's floor; straight when the room is long enough, else two flights with a half landing (`packages/compiler/stairs.ts`: risers ≤ 0.185 m, treads 0.25 m, flights 1.3 m wide, 1.2 m clear at the foot and the top). The solver places each level in turn (the first upper room over the floor below, the rest beside it, supported), then the stairs clear of doorways and of each other; layout keeps furniture off the stairs, their ends and a way to them. The collision grid has a layer per level joined at the stairs, and the visitor's floor follows the stair height. Outdoors, the shell gives each storey its own wall pieces on a stone band, a roof on each room with nothing above it, and a flat terrace on the open part of a room partly under the storey above. Cameras add a cutaway per upper storey (`floor-1`, `floor-2`: everything above it clipped away; indoors `orbit-2` is the ground floor).

**Exteriors: limited worlds**

- `walkable`: shape and size, only as big as the scene needs (e.g. 30 × 30 m temple courtyard).
- `edge`: what visibly stops the reader (garden wall, hedge, fence, water, rocks, tree line, buildings). Everything outside is blocked in the collision grid; the edge always runs along the whole boundary, so there are no invisible walls.
- `vista`: what's seen beyond (mountains, countryside, town, forest, sea).
- Three rings: walkable area in full detail with collision; near view in low detail without collision (instanced); far backdrop of sky dome, distant silhouettes and light fog covering all 360°.
- Villages (phase 4) add `plots` along a `path` or street, each holding a generated building, plus terrain height, a river and fields.

**Relations**

| Relation | Meaning |
| --- | --- |
| `against` | Back flush with a wall or the edge |
| `leftOf` / `rightOf` | Beside another object, same facing |
| `near` | First free spot around another object |
| `on` | On another object's top surface |
| `facing` | Turned toward an object or zone |
| `at` | At a named zone (door, window, centre, entrance) |
| `around` | N items evenly around an object (chairs around a table) |
| `row` | N items evenly in a line (lockers along a wall) |
| `grid` | Items in rows and columns (classroom desks) |
| `along` | Following a path, wall or river (lanterns along a path) |
| `under` | Beneath something (bench under a tree) |
| `scatter` | Seeded random placement in an area (flowers, rocks, trees) |

**Parametric sizing.** Some items size themselves from the brief: `seats: 12` sets a table's length; `capacity: 30` sets a classroom's size and desk grid. Overlap resolution, the walking-path clearance (1.0 m) and the floor-space limit (35% for rooms) apply everywhere.

## World compiler and runtime

`build_world` validates `scene.json`, resolves the layout, computes cameras, and writes a self-contained world folder: our runtime modules, three.js, the resolved positions, the brief, and only the models the world uses. The visitor's browser assembles and draws the world when the link opens. No bundler, no CDN for code.

**Steps** (`packages/compiler/`)

1. Validate `scene.json` (Zod); unknown asset names fail with the closest catalogue matches.
2. `floorplan.ts` (buildings): place rooms from the room graph, cut doors.
3. `layout.ts`: resolve relations into positions, nudge overlaps apart, keep walking paths clear, seeded scatter. A table and its `around` chairs are placed and moved as one unit. Then a repair pass fixes what's left instead of failing the build: overlaps are cleared by moving the free-standing piece placed later (only pieces placed with `at`, `near`, `leftOf` or `rightOf` move; a piece lined up along a wall only slides along it). For a blocked path, the pass finds a wall-hugging walking route between the doorways around the fixed furniture and re-places the free-standing pieces clear of it, packing them into corners when they don't fit where they are. `build_world` lists every move ("moved ctable-2 with its 4 chairs 1.4 m south-east…") and fails only what it couldn't fix. Wall pieces are placed here too: a `window` object cuts its own hole in the wall, and curtains and blinds hang over every window of the wall they're against, sized to each.
4. `terrain.ts` (exteriors): ground mesh with gentle height, paths, water; collision grid with the walkable boundary.
5. `cameras.ts`: spawn, hero (several candidates scored for showing the brief's mustShow items with nothing large in the foreground), two orbit views, one walk view.
6. Write the world folder; built on the worker, uploaded to `worlds/<sceneId>/` and served from the CDN.

**World folder**

```text
index.html            canvas, #start (disabled while loading), caption
world.js              entry: loads scene.resolved.json, boots the runtime
scene.resolved.json   brief.json
runtime/
  boot.js             renderer, frame loop, tick, phase 'loading' -> 'explore'
  rooms.js            procedural walls, floors, ceilings, windows, doors, stairs
  terrain.js          ground, paths, water, near-view ring, sky dome, backdrop, fog
  props.js            places catalogue and generated models
  animals.js          freezes animal rigs, applies tints
  lighting.js         presets: day (morning, noon, overcast, golden-hour), evening, night
  style.js            palette materials, ambient occlusion, soft shadows, optional outlines
  controls.js         pointer-lock WASD + mouse look; touch joystick + drag look
  collision.js        2D occupancy grid; walkable boundary for exteriors
  views.js            named cameras for screenshots
  hotspots.js         look-at highlight (subtle outline) + label card for brief items
  interact.js         only when the scene has interactive things: toggle, slider, pickup (see Interactivity)
  generate.js         only with interactive generated pieces: generate.ts with its types stripped, to rebuild them
  selftests.js        checks listed under Verification
  hook.js             window.__world
vendor/               three.module.min.js, GLTFLoader.js, SkeletonUtils.js, postprocessing addons
models/               only the .glb files this world uses
verification.md       written from the latest test report
```

**Draw calls.** Budgets are met by how a world is drawn, never by cutting what the user asked for. When the world loads, `props.js` merges every piece that never moves on its own (all furniture and props: chairs, tables, laptops, notepads, pens, mugs, plants) into one mesh per shared material across the whole world. Materials are already shared: `style.js` gives every model, from any pack, the same palette materials. Rooms and light fittings are merged per material the same way. All static geometry that casts shadows also goes into one depth-only mesh on a layer only the shadow cameras see, so the shadow pass costs one draw call for all the furniture. Every object keeps its own meshes as invisible stand-ins, so raycasts, hotspots and the self-tests still see each thing on its own. Things that can be picked up are merged too, with their vertex ranges recorded: picking one up collapses its range and shows its own meshes, and putting it down writes it back where it now stands. Things that toggle or slide (doors, curtains, blinds, windows, lamps) stay separate meshes; there are few. This merge runs in the browser rather than in the compiler, because baking merged models on the service would ship `@gltf-transform`, which stays setup-only. The compiler plans it instead and reports an estimate in the `build_world` result ("249 drawn one by one -> 32 after merging", main pass), snapping colours to the palette the way the browser does. `test_world` measures the real number, shadows included. A 96-object conference room with a coffee room, with 12 laptops, notepads and pens and every mug asked for, draws in 47 calls.

**Test hook**: `window.__world` exposes `getState()` (phase, tick, player position, view), `getStats()` (fps, draw calls, triangles), `setView(name)`, `start()` and `runSelfTests()`, for the headless test, and `interact(id, how)` for manual checks of interactive things.

## Style: clean stylized

The look is an architect's model: simple shapes, a calm consistent palette, soft light and shadow. It's reliable with free assets and avoids the toy or Minecraft feel because everything is treated the same way.

- **Palettes per theme** (`palettes/<theme>.json`): every model's materials are replaced with palette-matched, mostly flat materials with soft roughness, so pieces from different packs look like one set. Accent colours are allowed per scene through `tints`.
- **Lighting**: soft shadows, ambient occlusion, gentle tone mapping. Day presets bring sunlight through windows plus sky fill; every preset has a soft fill so nothing important is near-black. Evening has a dusk sky, a last warm, very low sun through the windows, a warm lit room, and a city view whose towers are dusky with lit windows; a room without windows keeps softer levels. Wall screens show a soft glow, so they never read as near-black.
- **Sky**: a smooth gradient sky dome with optional soft clouds, no photographic sky images. Window views and outdoor backdrops use simple silhouettes (city skyline, hills, mountains, trees).
- **Outlines**: optional thin edge lines for a drawn look, off by default.
- **Proportions**: real-world scale everywhere; no chunky, oversized or rounded toy proportions. Models that look toy-like even after palette treatment are tagged `stylized-toy` and not offered.
- **Themes**: `modern-office`, `school`, `japanese-traditional`, `nature`, `generic`. Each theme has its own palette and asset filter.

## Assets

**Catalogue** (`packages/assets/catalog.json`). Every model has name, category, theme tags, aliases, real-world size in metres (pivot at bottom centre), source URL, licence and licence evidence. `npm run assets:pull` builds it once; results live in our own asset storage, never pulled on workers.

**Two kinds of asset**

1. **Catalogue models** from CC0 packs, recoloured by the theme palette. Sources: Kenney Furniture Kit and KayKit Furniture Bits / Restaurant Bits (zips downloaded by hand into `vendor-downloads/`), Quaternius (OpenGameArt), Shapespark (GitHub), and single Poly Pizza models picked one by one (CC0 only; CC-BY is never used). Textured models (atlas or photo textures) are baked to flat colours per part by `flatten.ts` at pull time, so the palette step recolours them like the rest. Surfaces record where things placed `on` them actually rest (a counter's worktop sits below its raised back lip).
2. **Procedural generators** (`generate.ts`) for things that must fit exact sizes or that free packs don't cover well. These are our own code and CC0. Some take named settings in a scene's `params` (validated, out-of-range numbers clamped): `window` (width, height, sill, open 0–1, casement or sash), `curtains` (width, drop, state open / half / closed), `blinds` (width, drop, state, venetian or roller). Parts can be marked to take the scene's `tint` (upholstery, fabric).

**Per phase**

| Phase | Catalogue (CC0) | Generated by us |
| --- | --- | --- |
| 1 Conference room | Office chairs, plants, credenza, lamps, small props (Kenney, Quaternius); coffee point: counters, sink, coffee machine, fridge, kettle, mugs (Kenney, Poly Pizza); office plants (Poly Pizza, Shapespark) | Conference table sized by `seats`, wall screen, whiteboard, glass partition, ceiling light panels, carpet, windows that open, curtains, blinds |
| 2 School | Bookshelves, teacher's desk, chairs, clocks, plants | Student desk + chair sets for `grid`, blackboard, lockers, cubbies, staircase, corridor elements |
| 3 Japanese temple | Pine and maple trees, rocks, shrubs (Quaternius and Kenney nature packs) | Temple architecture (raised floor, posts, curved hip-and-gable roof with deep eaves, engawa veranda, shoji), torii gate, stone lanterns, water basin, gravel courtyard, stepping stones |
| 4 Japanese village | More trees, bamboo, crops, fences | Village houses with varied parameters (size, roof, veranda, fence), small shrine, wooden bridge, rice-field terraces, river banks |

**Licence rule.** A model is used only with evidence: a licence file in the download, or the author's CC0 declaration on the download page saved as text in `licenses/<source>/<pack>.txt` with URL and date checked. `assets:pull` refuses anything without it.

**Setup-only tools**: `obj2gltf`, `fbx2gltf`, `@gltf-transform/core` (write, inspect and normalise GLB), `pngjs` and `jpeg-js` (read textures for baking). Never shipped in the service.

**Missing assets.** Unknown names in `scene.json` are refused with suggestions. Things the catalogue can't provide get a stand-in from the same category or a placeholder shape, and are recorded in the brief as inferred. A `mustShow` item can't be silently dropped. Every stand-in is logged to `missing_assets`, so the catalogue grows where users ask.

## Animals

The only living things in v1. Rigged CC0 animal models (Quaternius farm and wildlife packs, converted with `fbx2gltf`) are frozen at one frame of one clip and never updated, using `freezeRig`. `scale` and `tints` let one model cover several breeds (a dog model as a small terrier or a large mountain dog). Animals sit in a scene's `animals` list with the usual relations (`at`, `near`, `facing`, `scatter` for a flock or koi). They're added only when the brief asks for them or the place obviously has them (koi in a temple pond). `animalSize` checks each stays within ±30% of its catalogue size unless the brief says otherwise.

## Interactivity

Worlds are frozen unless the user asks otherwise. Nothing is interactive by default and Claude never adds interactivity on its own: only a brief item with `source: "user"` may carry `interact: { type, label?, instead? }`, and only that item's objects (or its window or door opening) carry `interact` in `scene.json`. `build_world` refuses `interact` anywhere else.

| Type | What the visitor does | Pieces |
| --- | --- | --- |
| `toggle` | E (a button on phones) animates between shut and open, off and on, over about 0.6 s | generated curtains, blinds, window, door; lamps (their light) |
| `slider` | hold E (or the button) to move it bit by bit; each press goes the other way | generated curtains, blinds, window, door |
| `pickup` | E lifts it in front of the camera; E again puts it on the surface under the crosshair if it fits without overlapping anything, else "can't place here". No physics | small loose props under about 60 cm and a few kilos: mugs, cups, laptop, notepad, pens, books, papers, small plants |

The catalogue records each model's `interactions`; `list_assets` sums them up at the end and `search_assets` shows them per model. When a piece can't do the asked-for type, Claude uses the nearest it can, writes what it did in the brief item's `interact.instead`, and tells the user; it's logged to `missing_assets` like a stand-in.

**How it works in the browser.** `interact.js` loads only when the scene has interactive things. A crosshair ray (2.5 m) finds them; the one looked at gets a soft outline and a hint ("E: open"). Every toggle and slider drives one value per piece, 0 (shut, covered, off) to 1 (open, on); for generated pieces it is their numeric `open` setting, and the piece is rebuilt from the same generator code at each in-between value (`generate.js`, written by `build_world` from `generate.ts` with its types stripped, no bundler), so curtains gather, blinds roll, and windows and doors swing exactly as the compiler would draw them. Interactive objects are never merged into batched copies. Values live in memory only and reset on reload.

**Doors.** An outside door that is interactive (or a brief item) becomes a generated `door` object with a hinged leaf, the way windows do; the room cuts only the hole, and a short dead-end hallway behind it shows when it opens. Doorways between rooms stay plain openings unless their connection asks for a door: `{ "from", "to", "via": "door", "door": { "style": "plain" | "glass", "briefRef"?, "interact"? } }` hangs the same hinged door (without the hallway) in the doorway the floor plan cut, on the `from` room's side. As a leaf moves, its footprint is put into the collision grid, so the visitor can't walk through it; a shut door between rooms blocks its doorway, and a door won't swing onto someone standing in its way ("step back"). Reachability checks ignore door leaves, since a shut door can be opened.

**Testing.** No self-tests for interactions. Every existing test checks the world in its starting state, which is what `scene.json` describes. The gallery's `conference-room-interactive` scene is checked by hand, with before/after screenshots of each interaction.

## Verification

`test_world` is our headless playtest (`packages/qa/playtest.ts`, Playwright + Chromium). It serves the world, waits for loading, presses start, takes hero, orbit and walk screenshots, walks from spawn, runs the self-tests and writes `qa/report.json` and `verification.md`. A world fails if any required self-test fails or didn't run. Claude gets the report and the hero screenshot; on failure it fixes `scene.json`, up to 3 rounds.

**Self-tests**

| Check | Applies to | Fails when |
| --- | --- | --- |
| `brief.<item>` | all | A mustShow item is missing or not visible from the hero camera |
| `briefCounts` | all | A count in the brief doesn't match (11 chairs instead of 12) |
| `grounded` | all | Anything floats or sinks (> 2 cm) |
| `noOverlap` | all | Solid objects overlap or poke through walls (> 2 cm) |
| `walkable` | all | From spawn, the reader can't reach every room, door or area that matters |
| `floorSpace` | rooms | Furniture covers more than 35% of the floor |
| `heroBrightness` | all | The hero shot is too dark or blown out, or a mustShow item is near-black |
| `heroClearance` | all | Something large fills the near third of the hero shot |
| `roomsConnected` | buildings | A room can't be reached through doors, a door doesn't line up with an opening, or rooms overlap |
| `stairs` | buildings with storeys | A riser is over 0.19 m, a tread under 0.25 m, less than 2.0 m headroom above a flight, a flight doesn't meet both floors, or the foot or the top can't be reached on foot |
| `containment` | exteriors | The reader can leave the walkable area |
| `edgeVisible` | exteriors | A stretch of boundary has no visible edge object (an invisible wall) |
| `noVoid` | exteriors, windows | Any view shows empty space instead of sky or scenery |
| `animalSize` | animals | An animal is far from its real size without the brief asking |
| `budgets` | all | Draw calls or triangles over the phone budget (rooms 100 / 300k; exteriors 200 / 600k), after the merge described under "Draw calls". Claude may then trim only what it added (inferred); it never removes or reduces what the user asked for, and reports a remaining failure to the user as a limit of the tool |
| `noErrors` | all | Any script error or failed model load |

Claude also looks at the hero screenshot against the brief (right place, right mood, not empty) before publishing.

**Gallery.** `npm run gallery` builds and tests every scene in `examples/` into `gallery/index.html`: hero shot, orbit view, the brief checklist to tick by eye, test results, missing assets, and a flag when a scene's layout or results changed since the last run.

## OpenGame as a reference

All code is written by us. [OpenGame](https://github.com/nexu-io/opengame) (commit `7dd267f`) is our reference and example: read its code to see how it solves a problem, then write our own version. Keep a local copy in `reference/opengame` (gitignored); don't import from it or paste its files in. If a sizeable piece is ever copied, keep its Apache-2.0 notice and list it in `NOTICE`.

| When building | Look at in OpenGame |
| --- | --- |
| The `window.__world` hook and loading phase | `shared/game-contract.ts`, `templates/game-kits/coop-3d/client.js` |
| `test_world`: start, scripted inputs, screenshots, self-tests | `game-projects.ts` (playtest, `startGameBrowserPage`, `waitForGameReady`) |
| Reading model sizes, bones and clips | `scripts/game-glb-inspect.mjs` |
| Shrinking and optimising GLB files | `gateway/glb-optimize.ts` |
| Tool descriptions and guides written for an agent | `shared/game-tools.ts`, `skills/openmotion-game/` |
| 3D textures and stylisation advice | `skills/openmotion-game/references/game-textures.md`, `game-stylization.md` |

## Infrastructure, repo and stack

Three moving parts: one Postgres (data and job queue), one storage bucket behind a CDN, and one Docker image that runs as the MCP server or a worker. No AI provider. Slow tools (`build_world`, `test_world`) queue a job for a worker and wait within their time limit.

| Piece | What it runs | Size to start |
| --- | --- | --- |
| MCP server | Hono on Node: `/mcp`, keys, quotas, live progress pages | 1 small instance |
| Worker | Same image with Chromium: builds and tests | 1–2 instances, 4 vCPU / 8 GB |
| Postgres 16 | Scenes, briefs, keys, usage, missing assets, job queue (`pg-boss`) | Smallest managed tier |
| Object storage + CDN | Cloudflare R2, public at `worlds.<domain>` | Pay per GB |

**Repo**

```text
worldgen/   (repo name follows the product rename)
├─ apps/
│  ├─ mcp/        server.ts, tools/*.ts, instructions.md, auth.ts, quota.ts, live-page.ts
│  └─ worker/     main.ts, jobs/build.ts, jobs/test.ts
├─ packages/
│  ├─ schema/     brief.ts, scene.ts (Zod)
│  ├─ assets/     catalog.json, palettes/, pull.ts, generate.ts, inspect.ts, search.ts
│  ├─ compiler/   floorplan.ts, layout.ts, terrain.ts, cameras.ts, build.ts
│  ├─ runtime/    browser modules + vendor/ (three.js) copied into every world
│  ├─ qa/         playtest.ts, selftests.ts, gallery.ts
│  └─ storage/    r2.ts
├─ guides/        workflow, brief, interior-layout, multi-room-layout, exterior-layout, style, fixing-tests
├─ examples/      gallery scenes (brief.json + scene.json each)
├─ licenses/      licence evidence per asset pack
├─ vendor-downloads/   gitignored; manually downloaded packs
├─ reference/     gitignored; OpenGame clone for reading
├─ gallery/       generated
├─ docs/          ARCHITECTURE.md, phase results
├─ docker-compose.yml   local Postgres 16
└─ Dockerfile     FROM mcr.microsoft.com/playwright; CMD mcp | worker
```

**Stack**

| Area | Choice | Version |
| --- | --- | --- |
| Runtime | Node.js, TypeScript (strip-types) | ≥ 22.18, TS 5.9 |
| MCP | `@modelcontextprotocol/server`, Streamable HTTP | 2.4.0 |
| HTTP | `hono` + `@hono/node-server` | 4.13.23, 2.1.11 |
| Validation | `zod` | 4.6.7 |
| Database and queue | PostgreSQL + `pg` + `pg_trgm` (asset search), `pg-boss` | 16, 8.23.1, 12.40.0 |
| Storage | Cloudflare R2 via `@aws-sdk/client-s3` | 3.1179.0 |
| 3D runtime | three.js r183 (vendored ES modules, incl. post-processing addons for AO and outlines) | 0.183.2 |
| Headless tests | `playwright` + Chromium | 1.65.1 |
| Logs | `pino` | 10.4.0 |
| Setup only | `obj2gltf`, `fbx2gltf`, `@gltf-transform/core` | latest at setup |
| Assets | Kenney, KayKit, Quaternius, Shapespark, single Poly Pizza models (all CC0) + our generators | CC0 |

Removed with the pivot: Gutendex, EPUB parsing, pgvector, local embeddings.

## Costs and licences

**Costs.** Each user's Claude plan pays for the thinking; we pay only for machines and storage: workers (the main cost, scaling with builds per hour, capped by queueing and per-user daily quotas), one small MCP instance, smallest managed Postgres, R2 storage (a world is a few MB; R2 doesn't charge for downloads), domain and TLS. Users need a Claude plan with custom connectors; all plans have them (Free allows one). Invite-only and free during the phases while we measure server cost per world.

**Licences.** All code is ours; libraries are MIT or similar. Every model is CC0 with recorded evidence, or generated by us. Worlds are original; a user asking for a real copyrighted place or branded design gets a generic version ("a Japanese temple", not a replica of a specific trademarked building's signage or logos). Not legal advice.

## Build plan

One phase at a time, in increasing difficulty. Each phase ends with gallery scenes and a stop for review of hero shots and orbit views; the next phase starts only after approval. No commits without the owner's OK.

**Phase 0 — pivot cleanup**

- [ ] Owner approves archiving the current state on `archive/opennovel-books`.
- [ ] Removed from main: Gutendex, EPUB parsing, embeddings, pgvector, book tools, canon, all human characters (KayKit bodies, proportions, clothing, headRatio, characterHeight, ageGroup, ghosts) and book examples. `freezeRig`, animals and `animalSize` stay.
- [ ] Brief schema, `save_brief`, the 8 tools, new guides and server instructions.
- [ ] Style system: theme palettes, material overrides, AO, soft shadows, gradient sky.
- [ ] Existing self-tests adapted (`brief.<item>`, `briefCounts`); gallery emptied of book scenes.
- [ ] The connector runs locally and Claude Code can call every tool.

**Phase 1 — office conference room** (one modern interior)

- [ ] Generated: conference table sized by `seats`, wall screen, whiteboard, glass partition, ceiling light panels, carpet. Catalogue: office chairs, plants, credenza, lamps, props, all in the modern-office palette.
- [ ] Relations `around` and `row`; parametric `seats`.
- [ ] Day presets and a city window view.
- [ ] Gallery: "conference room for 12, city view, daytime" and "small meeting room for 4, no windows, evening".
- [ ] Claude Code builds both from one sentence each with no manual edits; chair counts exact; all self-tests pass; one build completes on a Claude Free account. STOP.

**Phase 2 — school** (connected rooms)

- [ ] Room graph and floor-plan solver; doors cut where rooms connect; walking across rooms.
- [ ] Generated: student desk sets, blackboard, lockers, cubbies, staircase; relation `grid`; parametric `capacity`.
- [ ] `roomsConnected` self-test.
- [ ] Gallery: "a classroom for 30 with a corridor of lockers" and "two classrooms, a corridor and a staircase, schoolyard visible". STOP.

**Phase 3 — Japanese temple** (exterior + one interior)

- [x] Limited outdoor world: walkable area, edges, near view, far backdrop; `containment`, `edgeVisible`, `noVoid`.
- [x] Generated temple architecture, torii, stone lanterns, water basin, gravel and stepping stones; CC0 trees and rocks in the japanese-traditional and nature palettes; relations `along`, `under`, `scatter`.
- [x] Gallery: "a small Japanese temple courtyard with a torii, stone lanterns and maple trees, autumn afternoon" and the main hall interior. STOP.

**Phase 4 — Japanese village** (several buildings + terrain)

- [ ] Plots along a path, varied generated houses, small shrine, river with a wooden bridge, rice-field terraces, gentle terrain, seeded vegetation.
- [ ] Instancing and simple levels of detail; exterior budgets pass on a real phone.
- [ ] Gallery: "a small Japanese village with a river, a wooden bridge and rice fields at sunset" and the same village in morning mist. STOP.

**After phase 4 — hosting and first users**

- [ ] Deployed: MCP server, worker, Postgres, R2; added in claude.ai as a custom connector with an invite key; live link works on phones.
- [ ] Ten invited users build worlds of their own choosing; we record what they asked for, what failed and the missing-assets log.

**Risks**

| Risk | What we do |
| --- | --- |
| Free CC0 packs don't cover a theme well | Procedural generators for the key pieces of each phase; missing-assets log decides what to build next |
| Mixed packs look inconsistent | Palette material overrides per theme; drop models that still look toy-like |
| Japanese architecture looks wrong | Dedicated generator with proportions taken from reference drawings; owner reviews the phase 3 hero shots before phase 4 |
| Exteriors too heavy for phones | Limited walkable area, instancing, levels of detail, exterior budgets in self-tests |
| Too many tool calls for Free plans | Generators and parametric items reduce what Claude has to place one by one; measure in every phase |
| Quality depends on the user's Claude | Strong guides and `next` hints; refuse to publish without passing tests |

**Later** (only if users ask): animated animals, people (with a better character approach than KayKit), more themes (fantasy, sci-fi, medieval), larger open worlds, editing a published world, ChatGPT app listing, a REST API with our own AI loop, billing.
