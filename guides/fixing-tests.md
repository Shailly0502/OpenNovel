# Fixing failed tests

`test_world` lists each failing check with what's wrong and a `Next:` hint. Change `scene.json`, call `build_world`, then `test_world` again. At most 3 rounds; then tell the user plainly what still fails.

| Check | Fails when | What to change |
| --- | --- | --- |
| `brief.<item>` | an item the user asked for is missing, or hidden from the hero camera | add an object with `briefRef: "<item>"` (a stand-in if nothing better, recorded in the brief's `standIn`); or move it into view, or change `hero.lookAt` / `hero.from` / `hero.behind` |
| `briefCounts` | a count doesn't match (11 chairs instead of 12) | give exactly that many objects `briefRef: "<count name>"`; if they don't fit, use a bigger room or a smaller asset, never fewer |
| `grounded` | something floats or sinks more than 2 cm | put small things `on` a surface; don't stack furniture |
| `noOverlap` | furniture clips furniture, an animal or a wall (`build_world` already moves free-standing pieces; this is what it couldn't) | move one of the pair to another wall, or pick a smaller asset or a bigger room |
| `walkable` | no 1.0 m path from the door into the room and to every animal (after `build_world` re-spaced what it could) | fewer or smaller pieces, or a bigger room |
| `floorSpace` | furniture covers more than 35% of the floor | remove pieces or use a bigger room |
| `animalSize` | an animal is more than ±30% off its real size | keep `scale` 0.7–1.3, or point its `briefRef` at an item that says it's big or small |
| `heroClearance` | something large fills the near third of the hero shot (more than 15% of the frame), or is within 0.6 m of the camera | move it, or change `hero.from` / `hero.behind` / `hero.along` |
| `heroBrightness` | the shot is too dark or blown out, or an asked-for item is near-black | lighten that item's `tint`; add a light source near it; or use a brighter preset |
| `budgets` | too many draw calls or triangles for a phone (the build already merges everything that doesn't move) | trim things you added (inferred) only; never remove or reduce what the user asked for. If it still fails, tell the user it's a limit of the tool |
| `walk` | the visitor can't walk in from the door | clear the space in front of the door |
| `load` / `noErrors` | the world didn't load or logged errors | probably our bug: rebuild once; if it repeats, tell the user |

Also look at the hero screenshot yourself against the brief: is it the right place, the right mood, is it too empty, is every asked-for item visible? A world that passes every check can still feel wrong; fix that before publishing.
