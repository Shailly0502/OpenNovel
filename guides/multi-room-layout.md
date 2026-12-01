# Multi-room layout (buildings)

For several connected rooms (a school wing, an office floor), scene.json has a `building` instead of a `room`: the rooms and how they connect. Our floor-plan solver places the rooms so connected rooms share a wall, cuts a doorway where they connect, and keeps outside doors and windows on outer walls. You never place rooms yourself.

Save the brief with `space: "building"`.

## Example: two classrooms, a corridor and a staircase

```json
{
  "building": {
    "height": 3.0, "walls": "plain", "floor": "wood",
    "rooms": [
      { "id": "class-a", "type": "classroom", "capacity": 24, "briefRef": "classroom-a", "openings": [ { "wall": "north", "kind": "window", "count": 3 } ] },
      { "id": "class-b", "type": "classroom", "capacity": 24, "briefRef": "classroom-b", "openings": [ { "wall": "north", "kind": "window", "count": 3 } ] },
      { "id": "corridor", "type": "corridor", "size": [20, 2.8], "floor": "tile", "briefRef": "corridor",
        "openings": [ { "wall": "west", "kind": "door" }, { "wall": "south", "kind": "window", "count": 4 } ] },
      { "id": "stairwell", "type": "stairwell", "floor": "tile" }
    ],
    "connections": [
      { "from": "class-a", "to": "corridor", "via": "door" },
      { "from": "class-b", "to": "corridor", "via": "door" },
      { "from": "corridor", "to": "stairwell", "via": "opening" }
    ]
  },
  "objects": [
    { "id": "board-a", "room": "class-a", "asset": "blackboard", "against": "east", "briefRef": "blackboards" },
    { "id": "desk-a", "room": "class-a", "asset": "student-desk", "grid": {}, "facing": "board-a", "briefRef": "desk-sets" },
    { "id": "lockers", "room": "corridor", "asset": "lockers", "row": "north", "count": 4, "spacing": 0.05, "briefRef": "lockers" },
    { "id": "stairs", "room": "stairwell", "asset": "staircase", "against": "north", "briefRef": "staircase" }
  ],
  "lights": { "preset": "noon", "sources": [ { "kind": "ceiling-panels" } ] },
  "hero": { "room": "class-a", "from": "cubbies-a", "lookAt": "board-a" }
}
```

## Rooms

- `id`, and a `type`: `classroom`, `corridor`, `stairwell`, `office`, `meeting-room`, `conference-room`, `hall`, `kitchen`, `library`, `bedroom`, `temple-hall` or `room`.
- `size: [width, depth]` in metres, or leave it out: the type gives a sensible size, and a classroom's `capacity` sizes it for that many desks (24 → 9 × 9 m, 30 → 9 × 10.5 m). The building's `height` is every room's ceiling (3.0 m for schools and offices).
- `walls` and `floor` override the building's finishes (corridors and stairwells look right in `tile`).
- `openings`: only the room's own windows and outside doors. One room needs an outside door: the visitor enters there. Doorways between rooms come from `connections`; don't add them.
- `briefRef` on a room makes the room itself a brief item ("a corridor", "two classrooms").
- Up to 12 rooms. A corridor with rooms along it works best: list the corridor's connections and the solver lines the rooms up along its long sides.

## Connections

`{ "from": "class-a", "to": "corridor", "via": "door" }`: a 1.2 m doorway (frame, no door leaf). `"via": "opening"` makes a 2 m opening. Rooms that connect must be able to share at least 1.8 m of wall (2.6 m for an opening), clear of their windows. Every room must be reachable from the others.

## Objects in a building

Every object and animal has `room`; relations (`against`, `near`, `on`, `around`, `grid`…) work inside its room, with that room's walls.

- `grid: {}` with `facing` (an object such as the blackboard, or a wall) fills the room with desks in rows and columns: as many as the room's `capacity` (or `grid.count`), a 2 m front zone, 0.6 m aisles, and doorways kept clear. `grid.cols`, `grid.aisle` and `grid.rowGap` override the defaults.
- Put the blackboard on a wall without windows; the teacher's desk `rightOf` (or `leftOf`) the blackboard; cubbies `against` the back wall; a `wall-clock` against the front wall hangs above the board.
- `staircase` goes `against` a wall of the stairwell (it climbs towards that wall). Visitors can't climb it: there's no upper floor yet.

## Hero and views

- `hero.room` is the room the first view is in (default: the room of `lookAt`). `lookAt` and `from` / `behind` / `along` refer to things in that room.
- Brief items in other rooms are checked from the building overview: a top-down cutaway with the ceilings hidden, shown as the second orbit view. Keep them away from walls that would hide them seen from above (tall things hug walls fine).

## School pieces

`student-desk` (desk with chair, for `grid`), `blackboard` (wall-mounted, takes size), `whiteboard`, `wall-clock`, `lockers` (takes size: the doors follow the width), `cubbies` (takes size), `staircase` (takes size), `desk` (teacher's desk), `bookcase-books`, `plant-tall`, `office-chair`, `chair-modern`.
