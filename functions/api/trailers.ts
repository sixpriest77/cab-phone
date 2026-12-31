import { applyChanges, driverName, type SharedChange, type SharedList } from "../../src/lib/cab/shared.ts";

/**
 * Cloudflare Pages Function: shared trailer list.
 *   GET  /api/trailers                 -> { list }
 *   POST /api/trailers {name, changes} -> { list, conflicts }
 * Needs the X-Team-Code header = TEAM_CODE (Pages environment variable).
 * Stored in the KV namespace bound as TRAILERS. KV has no compare-and-swap; writes are rare
 * (a new or changed trailer), so last write wins; a phone whose change got lost that way sends it again.
 */
type KV = { get: (k: string, t: "json") => Promise<unknown>; put: (k: string, v: string) => Promise<void> };
type Env = { TEAM_CODE?: string; TRAILERS?: KV };

const KEY = "list";

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export function sameCode(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export const onRequest = async ({ request, env }: { request: Request; env: Env }) => {
  const team = (env.TEAM_CODE || "").trim();
  if (!team) return json({ error: "no-team-code" }, 503);
  if (!env.TRAILERS) return json({ error: "no-storage" }, 503);
  const given = (request.headers.get("x-team-code") || "").trim();
  if (!sameCode(given.toUpperCase(), team.toUpperCase())) return json({ error: "bad-code" }, 401);

  const list = ((await env.TRAILERS.get(KEY, "json")) as SharedList | null) ?? {};
  if (request.method === "GET") return json({ list });
  if (request.method !== "POST") return json({ error: "method" }, 405);

  let body: { name?: unknown; changes?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: "bad-json" }, 400);
  }
  const changes = Array.isArray(body.changes) ? (body.changes as SharedChange[]) : [];
  const conflicts: string[] = [];
  const n = applyChanges(list, changes, driverName(body.name) || "?", Date.now(), conflicts);
  if (n > 0) await env.TRAILERS.put(KEY, JSON.stringify(list));
  return json({ list, conflicts });
};
