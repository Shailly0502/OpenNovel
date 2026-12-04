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
| `space` | `interior` (one room), `building` (connected rooms) or `exterior` (a small outdoor site such as a temple and its grounds, with at most one hall you can walk into; not villages or larger areas yet) |
| `theme` | `modern-office`, `school`, `japanese-traditional`, `nature`, `generic`: the palette and which models `list_assets` offers |
| `place` | `type` with dashes (`conference-room`, `classroom`); `capacity` if given |
| `timeOfDay` | `morning`, `day`, `afternoon`, `golden-hour`, `evening`, `night` |
| `outside` | what the windows show (`city`, `garden`, `mountains`) or `none`; outdoors, the far view |
| `items` | everything the world must have: short `id`, the user's words in `what`, `source` `user` or `inferred` (+ `why`) |
| `standIn` | only when no catalogue model fits (check `search_assets` first): the visible object you use instead. Logged so we add the model. A stand-in never leaves something out; `save_brief` refuses that |
| `counts` | exact numbers (`"chairs": 12`); a count's name differs from every item id. Objects that count get `briefRef` set to it |

- Every thing named in a `user` item is checked on its own: "laptops, notepads and pens" needs a laptop, a notepad and a pen with that briefRef. `save_brief` lists what each item will be checked for. Search the catalogue (`search_assets`) before calling anything missing; small props exist (pen, spoon, sugar packets, mug rack, cup of coffee…).
- Interactivity only when the user asks for it ("blinds I can raise", "a mug I can pick up"); nothing is interactive by default and you never add it yourself. Put it on that `user` item: `{ "id": "blinds", "what": "roller blinds I can raise and lower", "source": "user", "interact": { "type": "toggle", "label": "raise/lower" } }`. Types: `toggle` (open/close, on/off), `slider` (bit by bit), `pickup` (carry and put down). `list_assets` lists which pieces can do what; if the piece can't do the asked-for type, use the nearest it can, write it in `interact.instead`, and tell the user.
- Don't pad: a few inferred items that make the place read right. Never drop or shrink a `user` item to fit a budget; only inferred ones may go.
- A room the user asked for ("a corridor") can be an item: give that room `briefRef`.
- No people. Animals only if asked or obvious. Real branded places become generic versions.

After saving, show the user the one-line summary and the live link, and let them correct it.
