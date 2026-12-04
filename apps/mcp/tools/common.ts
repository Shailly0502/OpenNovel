// Shared by the tools: what each call knows (the caller's key, public URLs) and how results are shaped.
// Every result ends with a `next` hint, because our instructions live in the tools.
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { db } from '../../../packages/storage/db.ts';

export interface ToolContext {
  keyId: string;
  worldsUrl: string;          // public base of /worlds/<sceneId>/ (PUBLIC_URL: the tunnel or domain, else localhost)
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

export const SceneId = z.string().regex(/^scn_[a-z0-9]{5,}$/);
// Slow tools (build_world, test_world) wait this long for their job, then answer `status: running` and are called
// again. Kept short: claude.ai's connector gives up on a request held open much longer (a 45 s wait ended in a
// cancelled request and a 502 on 2026-12-02), and a quick answer survives any proxy in between.
export const WAIT_MS = 8_000;
export const MAX_ROUNDS = 3;

export interface SceneRow {
  id: string; key_id: string; brief: Record<string, unknown> & { title: string }; scene: unknown; status: string; rounds: number;
  last_build: { ok: boolean; text: string; checks?: { name: string; pass: boolean }[] } | null;
  last_report: { pass: boolean; checks: Record<string, { pass: boolean; detail: string }> } | null;
  last_test_passed: boolean; test_job_id: string | null; published_at: string | null;
}

// A scene, only if it belongs to the caller's key.
export async function ownScene(ctx: ToolContext, sceneId: string): Promise<SceneRow | null> {
  const r = await db().query('SELECT * FROM scenes WHERE id = $1 AND key_id = $2', [sceneId, ctx.keyId]);
  return r.rows[0] ?? null;
}

export const worldUrl = (ctx: ToolContext, sceneId: string) => `${ctx.worldsUrl}/worlds/${sceneId}/`;
