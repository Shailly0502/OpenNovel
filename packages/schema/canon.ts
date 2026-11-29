// Scene canon: everything the room must contain, each fact with its source paragraphs.
// save_canon validates with this and rejects any fact that has no origin: `sources`, `inferred: true` or
// `source: "reader"`.
import { z } from 'zod';

export const ParagraphId = z.string().regex(/^ch\d+\.p\d+$/, 'paragraph IDs look like "ch03.p0127"');

const Id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'ids are lowercase words joined by "-", e.g. "king" or "armchair-holmes"');

// Every fact has one of three origins: `sources` (paragraph IDs from an indexed book), `inferred: true` with a
// `why`, or `source: "reader"` (the user supplied or corrected it in the chat). Stand-in models are recorded as
// inferred ("harpsichord shown with piano model").
// `fromLater` marks a fact found after the scene; only allowed for things that don't change.
const sourced = <T extends z.ZodRawShape>(shape: T) =>
  z.strictObject({
    ...shape,
    sources: z.array(ParagraphId).min(1).optional(),
    inferred: z.literal(true).optional(),
    why: z.string().min(3).optional(),
    source: z.literal('reader').optional(),
    fromLater: z.boolean().optional(),
  }).superRefine((value, ctx) => {
    const v = value as { sources?: string[]; inferred?: true; why?: string; source?: 'reader' };
    const hasSources = Array.isArray(v.sources) && v.sources.length > 0;
    if (!hasSources && v.inferred !== true && v.source !== 'reader') {
      ctx.addIssue({ code: 'custom', message: 'needs `sources` (paragraph IDs), `inferred: true` with a `why`, or `source: "reader"`' });
    }
    if (v.inferred === true && !v.why) {
      ctx.addIssue({ code: 'custom', path: ['why'], message: 'an inferred fact needs a `why`' });
    }
  });

export const Fact = sourced({ fact: z.string().min(2) });

export const Canon = z.strictObject({
  scene: z.strictObject({
    book: z.string().regex(/^gutenberg-\d+$/, 'book looks like "gutenberg-1661"'),
    title: z.string().min(2),
    span: z.tuple([ParagraphId, ParagraphId]),
    position: z.number().min(0).max(1),
  }),
  room: z.strictObject({
    name: z.string().min(2),
    timeOfDay: z.enum(['dawn', 'morning', 'day', 'afternoon', 'evening', 'night']),
    facts: z.array(Fact),
  }),
  lights: z.array(sourced({ kind: z.string().min(2) })).min(1),
  characters: z.array(z.strictObject({
    id: Id,
    name: z.string().min(1),
    facts: z.array(Fact),
    pose: z.string().min(2),
    ageGroup: z.enum(['child', 'teen', 'adult']).default('adult'),
    mustShow: z.array(z.string().min(2)).default([]),
  })),
  props: z.array(sourced({
    id: Id,
    name: z.string().min(2),
    key: z.boolean().optional(),
  })),
  heroShot: z.strictObject({ from: z.string().min(2), looking: z.string().min(2) }),
}).superRefine((canon, ctx) => {
  const seen = new Set<string>();
  for (const [kind, list] of [['characters', canon.characters], ['props', canon.props]] as const) {
    list.forEach((item, i) => {
      if (seen.has(item.id)) ctx.addIssue({ code: 'custom', path: [kind, i, 'id'], message: `duplicate id "${item.id}"` });
      seen.add(item.id);
    });
  }
});

export type Canon = z.infer<typeof Canon>;

// Every `key` prop and every `mustShow` item becomes a self-test in the world.
// Names match the self-test check names: canon.props.<id>, canon.characters.<id>.<item>.
export function canonChecks(canon: Canon): { check: string; canonRef: string; item?: string; label: string }[] {
  const checks: { check: string; canonRef: string; item?: string; label: string }[] = [];
  for (const p of canon.props) {
    if (p.key) checks.push({ check: `canon.props.${p.id}`, canonRef: `props.${p.id}`, label: p.name });
  }
  for (const c of canon.characters) {
    for (const item of c.mustShow) {
      checks.push({ check: `canon.characters.${c.id}.${item}`, canonRef: `characters.${c.id}`, item, label: `${c.name}: ${item}` });
    }
  }
  return checks;
}
