# Room layout: writing scene.json

`scene.json` says what is in the room and how things relate; `build_world` turns relations into positions.
Plan from one `list_assets` call. Use only catalogue names; an unknown name fails with the closest matches.

## Room

```json
"room": { "size": [8, 3.4, 6.5], "walls": "wallpaper-dark-green", "floor": "boards",
          "openings": [{ "wall": "north", "kind": "window", "count": 2 }, { "wall": "south", "kind": "door" }] }
```

- `size`: width (x), height, depth (z) in metres. A sitting room is about 8 × 6.5 m with a 3.4 m ceiling.
- Walls: north (back), south, east, west. Exactly one door is needed; the reader enters through it.
- `walls`: wallpaper-dark-green, wallpaper-red, wallpaper-cream, panelled-oak, plaster-white.
- `floor`: boards, dark-boards, flagstone, carpet-red.

## Objects

Each object has an `id`, an `asset` and **exactly one** anchor:

| Anchor | Meaning |
| --- | --- |
| `"against": "east"` | back flush to that wall, facing into the room; several on one wall are spaced out |
| `"leftOf": "fireplace"` / `"rightOf"` | beside it, as seen from in front of it; with `"facing": "center"` it flanks it like a fireside chair |
| `"near": "armchair-holmes"` | next to it, on whichever side is free |
| `"on": "table"` | on its top surface (small things: letters, books, clocks, lamps) |
| `"at": "center"` / `"door"` / `"window"` / an id | at a landmark, or in front of that object |

Optional: `"facing"` (`"center"`, a wall, or an id), `"tint": "#rrggbb"` (recolours the main material),
`"canonRef": "props.letter"` (links it to the canon; needed for key props).

## Characters and animals

```json
{ "id": "king", "body": "barbarian", "clip": "Idle", "t": 0.4, "scale": 1.1, "ageGroup": "adult",
  "tints": { "body": "#2b2420", "arms": "#2b2420", "legs": "#4a3020", "cloak": "#1f2a5a" },
  "accessories": ["mask", "cloak", "coat"], "at": "door", "facing": "armchair-holmes", "canonRef": "characters.king" }
```

- People: `body` knight, mage, barbarian, rogue or rogue-hooded (pick by build; mage suits dresses and robes).
  `clip` and `t` pick a frozen pose (Idle, Cheer, Interact, Spellcast_Shoot…). `scale` is an extra height
  multiplier ("very tall" = 1.08); `build_world` says which range keeps each age group's height
  (child 1.00–1.45 m, teen 1.45–1.75 m, adult 1.55–1.95 m).
- `tints`: body, head, arms, legs, plus each accessory. Tint clothes from the canon.
- `accessories`: mask, hat, cloak, coat, cane, book, letter, glasses. A frock coat is `coat`.
- `"ghost": true` makes a pale, semi-transparent figure.
- Animals: `"body": "dog"` (or pug, cat, wolf, fox, bird, eagle, horse, cow, pig, sheep), `"clip": "Idle"`,
  `"tints": { "body": "#1e1c1a" }`, no accessories. `scale` stays 0.7–1.3 unless the canon says the animal is
  big or small.

## Lights and the hero shot

```json
"lights": { "preset": "gaslit-night", "sources": [{ "kind": "gas-lamp", "against": "west" }, { "kind": "fire", "in": "fireplace" }] },
"hero": { "behind": "armchair-watson", "lookAt": "door", "fov": 60 }
```

- Presets: gaslit-night, candlelit, overcast-day. Sources: gas-lamp (`against` a wall), fire (`in` the
  fireplace), candle and oil-lamp (`on` an object).
- `hero`: `behind` an object (it frames the foreground) or `from` a landmark (`"door"`) or id, and `lookAt` what
  the moment is about. The camera is placed automatically: 1.5 m clear of everything, characters facing it,
  canon key items in frame.

## Spacing rules (checked by build_world and test_world)

Keep 0.6 m between furniture pieces and a 1.0 m path from the door to every character; furniture may cover at
most 35% of the floor. Fewer, well-chosen pieces beat a crowded room. Put big pieces `against` walls first, then
flank and fill. Leave the space in front of the door free.
