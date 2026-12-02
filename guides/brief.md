# The brief

The user's request as a checklist. `save_brief` validates it. Items the user asked for become tests: they must be in the world and visible in the hero shot (or, in a building, the overview). Items you add are `inferred`, with a `why`.

```json
{
  "title": "Conference room for 12",
  "space": "interior",
  "theme": "modern-office",
  "place": { "type": "conference-room", "capacity": 12 },
  "timeOfDay": "evening",
  "outside": "city",
  "items": [
    { "id": "table",      "what": "conference table seating 12", "source": "user" },
    { "id": "screen",     "what": "large wall screen",           "source": "user" },
    { "id": "whiteboard", "what": "whiteboard",                  "source": "user" },
    { "id": "windows",    "what": "windows that open",           "source": "user" },
    { "id": "plants",     "what": "two tall plants",             "source": "inferred", "why": "modern office feel" }
  ],
  "counts": { "chairs": 12 },
  "mood": "calm, lit from inside",
  "heroShot": { "looking": "down the table toward the screen" }
}
```

| Field | What to put |
| --- | --- |
| `space` | `interior` (one room) or `building` (connected rooms). `exterior` can't be built yet |
| `theme` | `modern-office`, `school`, `japanese-traditional`, `nature`, `generic`: the palette and which models `list_assets` offers |
| `place` | `type` with dashes (`conference-room`, `classroom`); `capacity` if given |
| `timeOfDay` | `morning`, `day`, `afternoon`, `golden-hour`, `evening`, `night` |
| `outside` | what the windows show (`city`, `garden`, `mountains`) or `none` |
| `items` | everything the world must have: short `id`, the user's words in `what`, `source` `user` or `inferred` (+ `why`) |
| `standIn` | only when no catalogue model fits (check `search_assets` first): what you'll use instead. Logged so we add the model. Never drop an asked-for item |
| `counts` | exact numbers (`"chairs": 12`); a count's name differs from every item id. Objects that count get `briefRef` set to it |

- Don't pad: a few inferred items that make the place read right.
- A room the user asked for ("a corridor") can be an item: give that room `briefRef`.
- No people. Animals only if asked or obvious. Real branded places become generic versions.

After saving, show the user the one-line summary and the live link, and let them correct it.
