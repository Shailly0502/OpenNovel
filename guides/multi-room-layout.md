# Multi-room layout (buildings)

For several connected rooms, scene.json has a `building` instead of a `room`. Our floor plan places the rooms so connected ones share a wall and cuts the doorways; you never place rooms. Save the brief with `space: "building"`. Everything in `get_guide("interior-layout")` about objects, params, lights and hero applies inside each room.

## Example: conference room with a coffee room

```json
{
  "building": { "height": 3.0, "walls": "plain", "floor": "carpet",
    "rooms": [
      { "id": "conf", "type": "conference-room", "size": [12, 7], "briefRef": "conference-room",
        "openings": [ { "wall": "north", "kind": "window", "count": 4, "open": 0.6, "briefRef": "windows" } ] },
      { "id": "coffee", "type": "kitchen", "size": [8, 6], "floor": "wood", "briefRef": "coffee-room",
        "openings": [ { "wall": "south", "kind": "door" } ] }
    ],
    "connections": [ { "from": "conf", "to": "coffee", "via": "door" } ] },
  "objects": [
    { "id": "table", "room": "conf", "asset": "conference-table", "at": "center", "seats": 12, "briefRef": "table" },
    { "id": "chair", "room": "conf", "asset": "office-chair", "around": "table", "count": 12, "briefRef": "chairs" },
    { "id": "tv", "room": "conf", "asset": "wall-screen", "against": "east", "briefRef": "tv" },
    { "id": "curtains", "room": "conf", "asset": "curtains", "against": "north", "params": { "state": "open" } },
    { "id": "ctable-1", "room": "coffee", "asset": "conference-table", "seats": 4, "at": "center" },
    { "id": "ctable-2", "room": "coffee", "asset": "conference-table", "seats": 4, "rightOf": "ctable-1" },
    { "id": "cchair-a", "room": "coffee", "asset": "chair-modern", "around": "ctable-1", "count": 4 },
    { "id": "cchair-b", "room": "coffee", "asset": "chair-modern", "around": "ctable-2", "count": 4 },
    { "id": "counter", "room": "coffee", "asset": "kitchen-counter", "row": "north", "count": 3, "spacing": 0 },
    { "id": "coffee-machine", "room": "coffee", "asset": "coffee-machine", "on": "counter-2", "briefRef": "coffee-machine" },
    { "id": "fridge", "room": "coffee", "asset": "fridge", "rightOf": "counter-3" }
  ],
  "lights": { "preset": "evening", "sources": [ { "kind": "ceiling-panels" } ] },
  "hero": { "room": "conf", "along": "table", "lookAt": "tv" }
}
```

## Rooms and connections

- Each room: `id`, `type` (free text; these get a default size: classroom, corridor, stairwell, office, meeting-room, conference-room, hall, kitchen, library, bedroom, living-room, bathroom, shop, ward, nave, chapel, tower, temple-hall, room), and `size: [width, depth]` or none (the type sizes it; a classroom's `capacity` sizes it for that many desks). The building's `height` is every ceiling.
- `walls` / `floor` override the building's. `briefRef` makes the room itself a brief item.
- `openings`: only the room's own windows and outside doors. One room needs an outside door (the visitor's way in). Doorways between rooms come from `connections`: `{ "from", "to", "via": "door" }` (1.2 m) or `"opening"` (2 m). Every room must be reachable.
- A doorway is a plain gap unless the user wants a door: `{ "from": "conf", "to": "coffee", "via": "door", "door": { "style": "glass", "briefRef": "door", "interact": { "type": "toggle" } } }` hangs a hinged door (plain or glass) in it, on the `from` room's side; `interact` only if the user asked to open it.
- Up to 12 rooms. A corridor with rooms along it works best.

## Upper floors

- A room's `level`: 0 the ground (default), 1 the first floor, 2 the second (at most three storeys). Every storey is the building's `height`. Rooms on a level stand inside the floor below (no overhangs); outside doors only on level 0.
- Stairs join rooms one level apart: `{ "from": "stairwell", "to": "landing", "via": "stairs" }` (`from` the lower room). The flight stands in the lower room against a wall, under a hole with a railing in the upper room's floor: one straight flight when the room is long enough (about 6.9 m for a 3 m storey), else two flights with a half landing (about 4.6 × 2.7 m), so a stairwell of 4 × 6 m works. No door, `briefRef` or `interact` on stairs; give the stairwell room the `briefRef`.
- Rooms on the same level join with `door` / `opening` as usual; a room reached only by stairs is fine.
- Keep furniture away from the foot and the top of the stairs: `build_world` keeps them clear and reports what it moved.
- The overview shows the ground floor; `floor-1` / `floor-2` show the storeys above (everything over them cut away).

```json
"rooms": [ …, { "id": "stairwell", "type": "stairwell", "briefRef": "staircase" },
  { "id": "landing", "type": "stairwell", "level": 1 },
  { "id": "class-c", "type": "classroom", "capacity": 24, "level": 1 } ],
"connections": [ …, { "from": "stairwell", "to": "landing", "via": "stairs" }, { "from": "class-c", "to": "landing", "via": "door" } ]
```

## Objects

Every object and animal has `room`; relations stay inside it. Free-standing pieces that crowd a room are spaced out by `build_world` itself (it reports what it moved).

- Classrooms: `blackboard` `against` a wall without windows, `student-desk` with `grid: {}` and `facing` the board (fills the room to its `capacity`, aisles and doorways kept clear), the teacher's `desk` `rightOf` the board, `cubbies` against the back wall, a `wall-clock` against the front wall.
- A `staircase` prop only for stairs that lead nowhere you can go; real stairs are a `stairs` connection (above).
- Brief items in rooms other than `hero.room` are checked from the overview (a top-down cutaway): keep them out from under tall pieces.

School pieces: student-desk, blackboard, whiteboard, wall-clock, lockers (size), cubbies (size), staircase (size), desk, bookcase-books, plant-tall, office-chair, chair-modern.
