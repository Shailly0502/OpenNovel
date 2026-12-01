// Project Gutenberg through Gutendex (https://gutendex.com): find books and fetch each EPUB once.
export interface BookInfo { id: number; title: string; author: string; epubUrl: string | null; downloads: number }

interface GutendexBook {
  id: number;
  title: string;
  authors: { name: string }[];
  formats: Record<string, string>;
  download_count: number;
  copyright: boolean | null;
}

const API = 'https://gutendex.com/books';
const UA = { 'user-agent': 'OpenNovel/0.1 (book indexing for a reading tool)' };

const toInfo = (b: GutendexBook): BookInfo => ({
  id: b.id,
  title: b.title,
  author: b.authors.map(a => a.name).join(', ') || 'Unknown',
  // prefer the EPUB3 with images (cleanest markup), then any EPUB
  epubUrl: b.formats['application/epub+zip'] ?? null,
  downloads: b.download_count,
});

// Public-domain books only: Gutenberg's copyright flag must be false.
export async function searchBooks(query: string, limit = 8): Promise<BookInfo[]> {
  const res = await fetch(`${API}/?search=${encodeURIComponent(query)}&copyright=false`, { headers: UA });
  if (!res.ok) throw new Error(`Gutendex search failed (${res.status})`);
  const data = await res.json() as { results: GutendexBook[] };
  return data.results.filter(b => b.copyright === false && b.formats['application/epub+zip']).slice(0, limit).map(toInfo);
}

export async function getBook(id: number): Promise<BookInfo> {
  const res = await fetch(`${API}/${id}`, { headers: UA });
  if (res.status === 404) throw new Error(`No Gutenberg book ${id}`);
  if (!res.ok) throw new Error(`Gutendex lookup failed (${res.status})`);
  const b = await res.json() as GutendexBook;
  if (b.copyright !== false) throw new Error(`Gutenberg book ${id} isn't marked public domain; only public-domain books are indexed`);
  return toInfo(b);
}

// The main site first, then Project Gutenberg's own mirror (PGLAF), which serves the same files when the main
// site is down for maintenance.
export async function downloadEpub(info: BookInfo): Promise<Uint8Array> {
  const id = info.id;
  const urls = [
    info.epubUrl ?? `https://www.gutenberg.org/ebooks/${id}.epub3.images`,
    `https://gutenberg.pglaf.org/cache/epub/${id}/pg${id}-images-3.epub`,
    `https://gutenberg.pglaf.org/cache/epub/${id}/pg${id}-images.epub`,
    `https://gutenberg.pglaf.org/cache/epub/${id}/pg${id}.epub`,
  ];
  const failures: string[] = [];
  for (const url of urls) {
    try {
      // indexing runs in the background, so a slow mirror gets time; the main site answers fast or not at all
      const res = await fetch(url, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(url.includes('pglaf') ? 600_000 : 30_000) });
      const bytes = res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
      // a real EPUB is a zip: "PK" magic bytes
      if (bytes && bytes[0] === 0x50 && bytes[1] === 0x4b) return bytes;
      failures.push(`${url}: ${res.status}`);
    } catch (err) {
      failures.push(`${url}: ${(err as Error).message}`);
    }
  }
  throw new Error(`EPUB download failed for book ${id}:\n  ${failures.join('\n  ')}`);
}
