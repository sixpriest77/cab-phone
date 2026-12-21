import { getStore } from "@netlify/blobs";
import { applyChanges, driverName, type SharedChange, type SharedList } from "../../src/lib/cab/shared.ts";

/**
 * Shared trailer list.
 *   GET  /api/trailers               -> { list }
 *   POST /api/trailers {name, changes} -> { list }
 * Both need the team code in the X-Team-Code header. The code is the TEAM_CODE
 * environment variable, set in Netlify (Project configuration > Environment variables).
 */
const KEY = "list";

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function sameCode(a: string, b: string) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export default async (req: Request) => {
  const team = (process.env.TEAM_CODE || "").trim();
  if (!team) return json({ error: "no-team-code" }, 503);
  const given = (req.headers.get("x-team-code") || "").trim();
  if (!sameCode(given.toUpperCase(), team.toUpperCase())) return json({ error: "bad-code" }, 401);

  const store = getStore({ name: "trailers", consistency: "strong" });

  if (req.method === "GET") {
    const list = ((await store.get(KEY, { type: "json" })) as SharedList | null) ?? {};
    return json({ list });
  }
  if (req.method !== "POST") return json({ error: "method" }, 405);

  let body: { name?: unknown; changes?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "bad-json" }, 400);
  }
  const changes = Array.isArray(body.changes) ? (body.changes as SharedChange[]) : [];
  const by = driverName(body.name) || "?";

  // Read, change, write only if nobody else wrote in between; else try again.
  for (let attempt = 0; attempt < 5; attempt++) {
    const cur = await store.getWithMetadata(KEY, { type: "json" });
    const list = ((cur?.data as SharedList | null) ?? {}) as SharedList;
    const n = applyChanges(list, changes, by, Date.now());
    if (n === 0) return json({ list });
    const res = cur
      ? await store.setJSON(KEY, list, { onlyIfMatch: cur.etag })
      : await store.setJSON(KEY, list, { onlyIfNew: true });
    if (res.modified) return json({ list });
  }
  return json({ error: "busy" }, 503);
};

export const config = { path: "/api/trailers" };
