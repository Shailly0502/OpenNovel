// Local embeddings, no API: @huggingface/transformers running Xenova/bge-small-en-v1.5 (384 dims).
// BGE uses the [CLS] vector, L2-normalised; queries get BGE's retrieval instruction, passages don't.
import { pipeline } from '@huggingface/transformers';

export const EMBED_MODEL = 'Xenova/bge-small-en-v1.5';
export const EMBED_DIMS = 384;
const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';

type Extractor = (texts: string[], opts: { pooling: 'cls'; normalize: boolean }) => Promise<{ tolist(): number[][] }>;
let extractor: Promise<Extractor> | null = null;
const load = () => (extractor ??= pipeline('feature-extraction', EMBED_MODEL, { dtype: 'fp32' }) as unknown as Promise<Extractor>);

export async function embedPassages(texts: string[], batch = 16, onProgress?: (done: number, total: number) => void): Promise<number[][]> {
  const model = await load();
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += batch) {
    const res = await model(texts.slice(i, i + batch), { pooling: 'cls', normalize: true });
    out.push(...res.tolist());
    onProgress?.(Math.min(i + batch, texts.length), texts.length);
  }
  return out;
}

export async function embedQuery(text: string): Promise<number[]> {
  const model = await load();
  return (await model([QUERY_PREFIX + text], { pooling: 'cls', normalize: true })).tolist()[0];
}

// pgvector literal
export const toVector = (v: number[]) => `[${v.map(x => x.toFixed(6)).join(',')}]`;
