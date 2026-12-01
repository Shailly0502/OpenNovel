# Fixing failed tests

`test_world` lists each failing check with what's wrong and a `Next:` hint. Change `scene.json`, call
`build_world`, then `test_world` again. At most 3 rounds; then tell the user plainly what still fails.

| Check | Fails when | What to change |
| --- | --- | --- |
| `canon.props.<id>` | a key prop is missing or hidden from the hero camera | add it with `canonRef`; or move it (`on` a table in view) or change `hero.behind` / `hero.lookAt` |
| `canon.characters.<id>.<item>` | a mustShow accessory is missing or hidden | add it to `accessories`; turn the character (`facing`) towards the hero side |
| `grounded` | something floats or sinks | put small things `on` a surface; don't stack furniture |
| `noOverlap` | furniture clips furniture, a character or a wall | move one of the pair (another wall, `near` instead of `leftOf`), or pick a smaller asset |
| `walkable` | no 1.0 m path from the door to every character | move furniture away from the door and from around characters; use fewer pieces |
| `floorSpace` | furniture covers more than 35% of the floor | remove pieces or use a bigger room |
| `characterHeight` | a person is outside their age group's heights | check `ageGroup`; keep `scale` inside the range `build_world` gave |
| `headRatio` | a head is too big for the body | use a body with a proportions preset (all people bodies have one) |
| `animalSize` | an animal is more than ±30% off its real size | keep `scale` 0.7–1.3, or add a canon fact that it is big or small |
| `heroClearance` | something is within 1.5 m of the hero camera | move it, or change `hero.behind` / `hero.from` |
| `heroFacing` | a character's back is the closest thing to the camera | turn them (`facing`), move them, or change the hero |
| `heroBrightness` | the shot is too dark or washed out, or a character is a black shape | lighten that character's tints; add a light source near them; or use a brighter preset |
| `budgets` | too many draw calls or triangles | remove clutter or pick simpler assets |
| `walk` | the reader can't walk in from the door | clear the space in front of the door |
| `load` / `noErrors` | the world didn't load or logged errors | probably our bug: rebuild once; if it repeats, tell the user |

Also look at the hero screenshot yourself: is it the right room, is it too empty, is the light right? A room
that passes every check can still feel wrong; fix that before publishing.
