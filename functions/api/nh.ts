import { fromNh } from "../../src/lib/cab/closures.ts";
import { sameCode } from "./trailers.ts";

/**
 * Closures with their position, from National Highways ("Road and Lane Closures"). The key stays here.
 *   GET /api/nh/planned/{YYYY-MM-DD}?page=   -> DATEX II as JSON, as it came; the next page is in X-Next-Page
 *   GET /api/nh/unplanned?page=              -> the same, for what the signs and the control rooms report now
 * One answer serves all drivers: National Highways allows ten requests a minute. The answer is large and is passed on
 * unread, because the free plan gives this code only a few milliseconds.
 */
type Env = { TEAM_CODE?: string; NH_KEY?: string };
type Ctx = { request: Request; env: Env; waitUntil?: (p: Promise<unknown>) => void };

const HOST = "https://api.data.nationalhighways.co.uk/roads/v2.0/closures";
const PLANNED_S = 30 * 60;
const LIVE_S = 5 * 60;
const H = 3_600_000;

const reply = (error: string, status: number) => Response.json({ error }, { status, headers: { "Cache-Control": "no-store" } });
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19);

/** The time in the address changes with every request, so the shared copy goes by this name instead. */
const nameOf = (what: string, page: string) => `https://cab-card.internal/nh/${what}/${page || "1"}`;

export const onRequest = async ({ request, env, waitUntil }: Ctx) => {
  const team = (env.TEAM_CODE || "").trim();
  const key = (env.NH_KEY || "").trim();
  if (!team || !key) return reply("not-set-up", 503);
  if (!sameCode((request.headers.get("x-team-code") || "").trim().toUpperCase(), team.toUpperCase())) return reply("bad-code", 401);
  const url = new URL(request.url);
  const m = /^\/api\/nh\/(?:(unplanned)|planned\/(\d{4}-\d\d-\d\d))$/.exec(url.pathname);
  const page = url.searchParams.get("page") ?? "";
  const midnight = m?.[2] ? Date.parse(`${m[2]}T00:00:00Z`) : 0;
  if (request.method !== "GET" || !m || Number.isNaN(midnight) || !/^\d{0,15}$/.test(page)) return reply("bad-request", 400);
  if (m[2] && Math.abs(midnight - Date.now()) > 60 * 24 * H) return reply("bad-request", 400);

  const live = !!m[1];
  const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  const name = nameOf(m[1] ?? m[2], page);
  const kept = await cache?.match(name);
  if (kept) return kept;

  const now = Date.now();
  const [from, to] = live ? [now - 24 * H, now] : [midnight, midnight + 24 * H - 1000];
  const ask = new URLSearchParams({ closureType: live ? "unplanned" : "planned", startDateTime: stamp(from), endDateTime: stamp(to), ...(page ? { pageCursor: page } : {}) });
  let res: Response;
  try {
    res = await fetch(`${HOST}?${ask}`, {
      headers: { "Ocp-Apim-Subscription-Key": key, "X-Response-MediaType": "application/json", "X-Data-Format": "DATEXII" },
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    return reply("no-answer", 504);
  }
  if (!res.ok) return reply(res.status === 429 ? "limit" : res.status === 401 || res.status === 403 ? "bad-key" : "national-highways", res.status === 429 ? 429 : 502);
  // The next page is given as a number or as a whole address.
  const next = /(?:pageCursor=|^)(\d+)/.exec(res.headers.get("x-next") ?? "")?.[1];
  const out = new Response(res.body, {
    headers: { "Content-Type": "application/json", "Cache-Control": `max-age=${live ? LIVE_S : PLANNED_S}`, "X-Checked-At": String(now), ...(next ? { "X-Next-Page": next } : {}) },
  });
  if (cache) {
    const put = cache.put(name, out.clone()).catch(() => undefined);
    if (waitUntil) waitUntil(put);
  }
  return out;
};

/** Setup check, open to anyone: does National Highways answer, and in the shape the app reads? Gives counts only. A
 *  failure is remembered for a minute, so this cannot use up the requests the drivers need. */
export async function check(env: Env, waitUntil: Ctx["waitUntil"], planned: boolean) {
  const cache = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  const name = nameOf(planned ? "check-planned" : "check", "");
  const kept = await cache?.match(name);
  if (kept) return kept;
  const path = planned ? `planned/${new Date().toISOString().slice(0, 10)}` : "unplanned";
  const res = await onRequest({ request: new Request(`https://cab-card.internal/api/nh/${path}`, { headers: { "x-team-code": (env.TEAM_CODE || "").trim() } }), env, waitUntil });
  const text = await res.text();
  const out: Record<string, unknown> = { status: res.status, size: text.length, morePages: res.headers.has("x-next-page") };
  if (!res.ok) out.error = text.slice(0, 60);
  // The planned list is too long to take apart here.
  else if (planned) out.notices = text.split('"situationRecord"').length - 1;
  else
    try {
      const body = JSON.parse(text);
      const items = fromNh(body);
      const all = [body.D2Payload.situation ?? []].flat().flatMap((x) => [x.situationRecord ?? []].flat());
      // Public road data: one notice the app could not use, to see why.
      const unused = all.filter((r) => !fromNh({ D2Payload: { situation: [{ situationRecord: [r] }] } }).length);
      out.notices = all.length;
      out.unused = unused.length;
      out.suspended = unused.filter((r) => JSON.stringify(r).includes('"suspended"')).length;
      out.example = JSON.stringify(unused.find((r) => !JSON.stringify(r).includes('"suspended"')) ?? null).slice(0, 3500);
      out.pieces = items.length;
      out.closed = items.filter((i) => i.kind === "CLOSED").length;
      out.roads = [...new Set(items.map((i) => i.road))].slice(0, 12);
    } catch {
      out.error = "other shape";
      out.start = text.slice(0, 300);
    }
  const answer = Response.json(out, { headers: { "Cache-Control": "max-age=60" } });
  if (cache) waitUntil?.(cache.put(name, answer.clone()).catch(() => undefined));
  return answer;
}
