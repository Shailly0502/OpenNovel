// The live link before a world is published: what the build is doing right now (canon saved, building,
// testing, round 2 of 3), refreshing itself. After publish_world the same link serves the world.
const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

const STEPS: Record<string, string> = {
  canon: 'Canon saved. Claude is planning the room.',
  building: 'Building the room…',
  built: 'Room built. Testing comes next.',
  testing: 'Testing the room in a headless browser…',
  tested: 'Tested. Claude is checking the result.',
};

export function livePage(s: { id: string; title: string; room: string; status: string; rounds: number; lastPass: boolean | null; failing: string[]; hasHero: boolean }): string {
  const step = s.status === 'tested' && s.lastPass === false ? `Round ${s.rounds} of 3 failed. Claude is fixing it.` : STEPS[s.status] ?? s.status;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="5">
<title>${esc(s.title)} · being built</title>
<style>
  :root { --bg: #f6f3ee; --fg: #1f1b16; --muted: #6b6258; --card: #fff; --line: #e3ddd3; --accent: #8a5a2b; }
  @media (prefers-color-scheme: dark) { :root { --bg: #15130f; --fg: #eee7dc; --muted: #a39887; --card: #1f1c17; --line: #36302a; --accent: #d9a35c; } }
  body { margin: 0; padding: 32px 16px; background: var(--bg); color: var(--fg); font: 16px/1.5 Georgia, serif; }
  main { max-width: 560px; margin: 0 auto; background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 20px; }
  h1 { margin: 0 0 4px; font-size: 22px; font-weight: normal; } .room { color: var(--muted); font-style: italic; margin: 0 0 18px; }
  .step { font-size: 18px; color: var(--accent); } .meta { color: var(--muted); font-size: 14px; }
  ul { color: var(--muted); font-size: 14px; } img { width: 100%; border-radius: 8px; margin-top: 14px; }
</style></head>
<body><main>
  <h1>${esc(s.title)}</h1>
  <p class="room">${esc(s.room)}</p>
  <p class="step">${esc(step)}</p>
  <p class="meta">Scene ${esc(s.id)} · test rounds ${s.rounds} of 3 · this page refreshes itself; once the world is published it opens here.</p>
  ${s.failing.length ? `<ul>${s.failing.slice(0, 6).map(f => `<li>${esc(f)}</li>`).join('')}</ul>` : ''}
  ${s.hasHero ? '<img src="hero.png" alt="The latest test screenshot">' : ''}
</main></body></html>`;
}
