// Shared by the tools: what each call knows (the caller's key, public URLs) and how results are shaped.
// Every result ends with a `next` hint, because our instructions live in the tools.
import type { McpServer } from '@modelcontextprotocol/server';
import { db } from '../../../packages/storage/db.ts';

export interface ToolContext {
  keyId: string;
  worldsUrl: string;          // public base of /worlds/<sceneId>/ (http://localhost:3000 in M2)
}

export type Register = (server: McpServer, ctx: ToolContext) => void;

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

export function reply(text: string, next: string, extra: Content[] = []) {
  return { content: [{ type: 'text' as const, text: `${text.trim()}\n\nNext: ${next}` }, ...extra] };
}

export function fail(message: string, next: string) {
  return { ...reply(`Error: ${message}`, next), isError: true };
}

export const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

export interface SceneRow {
  id: string; key_id: string; book_id: number; canon: Record<string, unknown>; scene: unknown; status: string; rounds: number;
  last_build: { ok: boolean; text: string } | null; last_report: { pass: boolean; checks: Record<string, { pass: boolean; detail: string }> } | null;
  last_test_passed: boolean; test_job_id: string | null; published_at: string | null;
}

// A scene, only if it belongs to the caller's key.
export async function ownScene(ctx: ToolContext, sceneId: string): Promise<SceneRow | null> {
  const r = await db().query('SELECT * FROM scenes WHERE id = $1 AND key_id = $2', [sceneId, ctx.keyId]);
  return r.rows[0] ?? null;
}

export async function bookStatus(bookId: number): Promise<'ready' | 'indexing' | 'missing'> {
  const r = await db().query('SELECT indexed_at FROM books WHERE id = $1', [bookId]);
  if (!r.rows.length) return 'missing';
  return r.rows[0].indexed_at ? 'ready' : 'indexing';
}

export const notReady = (bookId: number, status: 'indexing' | 'missing') => fail(
  status === 'indexing' ? `book ${bookId} is still being indexed` : `book ${bookId} isn't indexed yet`,
  `call open_book with gutenbergId ${bookId}${status === 'indexing' ? ' again in about a minute' : ''}.`,
);

export const worldUrl = (ctx: ToolContext, sceneId: string) => `${ctx.worldsUrl}/worlds/${sceneId}/`;
