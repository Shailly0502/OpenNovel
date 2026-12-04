# Interior layout (scene.json for one room)

Describe where things go with relations; our layout code computes positions. Never give coordinates. It also clears problems itself: if furniture overlaps or blocks the walking path, `build_world` moves the free-standing pieces (a table with its chairs, plants) and says what it moved, so you don't rebuild for that.

## Example: conference room for 12, city view, evening

```json
{
  "room": { "size": [10, 3.0, 7], "walls": "plain", "floor": "carpet",
    "openings": [ { "wall": "north", "kind": "window", "count": 3, "open": 0.5, "briefRef": "windows" },
                  { "wall": "south", "kind": "door" } ] },
  "objects": [
    { "id": "table", "asset": "conference-table", "at": "center", "seats": 12, "briefRef": "table" },
    { "id": "chair", "asset": "office-chair", "around": "table", "count": 12, "briefRef": "chairs" },
    { "id": "screen", "asset": "wall-screen", "against": "east", "briefRef": "screen" },
    { "id": "credenza", "asset": "credenza", "against": "east" },
    { "id": "whiteboard", "asset": "whiteboard", "against": "east", "briefRef": "whiteboard" },
    { "id": "curtains", "asset": "curtains", "against": "north", "params": { "state": "open" }, "tint": "#c9a27a" },
    { "id": "plant", "asset": "plant-snake", "row": "south", "count": 2, "spacing": 3, "briefRef": "plants" }
  ],
  "animals": [],
  "lights": { "preset": "evening", "sources": [ { "kind": "ceiling-panels" } ] },
  "hero": { "along": "table", "lookAt": "screen" }
}
```

`around` makes `chair-1` … `chair-12` at the table's seats; `row` makes the two plants; the curtains become one pair per window (`curtains-1` … `curtains-3`).

## Room

- `size`: `[width (x), height, depth (z)]` m. Offices 2.8–3.0 m high; 12 people ≈ 10 × 7 m, 4 people ≈ 4.5 × 4 m. Or `type` + `capacity` instead of `size`.
- Walls: `north` (−z), `south` (+z), `east` (+x), `west` (−x). `walls`: plain / accent / wood / concrete. `floor`: wood / carpet / tile / concrete / stone / tatami.
- `openings`: at least one `door`. Windows: `{ "wall", "kind": "window", "count" }`; `"full": true` makes the whole wall glass (no other opening on it). `"open": 0–1` gives windows that open (0.5–0.7 reads clearly open); `"briefRef"` makes them a brief item. The view outside comes from the brief's `outside`.

## Objects

Each has `id`, `asset` (from `list_assets`) and exactly one anchor:

| Anchor | Meaning |
| --- | --- |
| `against: wall` | back to that wall. Wall-mounted assets (screen, boards, wall-cabinet) hang above furniture |
| `around: id` + `count` | copies facing a table, at its seats |
| `row: wall` + `count` | copies in a line on that wall, `spacing` m apart (0 for counters side by side) |
| `leftOf` / `rightOf: id` | beside it, same facing (a fridge `rightOf` the last counter) |
| `near: id` | first free spot next to it |
| `on: id` | on its top (coffee machine on a counter, laptop on a table) |
| `at: center / door / window / id` | at that place |

- Small things `on` a surface take `count` and an `arrangement` (positions and small turns are worked out for you, the same on every build):
  - `"row"` (default): spread along the top.
  - `"atSeats"`: at the edge in front of each chair, facing it; `seats: [1, 3, 5]` picks seats (default: every seat). Several things for one seat sit side by side: `{ "id": "laptop", "asset": "laptop", "on": "table", "arrangement": "atSeats", "seats": [1, 3, 5] }`, then the same with `notepad` and `pen`.
  - `"scatter"`: random spots on the top, apart, turned a little: `{ "id": "cup", "asset": "cup-saucer", "on": "ctable-1", "arrangement": "scatter", "count": 3 }`.
  - `"cluster"`: a tight group at `anchor` left-end / right-end / front-edge / back-edge / center or a corner: `{ "id": "spoon", "asset": "spoon", "on": "counter-3", "arrangement": "cluster", "anchor": "left-end", "count": 3 }`.
- Copies are `<id>-1` … `<id>-n`; point at those, not the base id. Each copy keeps `briefRef`, so `count: 12` covers `counts.chairs: 12`.
- `seats` (conference-table): sizes it; give chairs the same `count`. `size`: `[w, d]` (carpet, credenza) or `[w, h]` (screen, boards).
- `params`: named settings `list_assets` shows in brackets, e.g. curtains `{ "state": "half" }`, blinds `{ "state": "closed", "type": "roller" }`, window `{ "open": 0.6 }`.
- `curtains` / `blinds` `against` a wall hang over every window of that wall, sized to each. `window` (asset) `against` a wall, with `count`, adds windows that cut their own hole.
- `interact` (only for brief items the user made interactive): copy the item's `{ "type": … }` onto its objects. Windows and the outside door take it on their opening: `{ "wall": "south", "kind": "door", "briefRef": "door", "interact": { "type": "toggle" } }`. Everything is checked in its starting state; visitors change it with E (a button on phones).
- `facing`: center, a wall or an id. `tint`: accent colour (`"#51708f"`), 1–2 per room; on curtains it colours the fabric, on chairs the upholstery.
- `briefRef`: the brief item or count it shows. Every `user` item needs one.

Office: conference-table, office-chair, chair-modern, credenza, wall-screen, whiteboard, glass-partition, carpet, plant-snake, plant-leafy, plant-pothos, plant-tall, laptop, monitor, printer, sofa-modern, lounge-chair. Coffee point: kitchen-counter (row), kitchen-sink, coffee-machine, kettle, mug, mug-coffee, cup-saucer, mug-rack, sugar-caddy, sugar-packet, spoon, microwave, fridge, wall-cabinet, bar-counter, bar-stool, cafe-table. Desk things: laptop, notepad, pen, pencil, paper-stack, monitor. Walls: picture-frame, wall-shelf-books.

## Lights and hero

- `lights.preset`: morning, noon, overcast, golden-hour, evening (dusk outside, warm low sun, lit room), night. Day → noon.
- `sources`: `{ "kind": "ceiling-panels" }` in every office; also `wall-lamp` (`against`), `lamp` / `candle` (`on`), `fire` (`in`).
- `hero` needs `lookAt` and one of `along: id` (down a table; leave ~2.5 m behind its end), `from: door / id`, `behind: id`.

Limits: furniture ≤ 35% of the floor; nothing floats; under 100 draw calls on a phone, so prefer fewer, larger pieces.
