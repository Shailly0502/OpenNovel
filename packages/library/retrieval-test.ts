// npm run retrieval:test: 20 hand-written questions about books 1661 (The Adventures of Sherlock Holmes) and
// 1400 (Great Expectations). The right passage must be in the top 5. Each question names a phrase that only the
// right passage contains; a hit is a top-5 chunk containing it. Scored for hybrid and keyword-only search.
// M2 target: hybrid ≥ 18 of 20.
import { db } from '../storage/db.ts';
import { hybridSearch, keywordSearch } from './search.ts';

const QUESTIONS: { book: number; q: string; expect: string }[] = [
  { book: 1661, q: 'what does the King of Bohemia wear on his face', expect: 'vizard mask' },
  { book: 1661, q: "the King's cloak and its lining", expect: 'flame-coloured silk' },
  { book: 1661, q: 'what paper is the anonymous note written on', expect: 'pink-tinted' },
  { book: 1661, q: 'where does Irene Adler hide the photograph', expect: 'sliding panel' },
  { book: 1661, q: 'how does Holmes disguise himself to get into Briony Lodge', expect: 'Nonconformist clergyman' },
  { book: 1661, q: 'what work does the Red-Headed League pay Wilson to do', expect: 'Encyclopaedia' },
  { book: 1661, q: 'what does Jabez Wilson look like', expect: 'florid-faced' },
  { book: 1661, q: 'what was the speckled band', expect: 'swamp adder' },
  { book: 1661, q: "who is Helen Stoner's stepfather", expect: 'Grimesby Roylott' },
  { book: 1661, q: 'where was the blue carbuncle found', expect: 'crop' },
  { book: 1661, q: 'what machine was the engineer asked to look at', expect: 'hydraulic press' },
  { book: 1661, q: 'the spirit case and the gasogene in the corner of the sitting room', expect: 'gasogene' },
  { book: 1400, q: "what is rotting on Miss Havisham's long table", expect: 'bride-cake' },
  { book: 1400, q: 'what is Miss Havisham wearing', expect: 'satins' },
  { book: 1400, q: 'the time the clocks were stopped at', expect: 'twenty minutes to nine' },
  { book: 1400, q: 'the convict who seizes Pip in the churchyard', expect: 'great iron on his leg' },
  { book: 1400, q: "the name of Pip's secret benefactor", expect: 'Magwitch' },
  { book: 1400, q: "Joe Gargery's trade", expect: 'blacksmith' },
  { book: 1400, q: 'how Mrs. Joe brought Pip up', expect: 'by hand' },
  { book: 1400, q: 'Mr. Jaggers washing his hands', expect: 'scented soap' },
];

const has = (rows: { text: string }[], phrase: string) => rows.some(r => r.text.toLowerCase().includes(phrase.toLowerCase()));

let hybrid = 0, keyword = 0;
const lines: string[] = [];
for (const t of QUESTIONS) {
  const h = has(await hybridSearch(db(), t.book, t.q, {}, 5), t.expect);
  const k = has(await keywordSearch(db(), t.book, t.q, 5), t.expect);
  hybrid += +h; keyword += +k;
  lines.push(`| ${t.book} | ${t.q} | "${t.expect}" | ${h ? '✓' : '✗'} | ${k ? '✓' : '✗'} |`);
}
console.log(['| Book | Question | Expected phrase | Hybrid | Keyword |', '| --- | --- | --- | --- | --- |', ...lines].join('\n'));
console.log(`\nHybrid: ${hybrid}/${QUESTIONS.length} (target ≥ 18). Keyword-only: ${keyword}/${QUESTIONS.length}.`);
await db().end();
process.exit(hybrid >= 18 ? 0 : 1);
