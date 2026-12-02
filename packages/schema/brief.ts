// The brief: the user's request turned into a checklist (docs/ARCHITECTURE.md, "The brief").
// save_brief validates with this. Items the user asked for are `mustShow` and become self-tests (brief.<id>);
// items Claude chose are `inferred` with a reason. `counts` are checked exactly (briefCounts).
import { z } from 'zod';

export const THEMES = ['modern-office', 'school', 'japanese-traditional', 'nature', 'generic'] as const;
export type Theme = (typeof THEMES)[number];
export const SPACES = ['interior', 'building', 'exterior'] as const;
export const TIMES_OF_DAY = ['morning', 'day', 'afternoon', 'golden-hour', 'evening', 'night'] as const;

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'ids are lowercase words joined by "-", e.g. "table" or "wall-screen"');

const Item = z.strictObject({
  id: Id,
  what: z.string().min(2),                         // in plain words: "conference table seating 12"
  source: z.enum(['user', 'inferred']),
  mustShow: z.boolean().optional(),                // user items are always mustShow
  why: z.string().min(3).optional(),               // required for inferred items
  standIn: z.string().min(2).optional(),           // what is used because the catalogue has no real one
  // only when the user asks for it: what the visitor can do with this item. `instead` says what was used when the
  // piece can't do the asked-for interaction (like a stand-in), so the user is told.
  interact: z.strictObject({
    type: z.enum(['toggle', 'pickup', 'slider']),
    label: z.string().min(2).max(30).optional(),   // e.g. "open/close"
    instead: z.string().min(2).optional(),
  }).optional(),
}).superRefine((item, ctx) => {
  if (item.source === 'inferred' && !item.why) ctx.addIssue({ code: 'custom', path: ['why'], message: 'an inferred item needs a `why`' });
  if (item.source === 'user' && item.mustShow === false) {
    ctx.addIssue({ code: 'custom', path: ['mustShow'], message: 'the user asked for this, so it must be shown; use a stand-in (`standIn`) if the catalogue has no real one' });
  }
  if (item.source === 'inferred' && item.interact) {
    ctx.addIssue({ code: 'custom', path: ['interact'], message: 'only things the user asked to be interactive get interact; nothing is interactive by default' });
  }
  if (item.source === 'inferred' && item.mustShow) {
    ctx.addIssue({ code: 'custom', path: ['mustShow'], message: 'only items the user asked for are mustShow; set source: "user" if they did' });
  }
}).transform(item => ({ ...item, mustShow: item.source === 'user' }));

export const Brief = z.strictObject({
  title: z.string().min(2),
  space: z.enum(SPACES),
  theme: z.enum(THEMES),
  place: z.strictObject({
    type: z.string().min(2),                       // conference-room, classroom, temple-courtyard…
    capacity: z.number().int().positive().optional(),
  }),
  timeOfDay: z.enum(TIMES_OF_DAY),
  outside: z.string().min(2).optional(),           // what is seen beyond: city, schoolyard, mountains, none
  items: z.array(Item).min(1),
  counts: z.record(Id, z.number().int().min(0)).default({}),
  mood: z.string().min(2).optional(),
  heroShot: z.strictObject({ looking: z.string().min(2) }).optional(),
}).superRefine((brief, ctx) => {
  const seen = new Set<string>();
  brief.items.forEach((item, i) => {
    if (seen.has(item.id)) ctx.addIssue({ code: 'custom', path: ['items', i, 'id'], message: `duplicate id "${item.id}"` });
    seen.add(item.id);
  });
  for (const key of Object.keys(brief.counts)) {
    if (seen.has(key)) ctx.addIssue({ code: 'custom', path: ['counts', key], message: `"${key}" is both an item id and a count; give the count its own name (e.g. "chairs")` });
  }
});

export type Brief = z.infer<typeof Brief>;
export type BriefItem = Brief['items'][number];

// Self-test names the brief adds to every world: brief.<id> for each mustShow item, briefCounts if any counts.
export function briefChecks(brief: Brief): string[] {
  return [...brief.items.filter(i => i.mustShow).map(i => `brief.${i.id}`), ...(Object.keys(brief.counts).length ? ['briefCounts'] : [])];
}

// The one-line summary Claude shows the user after save_brief.
export function briefSummary(brief: Brief): string {
  const counts = Object.entries(brief.counts).map(([k, n]) => `${n} ${k}`);
  const asked = brief.items.filter(i => i.source === 'user').map(i => i.what);
  const parts = [brief.title, ...counts, ...asked, brief.outside && brief.outside !== 'none' ? `${brief.outside} view` : '', brief.timeOfDay];
  return [...new Set(parts.filter(Boolean))].join(', ');
}
