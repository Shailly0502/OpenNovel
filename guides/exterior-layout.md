# Exterior layout (small outdoor sites)

For small sites: a temple and its grounds, a house and its garden, a churchyard, a courtyard. Villages and larger areas (several buildings, streets, a town) aren't supported yet; if the user asks for one, say so and offer the small site that fits (the temple and its grounds rather than the whole village).

A walkable outdoor area with a visible edge all the way round, a near view past the edge and a far backdrop. scene.json has an `exterior` instead of a `room` or `building`, and at most one enterable building (`building`, below). Save the brief with `space: "exterior"`. You never place the edge, the gate, the backdrop, the building's walls, roof or platform; our layout does.

## Example: temple courtyard, autumn afternoon

```json
{
  "exterior": {
    "walkable": { "shape": "rectangle", "size": [24, 30] },
    "ground": "gravel",
    "edge": { "kind": "garden-wall", "entrance": "south" },
    "vista": "mountains",
    "paths": [ { "id": "approach", "from": "entrance", "to": "temple", "width": 1.6, "surface": "stepping-stones" } ]
  },
  "building": {
    "id": "temple", "kit": "japanese-temple", "at": "north", "briefRef": "hall",
    "height": 3.4, "walls": "shoji", "floor": "tatami",
    "plinth": { "height": 0.6, "veranda": 1.2 },
    "rooms": [ { "id": "hall", "type": "temple-hall", "size": [10, 8] } ]
  },
  "objects": [
    { "id": "torii", "asset": "torii", "at": "approach", "briefRef": "torii" },
    { "id": "lantern", "asset": "stone-lantern", "along": "approach", "count": 4, "briefRef": "lanterns" },
    { "id": "basin", "asset": "water-basin", "near": "torii", "briefRef": "basin" },
    { "id": "maple-a", "asset": "maple", "scatter": { "count": 4, "area": "edge" }, "briefRef": "maples" },
    { "id": "pine", "asset": "pine", "scatter": { "count": 3, "area": "edge" } },
    { "id": "shrub", "asset": "shrub", "scatter": { "count": 6, "area": "edge" } },
    { "id": "altar", "room": "hall", "asset": "altar", "against": "north" },
    { "id": "zabuton", "room": "hall", "asset": "zabuton", "row": "south", "count": 4, "spacing": 0.6 }
  ],
  "lights": { "preset": "golden-hour" },
  "hero": { "from": "entrance", "lookAt": "temple" }
}
```

## The area

- `walkable`: `shape` `rectangle` or `round` (the ellipse inside the size), `size: [width, depth]` in metres, 8–60 each. 20–30 m suits a courtyard or a garden.
- `ground`: `gravel`, `grass`, `moss`, `stone`, `dirt` or `sand`.
- `edge.kind`: what stops the visitor, seen all the way round: `garden-wall`, `hedge`, `fence`, `water`, `rocks` or `tree-line`. `edge.entrance` is the side with the (closed) gate the visitor comes in by; spawn is just inside it.
- `vista`: the far backdrop: `mountains`, `countryside`, `town`, `forest` or `sea`. Trees beyond the edge are added for you (autumn colours when the brief says autumn).
- `paths`: straight paths across the area, each `{ id, from, to, width, surface }`. `from` / `to`: `entrance`, `center`, an object id, or the building's id (the path ends at its steps). `surface`: `stepping-stones`, `gravel` or `stone`. Paths are kept clear: nothing solid stands on them.

## The building (optional)

`building` is one building you can walk into: up the steps, through its door, from room to room. It has an `id`, a `kit` (its outside style) and its `rooms`; you never place its walls, windows or roof pieces.

- `kit`, by style:
  - `medieval-plaster`: whitewashed plaster between dark timber, tiled roofs (cottages, inns, village houses).
  - `medieval-brick`: rough stone, round-arched doors and windows, tiled roofs (churches, chapels, farmhouses, old halls).
  - `modern`: smooth walls, square windows, flat roofs with a parapet (houses, offices, shops, clinics, schools).
  - `japanese-temple`: posts and beams, shoji walls, raised floor with a veranda, curved roof with deep eaves.
  - `plain`: plain walls and a simple roof, for any style no other kit fits.
- `at`: where it stands in the area (`north` by default, `south`, `east`, `west`, `center`). `briefRef` makes the building itself a brief item.
- `rooms`: one or more, each `{ id, type, size: [width, depth] }` plus `openings` (doors and windows on outside walls) as in `get_guide("multi-room-layout")`. `type` is free text (`living-room`, `kitchen`, `nave`, `tower`, `temple-hall`...); leave `size` out and it's sized for the type. Several rooms need `connections`. The door onto the yard faces the courtyard unless you give one door in `openings`.
- `height`, `walls`, `floor`: as for any building; each kit has defaults that suit it.
- `roof`: one of the kit's roofs (`kit`, `gable`, `hip`, `hip-and-gable`, `flat`; the kit's own by default). A room can take its own: `"roof": "flat"` on a tower that carries a spire.
- Upper floors: rooms with `level` 1 or 2 and `via: "stairs"` connections, as in `get_guide("multi-room-layout")`. Each storey gets its own walls, on a stone band over the floor between; a room with nothing above gets its roof, one partly under the storey above a flat terrace over the rest. A tower: the same footprint on levels 0–2 with stairs between, `"roof": "flat"` on the top one (two flights with a landing take about 2.7 × 4.6 m, so a tower room of 6.5 × 6 m fits one going up and the hole of the one below). Not with `japanese-temple` (one-storey halls).
- `plinth: { height, veranda }`: floor height (0.1–1.5 m, steps lead up) and deck width round the walls (0–3 m). Kits set a default.
- Doors and windows land on the kit's wall pieces: they're snapped into the wall's modules and get the pieces' sizes. A wall too short for its door gets a note; make the room wider.
- The medieval kits' roofs come in fixed sizes: rooms are resized to a size those roofs fit (listed under "Fixed automatically"). A size the user gave (point the room's `briefRef` at that user item) never shrinks: it grows to the next fit, or keeps its size under a generated roof if that would add more than 1 m. Other sizes snap to the nearest fit within 1 m, up or down.
- The platform (rooms, walls and veranda) must fit with 2 m to walk round.
- Objects inside say `room: "<room id>"`; everything in `get_guide("interior-layout")` applies to them. Objects without `room` stand outside.
- On the roof: `on: "<room id>"` stands a thing on that room's roof (`church-spire` on a tower with a flat roof; a room under the storey above means the roof of the room over it); `on: "<building id>"` uses the highest roof. A thing that takes a `size` is made narrower to clear the roofs beside it.
- `hero.lookAt` / `at` / `facing` and path ends can name the building or a room. Brief items inside are checked from the door.
- Complete ready-made buildings aren't in the catalogue: a building comes from its kit.

## Placing things outside

All the interior relations work outside (`near`, `leftOf`, `rightOf`, `at`, `facing`; `against` / `row` a side means along the edge there). Plus:

- `at: "<path id>"`: on the path, a quarter of the way along, facing its start (a torii over the approach; walk-through pieces only).
- `along: "<path id>"` with `count`: pairs either side of the path, facing it, ends kept clear (lanterns). `spacing` sets centre to centre; or `along: "east"` for a line along that side of the edge.
- `under: "<tree id>"`: beside the trunk, under the canopy (a bench under a maple).
- `scatter: { count, area }`: seeded spots, apart from each other and off the paths. `area`: `edge` (a band 1–4 m in from the boundary), `center`, `anywhere`, or an object id (round it, `radius` metres). Trees keep their canopy off the building's roof.

Trees are solid only at the trunk; the canopy overhangs paths and people.

## Pieces

- Japanese temple (generated, sized by params): torii (`size`), stone-lantern, water-basin, incense-burner, offering-box, gravel-bed (`size`), and inside: altar (`size`), zabuton, andon, temple-post, singing-bowl.
- Church: church-spire (`size: [width, height]`, on a tower's roof).
- Trees: maple, maple-tall (autumn red), tree-autumn (golden), tree, tree-oak (green), pine, pine-tall. Shrubs: shrub, shrub-small. Rocks: boulder, rock, rock-2, rock-3, rock-flat, rock-small. Also stump, grass-tuft.
- `list_assets` with category `nature` lists them all.

## Light

The sun lights the area from over the hero camera's shoulder. Use a daylight preset outdoors: `golden-hour` for an afternoon, `morning`, `noon` or `overcast`. Budgets outdoors: 200 draw calls, 600k triangles.
