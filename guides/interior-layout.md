# Interior layout (scene.json for one room)

You describe where things go with relations; our layout code computes exact positions, keeps a 1.0 m walking path clear and nudges overlaps apart. Never give coordinates. The same scene.json always builds the same world.

## Example: conference room for 12, city view

```json
{
  "room": {
    "size": [10, 3.0, 7],
    "walls": "plain",
    "floor": "carpet",
    "openings": [
      { "wall": "north", "kind": "window", "full": true },
      { "wall": "south", "kind": "door" }
    ]
  },
  "objects": [
    { "id": "table", "asset": "conference-table", "at": "center", "seats": 12, "briefRef": "table" },
    { "id": "chair", "asset": "office-chair", "around": "table", "count": 12, "briefRef": "chairs" },
    { "id": "screen", "asset": "wall-screen", "against": "east", "briefRef": "screen" },
    { "id": "whiteboard", "asset": "whiteboard", "against": "east", "briefRef": "whiteboard" },
    { "id": "credenza", "asset": "credenza", "against": "east" },
    { "id": "plant", "asset": "plant-tall", "row": "west", "count": 2, "spacing": 3, "briefRef": "plants" }
  ],
  "animals": [],
  "lights": { "preset": "noon", "sources": [ { "kind": "ceiling-panels" } ] },
  "hero": { "along": "table", "lookAt": "screen" }
}
```

That's 6 entries for 18 objects: `around` makes the 12 chairs (`chair-1` … `chair-12`) and seats them at the table; `row` makes the two plants.

## Room

- `size`: `[width (x), height, depth (z)]` in metres. Real scale. Offices have a 2.8–3.0 m ceiling. A conference room for 12 is about 10 × 7 m; a meeting room for 4 about 4.5 × 4 m; a classroom for 30 about 9 × 7 m.
- Or leave `size` out and give `type` (and `capacity`): `{ "type": "classroom", "capacity": 30 }` sizes a classroom for 30 desks (9 × 10.5 m, 3.0 m ceiling; `height` overrides the ceiling).
- Walls are `north` (back, −z), `south` (front, +z), `east` (+x), `west` (−x).
- `walls`: `plain` (matte, the office default), `accent`, `wood` or `concrete`. `floor`: `wood`, `carpet` (mid-grey in offices), `tile`, `concrete`, `stone` or `tatami`. Colours come from the theme palette.
- `openings`: at least one `door`. Windows: `{ "wall": "north", "kind": "window", "count": 3 }` spreads windows along a wall; `{ "wall": "north", "kind": "window", "full": true }` makes the whole wall glass (a city view), with no other opening on that wall. What's outside comes from the brief's `outside` (`city` shows a skyline from an upper floor; `none` shows only sky). A room with no windows is fine.

## Objects

Every object has an `id`, an `asset` (a name from `list_assets`) and exactly one anchor:

| Anchor | Meaning |
| --- | --- |
| `against: "north"` | Back flush with that wall, facing into the room. Wall-mounted assets (screen, whiteboard) hang at their height above furniture, so a credenza can stand under a screen |
| `around: id` + `count` | `count` copies evenly around an object, facing it. A table with `seats` puts them at its seats |
| `row: "west"` + `count` | `count` copies in a line against that wall, `spacing` metres apart (default 0.1) |
| `grid: {}` + `facing` | Copies in rows and columns facing a wall or object (classroom desks): as many as the room's `capacity` or `grid.count`, with a front zone and aisles; see `get_guide("multi-room-layout")` |
| `leftOf` / `rightOf: id` | Beside another object (as seen from its front), same facing |
| `near: id` | The first free spot around another object |
| `on: id` | On another object's top surface (laptops on tables, plants on credenzas) |
| `at: "center" \| "door" \| "window" \| id` | At a named zone, or in front of an object |

- Copies made by `around` and `row` are named `<id>-1` … `<id>-n`; point other things at those, not at the base id. Each copy keeps the `briefRef`, so `count: 12` with `briefRef: "chairs"` covers `counts.chairs: 12`.
- `seats`: for `conference-table`, sizes it for that many (0.75 m per seat along each side, one at each end from 8 seats up). Give the same number to the chairs' `count`.
- `size`: `[width, depth]` for things that take a size (carpet, credenza), `[width, height]` for panels (wall-screen, whiteboard, glass-partition). `list_assets` marks them "takes size".
- `facing` (`"center"`, a wall, or an id) turns something toward a thing. Things against a wall always face the room.
- `briefRef`: the brief item id this object shows, or the `counts` name it counts towards. Every `user` item needs at least one object with its `briefRef`, and each count needs exactly that many objects.
- `tint`: an accent colour (`"#51708f"`) for the model's main material. One or two accents per room. For a white conference table top, tint the table `"#efeeea"`.

Office pieces: `conference-table` (takes seats), `office-chair`, `chair-modern`, `credenza`, `wall-screen`, `whiteboard`, `glass-partition`, `carpet`, `plant-tall`, `plant-small`, `laptop`, `monitor`, `floor-lamp-modern`, `sofa-modern`, `lounge-chair`, `coffee-table-glass`, `trash-can`.

## Animals

```json
{ "id": "dog", "animal": "dog", "at": "door", "facing": "center", "scale": 1, "tint": "#8a6a4a", "briefRef": "dog" }
```

`at` or `near`, plus optional `facing`, `clip` (the pose, default idle), `scale` (keep 0.7–1.3 unless the brief item says big or small) and `tint` (fur colour).

## Lights and hero

- `lights.preset`: `morning`, `noon`, `overcast`, `golden-hour`, `evening` or `night`. Match the brief's timeOfDay (day → `noon`). Day presets bring sun through the windows; evening and night add a warm room light.
- `lights.sources` (optional): `{ "kind": "ceiling-panels" }` (office light panels spread over the ceiling; use it in every office), `{ "kind": "wall-lamp", "against": "east" }`, `{ "kind": "lamp", "on": "desk" }`, `{ "kind": "candle", "on": "table" }`, `{ "kind": "fire", "in": "fireplace" }`.
- `hero`: the first view, with exactly one of:
  - `along: id` + `lookAt`: stand on an object's long axis at the far end and look down it ("down the table toward the screen"). Leave about 2.5 m of floor behind the end of the table for the camera.
  - `from: "door"` (or a landmark/id) + `lookAt`.
  - `behind: id` + `lookAt`: shoot past an object in the foreground.
  The camera stays 1.5 m clear of furniture and is chosen to show every mustShow item.

## Limits the build checks

- Furniture covers at most 35% of the floor; a 1.0 m path reaches the room from the door.
- Nothing floats or overlaps by more than 2 cm; wall-mounted things sit flush with their wall.
- Phone budget: under 100 draw calls and 300k triangles. Prefer fewer, larger pieces over clutter.
