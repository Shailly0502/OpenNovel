// The self-tests every world must run (runtime/selftests.js does the measuring inside the page), and what
// test_world tells Claude to do when one fails. Thresholds are listed here so the report and the docs agree.
import type { Check } from './playtest.ts';

export const REQUIRED_CHECKS = [
  'load',             // the world leaves 'loading' within 20 s
  'walk',             // holding W for 1.5 s from spawn moves the reader > 0.5 m
  'grounded',         // a ray down from each object's base finds a surface within 2 cm
  'noOverlap',        // solid footprints overlap < 2 cm; nothing pokes through walls
  'walkable',         // a 1.0 m path from spawn reaches the door and every character
  'floorSpace',       // furniture footprints ≤ 35% of the floor
  'characterHeight',  // people inside their age group: child 1.00–1.45, teen 1.45–1.75, adult 1.55–1.95 m
  'headRatio',        // head ÷ height ≤ 0.36 for teens and adults, 0.42 for children (toddler guard)
  'heroClearance',    // nothing within 1.5 m of the hero camera
  'heroFacing',       // the closest thing in the hero shot is not a character's back
  'heroBrightness',   // hero shot not too dark or washed out; no near-black character
  'animalSize',       // animals within ±30% of catalogue size unless the canon says otherwise
  'budgets',          // draw calls < 100, triangles < 300k
  'noErrors',         // no console or page errors, no failed model loads
] as const;
// canon.<item> checks are added per scene: one per key prop and per mustShow accessory.

// Any required check that didn't report is a failure in its own right.
export function withMissingChecks(checks: Record<string, Check>): Record<string, Check> {
  const out = { ...checks };
  if (!checks.load?.pass) return out;                      // nothing else could run
  for (const name of REQUIRED_CHECKS) {
    if (!out[name]) out[name] = { pass: false, detail: 'this self-test did not run (runtime/selftests.js is out of date?)' };
  }
  return out;
}

// The `next` hint for a failed check: what to change and which tool to call.
export function nextHint(name: string, c: Check): string {
  if (name.startsWith('canon.')) {
    return /missing|no "/.test(c.detail)
      ? 'Add it to scene.json with the right canonRef (or accessory) and call build_world again.'
      : 'Move the hero camera (hero.behind / hero.lookAt) or the object so it is in view, then call build_world again.';
  }
  switch (name) {
    case 'grounded': {
      const m = /(\S+) floats \d+ cm above (\S+)/.exec(c.detail);
      return m && m[2] !== 'the' ? `Put ${m[1]} \`on: ${m[2]}\` and call build_world again.` : 'Place floating items with `on:` a surface or on the floor, then call build_world again.';
    }
    case 'noOverlap': return 'Move one of each pair (another wall, leftOf/rightOf, or a smaller asset) and call build_world again.';
    case 'walkable': return 'Clear a 1.0 m path: move furniture away from the door and from around characters, then call build_world again.';
    case 'floorSpace': return 'Remove some furniture or use a bigger room, then call build_world again.';
    case 'characterHeight': return 'Check the character\'s ageGroup (child, teen, adult) and keep its scale inside the range build_world gives, then call build_world again.';
    case 'headRatio': return 'Use a body whose catalogue entry has a proportions preset, then call build_world again.';
    case 'heroClearance': return 'Move furniture or characters away from the hero camera, or change hero.behind / hero.from, then call build_world again.';
    case 'heroFacing': return 'Turn that character towards the hero camera (facing), or change hero.behind / hero.from, then call build_world again.';
    case 'heroBrightness': return /near-black/.test(c.detail) ? 'Lighten that character\'s tints or add a light source near them, then call build_world again.' : 'Use a brighter light preset or add light sources, then call build_world again.';
    case 'animalSize': return 'Keep the animal\'s scale within 0.7–1.3, or add a canon fact that says it is big or small, then call build_world again.';
    case 'budgets': return 'Remove some clutter objects or pick simpler assets, then call build_world again.';
    case 'load': case 'noErrors': return 'This is likely our bug, not yours: call build_world again once; if it still fails, tell the user.';
    case 'walk': return 'Something blocks the reader right at the door: move furniture away from it and call build_world again.';
    default: return 'Fix scene.json and call build_world again.';
  }
}
