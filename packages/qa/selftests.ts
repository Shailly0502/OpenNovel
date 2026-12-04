// The self-tests every world must run (runtime/selftests.js does the measuring inside the page), and what
// test_world tells Claude to do when one fails. Thresholds are listed here so the report and the docs agree.
import type { Check } from './playtest.ts';

export const REQUIRED_CHECKS = [
  'load',             // the world leaves 'loading' within 20 s (the playtest's own check)
  'walk',             // holding W for 1.5 s from spawn moves the visitor > 0.5 m (the playtest's own check)
  'grounded',         // nothing floats or sinks more than 2 cm
  'noOverlap',        // solid footprints overlap < 2 cm; nothing pokes through walls
  'walkable',         // a 1.0 m path from spawn reaches the door and every animal
  'floorSpace',       // furniture footprints ≤ 35% of the floor
  'heroClearance',    // nothing large fills the near third of the hero shot (> 15% of the frame), nothing within 0.6 m
  'heroBrightness',   // hero shot not too dark or blown out; no mustShow item near-black
  'animalSize',       // animals within ±30% of catalogue size unless the brief says otherwise
  'budgets',          // draw calls < 100, triangles < 300k (rooms)
  'noVoid',           // windows: sky dome around every camera; downward views through windows meet scenery
  'roomsConnected',   // buildings: rooms apart, doorways lined up on both sides, every room reachable on foot
  'stairs',           // stairs: risers ≤ 0.19 m, treads ≥ 0.25 m, 2.0 m headroom, foot and top reached on foot
  'noErrors',         // no console or page errors, no failed model loads
] as const;
// Exteriors add these (docs/ARCHITECTURE.md, Verification).
export const EXTERIOR_CHECKS = [
  'containment',      // on foot from spawn the visitor stays inside the walkable area
  'edgeVisible',      // a visible edge object along the whole boundary (no invisible walls)
] as const;
// Per scene, from the brief: brief.<item> for every mustShow item, and briefCounts when the brief has counts.

// Any required check that didn't report is a failure in its own right.
export function withMissingChecks(checks: Record<string, Check>, briefChecks: string[] = [], exterior = false): Record<string, Check> {
  const out = { ...checks };
  if (!checks.load?.pass) return out;                      // nothing else could run
  for (const name of [...REQUIRED_CHECKS, ...(exterior ? EXTERIOR_CHECKS : []), ...briefChecks]) {
    if (!out[name]) out[name] = { pass: false, detail: 'this self-test did not run (runtime/selftests.js is out of date?)' };
  }
  return out;
}

// The `next` hint for a failed check: what to change and which tool to call.
export function nextHint(name: string, c: Check): string {
  if (name.startsWith('brief.')) {
    const absent = /: no (.+) in the world/.exec(c.detail);
    if (absent) return `Add ${absent[1].split(', no ').join(', ')} with briefRef "${name.slice(6)}" (search_assets finds each by name; on: a table with arrangement scatter or atSeats), then call build_world again.`;
    return /missing/.test(c.detail)
      ? `Add an object with briefRef "${name.slice(6)}" to scene.json (a stand-in if the catalogue has nothing better, recorded in the brief's standIn) and call build_world again.`
      : 'Move the hero camera (hero.lookAt / hero.behind / hero.from) or the object so it is in view, then call build_world again.';
  }
  switch (name) {
    case 'briefCounts': return 'Make the number of objects with that briefRef match the brief exactly (add or remove some), then call build_world again.';
    case 'grounded': {
      const m = /(\S+) floats \d+ cm above (\S+)/.exec(c.detail);
      return m && m[2] !== 'the' ? `Put ${m[1]} \`on: ${m[2]}\` and call build_world again.` : 'Place floating items with `on:` a surface or on the floor, then call build_world again.';
    }
    case 'noOverlap': return 'Move one of each pair (another wall, leftOf/rightOf, or a smaller asset) and call build_world again.';
    case 'walkable': return 'Clear a 1.0 m path: move furniture away from the door and from around animals, then call build_world again.';
    case 'floorSpace': return 'Remove some furniture or use a bigger room, then call build_world again.';
    case 'heroClearance': return 'Something big sits right in front of the hero camera: move it, or change hero.from / hero.behind / hero.along, then call build_world again.';
    case 'heroBrightness': return /near-black/.test(c.detail) ? 'Give that item a lighter tint or add a light source near it, then call build_world again.'
      : /washed out/.test(c.detail) ? 'Use a softer preset (overcast, golden-hour), a darker floor or wall finish (wood, accent), or a deeper accent tint, then call build_world again.'
      : 'Use a brighter light preset (morning, noon) or add light sources, then call build_world again.';
    case 'animalSize': return 'Keep the animal\'s scale within 0.7–1.3, or point its briefRef at a brief item that says it is big or small, then call build_world again.';
    case 'roomsConnected': return /overlap/.test(c.detail) ? 'This is likely our bug (the floor plan), not yours: call build_world again once; if it still fails, tell the user.' : 'Clear the doorways (keep furniture away from them) so every room can be reached, then call build_world again.';
    case 'containment': case 'edgeVisible': return 'This is likely our bug (the edge or collision), not yours: call build_world again once; if it still fails, tell the user.';
    case 'stairs': return /walk to the foot|step off/.test(c.detail) ? 'Keep furniture away from the foot and the top of the stairs (1.2 m clear), then call build_world again.' : 'This is likely our bug (the stairs), not yours: call build_world again once; if it still fails, tell the user.';
    case 'noVoid': return 'This is likely our bug (the backdrop or sky), not yours: call build_world again once; if it still fails, tell the user.';
    case 'budgets': return 'Trim only things you added yourself (source inferred), then call build_world again. Never remove or reduce what the user asked for; if it still fails, tell the user it is a limit of the tool.';
    case 'load': case 'noErrors': return 'This is likely our bug, not yours: call build_world again once; if it still fails, tell the user.';
    case 'walk': return 'Something blocks the visitor right at the door: move furniture away from it and call build_world again.';
    default: return 'Fix scene.json and call build_world again.';
  }
}
