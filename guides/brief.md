# The brief

The brief is the user's request turned into a checklist. `save_brief` validates it. Items the user asked for become self-tests: they must be in the world and visible from the hero camera, or the test fails. Items you add are marked `inferred` with a reason.

## Example

```json
{
  "title": "Conference room for 12",
  "space": "interior",
  "theme": "modern-office",
  "place": { "type": "conference-room", "capacity": 12 },
  "timeOfDay": "day",
  "outside": "city",
  "items": [
    { "id": "table",      "what": "conference table seating 12", "source": "user" },
    { "id": "screen",     "what": "large wall screen",          "source": "user", "standIn": "dark wall panel" },
    { "id": "whiteboard", "what": "whiteboard",                 "source": "user" },
    { "id": "plants",     "what": "two tall plants",            "source": "inferred", "why": "modern office feel" }
  ],
  "counts": { "chairs": 12 },
  "mood": "bright, clean",
  "heroShot": { "looking": "down the table toward the screen" }
}
```

## Fields

| Field | What to put |
| --- | --- |
| `title` | A short name for the world |
| `space` | `interior` (one room) or `building` (several connected rooms). `exterior` can't be built yet |
| `theme` | `modern-office`, `school`, `japanese-traditional`, `nature` or `generic`. It sets the palette and which models `list_assets` offers |
| `place` | `type` in plain words with dashes (`conference-room`, `classroom`, `temple-hall`); `capacity` if the user gave one |
| `timeOfDay` | `morning`, `day`, `afternoon`, `golden-hour`, `evening` or `night` |
| `outside` | What's seen beyond the windows (`city`, `garden`, `mountains`), or `none` |
| `items` | Every thing the world must have. `id` is a short lowercase name; `what` says it in plain words |
| `source` | `user` if they asked for it (it must show), `inferred` if you chose it (needs `why`) |
| `standIn` | When the catalogue has no real model, what you'll use instead ("dark wall panel"). It's logged so the catalogue grows. Never drop an asked-for item |
| `counts` | Exact numbers to check (`"chairs": 12`). A count's name must differ from every item id |
| `mood`, `heroShot.looking` | Optional; they guide the light and the hero camera |

## Rules

- Everything the user explicitly asked for is a `user` item. Keep their words in `what`.
- Don't pad the brief: add only what makes the place read right (a few inferred items).
- Numbers the user gave go in `counts` (seats, desks, lockers), not in items. Every object that counts gets `briefRef` set to the count's name in scene.json.
- A room the user asked for ("a corridor", "two classrooms") can be an item: give that room `briefRef` in scene.json.
- No people. Animals only if the user asked or the place obviously has them (koi in a temple pond).
- For a real, branded place, make a generic version ("a Japanese temple", not a copy of a specific trademarked one).

After saving, show the user the one-line summary and the live link, and let them correct it.
