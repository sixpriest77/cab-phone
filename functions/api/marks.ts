import { type MarkList, applyMarks } from "../../src/lib/cab/marks.ts";
import { sameCode } from "./trailers.ts";

/**
 * The drivers' own warnings on the map, shared like the trailer list.
 *   GET  /api/marks            -> { list }
 *   POST /api/marks {changes}  -> { list, full }
 * Needs the X-Team-Code header. Kept under its own name in the same storage. No driver's name is kept.
 * Two writes at once: the last one wins, and the phone whose change is missing sends it again.
 */
type KV = { get: (k: string, t: "json") => Promise<unknown>; put: (k: string, v: string) => Promise<void> };
type Env = { TEAM_CODE?: string; TRAILERS?: KV };

const KEY = "marks";
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export const onRequest = async ({ request, env }: { request: Request; env: Env }) => {
  const team = (env.TEAM_CODE || "").trim();
  if (!team) return json({ error: "no-team-code" }, 503);
  if (!env.TRAILERS) return json({ error: "no-storage" }, 503);
  if (!sameCode((request.headers.get("x-team-code") || "").trim().toUpperCase(), team.toUpperCase())) return json({ error: "bad-code" }, 401);
  const list = ((await env.TRAILERS.get(KEY, "json")) as MarkList | null) ?? {};
  if (request.method === "GET") return json({ list });
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const body = (await request.json().catch(() => null)) as { changes?: unknown } | null;
  if (!Array.isArray(body?.changes)) return json({ error: "bad-request" }, 400);
  const { taken, full } = applyMarks(list, body.changes, Date.now());
  if (taken) await env.TRAILERS.put(KEY, JSON.stringify(list));
  return json({ list, full });
};
