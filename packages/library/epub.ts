// EPUB -> ordered blocks of text: unzip (jszip), read the container and spine (fast-xml-parser), then strip each
// spine document's XHTML down to headings and paragraphs.
import JSZip from 'jszip';
import { XMLParser } from 'fast-xml-parser';

export interface Block { kind: 'heading' | 'para'; text: string; section: string | null }

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' });
const asArray = <T>(x: T | T[] | undefined): T[] => (x === undefined ? [] : Array.isArray(x) ? x : [x]);

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…' };
export function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}
const clean = (html: string) => decodeEntities(html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();

export async function readEpub(bytes: Uint8Array): Promise<{ title: string | null; blocks: Block[] }> {
  const zip = await JSZip.loadAsync(bytes);
  const container = parser.parse(await zip.file('META-INF/container.xml')!.async('string'));
  const opfPath: string = asArray(container.container.rootfiles.rootfile)[0]['full-path'];
  const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const opf = parser.parse(await zip.file(opfPath)!.async('string')).package;
  const manifest = new Map<string, string>(asArray(opf.manifest.item).map((i: { id: string; href: string }) => [i.id, i.href]));
  const titleRaw = opf.metadata?.['dc:title'];
  const title = typeof titleRaw === 'string' ? titleRaw : titleRaw?.['#text'] ?? null;

  const blocks: Block[] = [];
  for (const ref of asArray(opf.spine.itemref) as { idref: string }[]) {
    const href = manifest.get(ref.idref);
    if (!href) continue;
    const file = zip.file(base + decodeURIComponent(href.split('#')[0]));
    if (!file) continue;
    const xhtml = await file.async('string');
    const body = xhtml.replace(/^[\s\S]*?<body[^>]*>/i, '').replace(/<\/body>[\s\S]*$/i, '');
    // Gutenberg wraps its own boilerplate in sections with these ids; remember which section a block is in.
    const re = /<(h[1-4]|p)\b([^>]*)>([\s\S]*?)<\/\1>|<(section|div)\b[^>]*\bid="(pg-header|pg-footer)"/gi;
    let section: string | null = null;
    for (let m: RegExpExecArray | null; (m = re.exec(body));) {
      if (m[5]) { section = m[5]; continue; }
      const text = clean(m[3]);
      if (!text) continue;
      blocks.push({ kind: m[1].toLowerCase() === 'p' ? 'para' : 'heading', text, section });
    }
  }
  return { title, blocks };
}
