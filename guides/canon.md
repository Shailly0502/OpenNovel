# Writing the canon

The canon lists everything the room must contain. Every fact has exactly one origin:

- `"sources": ["ch01.p0040"]`: paragraph IDs from the book (from `research_scene` or `search_book`);
- `"inferred": true, "why": "…"`: filled from period knowledge, with the reason;
- `"source": "reader"`: something the user told you or corrected in the chat.

`save_canon` rejects a fact with no origin.

## Story-position rules

`research_scene` applies these already; follow them when you use `search_book`:

1. Look **inside the scene** first.
2. Then **before** it, for appearance and the room.
3. **After** it only for things that don't change (height, eye colour, the shape of the room). Mark those facts
   `"fromLater": true`.
4. **Never** use later facts for things that change: clothes, injuries, what's on the table, who is present.

## What to research

Who is present; the room; time of day; light sources; key props; and for each character their age group,
appearance, clothing and pose. Clothing matters: anything the canon says a character wears (coat, cloak, mask,
hat, glasses, cane) must be on the figure, and `build_world` warns if it isn't. Things carried are not worn.

## Schema

```json
{
  "scene":   { "book": "gutenberg-1661", "title": "The masked visitor",
               "span": ["ch01.p0021", "ch01.p0058"], "position": 0.012 },
  "room":    { "name": "221B Baker Street, sitting room", "timeOfDay": "night",
               "facts": [{ "fact": "windows look onto the street", "sources": ["ch01.p0011"] }] },
  "lights":  [{ "kind": "gaslight", "sources": ["ch01.p0011"] },
              { "kind": "fire", "inferred": true, "why": "March night, sitting room" }],
  "characters": [{
    "id": "king", "name": "The King of Bohemia",
    "facts": [{ "fact": "very tall", "sources": ["ch01.p0040"] },
              { "fact": "blue cloak lined with flame-coloured silk", "sources": ["ch01.p0040"] },
              { "fact": "black vizard mask", "sources": ["ch01.p0041"] }],
    "pose": "standing just inside the door",
    "ageGroup": "adult",
    "mustShow": ["mask", "cloak"]
  }],
  "props":   [{ "id": "letter", "name": "letter on thick pink paper", "sources": ["ch01.p0024"], "key": true }],
  "heroShot": { "from": "behind Watson's chair", "looking": "at the door" }
}
```

- `timeOfDay`: dawn, morning, day, afternoon, evening or night.
- `ageGroup`: child, teen or adult (default). Animals are characters too (`"name": "Nana"`), with no age group.
- `mustShow`: accessory names that must be visible in the hero shot (mask, hat, cloak, coat, cane, book,
  letter, glasses). Each becomes a self-test.
- `key: true` on a prop makes it a self-test too: it must exist in `scene.json` (with `canonRef`) and be
  visible from the hero camera. Use it for the one or two things the moment is about.
- Stand-ins and omissions are inferred facts that say so: `"the four-poster is shown with a double bed"`,
  `"the chain is not shown"`. They are logged so the catalogue grows where readers ask.

After `save_canon`, show the user a short summary, for example "From the book: mask, blue cloak, pink letter.
Inferred: fire, wallpaper colour." Apply corrections (as `source: "reader"` facts where the user supplied them).
