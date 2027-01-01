import { TRUCK_MIN, validHeight } from "../../src/lib/cab/shared.ts";
import { type TruckRow, tidyReg } from "../../src/lib/cab/truck.ts";
import { sameCode } from "./trailers.ts";

/**
 * The height of one truck without a trailer, by its registration.
 *   POST /api/truck {reg}               -> { row } or { row: null }
 *   POST /api/truck {reg, feet, inches} -> { row }
 * Needs the X-Team-Code header. Nobody can see the registrations: there is no answer that lists them, and the
 * storage holds only a keyed code of each (HMAC, the key is the team code) with the height and the time of the change.
 * No driver's name is kept. After a new team code the old rows are not found any more; the phones send theirs again.
 */
type KV = { get: (k: string, t: "json") => Promise<unknown>; put: (k: string, v: string) => Promise<void> };
type Env = { TEAM_CODE?: string; TRAILERS?: KV };

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function keyFor(reg: string, team: string): Promise<string> {
  const text = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", text.encode(`truck:${team}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sum = new Uint8Array(await crypto.subtle.sign("HMAC", key, text.encode(reg)));
  return `truck:${[...sum].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export const onRequest = async ({ request, env }: { request: Request; env: Env }) => {
  const team = (env.TEAM_CODE || "").trim().toUpperCase();
  if (!team) return json({ error: "no-team-code" }, 503);
  if (!env.TRAILERS) return json({ error: "no-storage" }, 503);
  if (!sameCode((request.headers.get("x-team-code") || "").trim().toUpperCase(), team)) return json({ error: "bad-code" }, 401);
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const body = (await request.json().catch(() => null)) as { reg?: unknown; feet?: unknown; inches?: unknown } | null;
  const reg = typeof body?.reg === "string" ? tidyReg(body.reg) : "";
  if (!reg) return json({ error: "no-reg" }, 400);
  const key = await keyFor(reg, team);
  const old = (await env.TRAILERS.get(key, "json")) as TruckRow | null;
  if (body?.feet === undefined && body?.inches === undefined) return json({ row: old });
  const h = validHeight(body?.feet, body?.inches, TRUCK_MIN);
  if (!h) return json({ error: "bad-height" }, 400);
  if (old && old.feet === h.feet && old.inches === h.inches) return json({ row: old });
  const row: TruckRow = { ...h, at: Date.now() };
  await env.TRAILERS.put(key, JSON.stringify(row));
  return json({ row });
};
