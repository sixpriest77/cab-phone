/**
 * Cloudflare Worker: the /api/* endpoints. Everything else is the built app in ./dist (static assets).
 * Same handlers as functions/api/* (Pages), so either Cloudflare product can host the app.
 */
import { onRequest as map } from "../functions/api/map.ts";
import { onRequestPost as national } from "../functions/api/national.ts";
import { check, onRequest as nh } from "../functions/api/nh.ts";
import { onRequestGet as routeTest } from "../functions/api/route-test.ts";
import { onRequest as trailers } from "../functions/api/trailers.ts";

type Env = {
  TEAM_CODE?: string;
  TOMTOM_KEY?: string;
  NH_KEY?: string;
  TRAILERS?: NonNullable<Parameters<typeof trailers>[0]["env"]["TRAILERS"]>;
  ASSETS: { fetch: (req: Request) => Promise<Response> };
};

export default {
  async fetch(request: Request, env: Env, ctx: { waitUntil: (p: Promise<unknown>) => void }): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/api/national") return request.method === "POST" ? national({ request }) : new Response("POST only", { status: 405 });
    if (path === "/api/route-test") return request.method === "GET" ? routeTest({ request, env, waitUntil: (p) => ctx.waitUntil(p) }) : new Response("GET only", { status: 405 });
    if (path === "/api/trailers") return trailers({ request, env });
    if (path.startsWith("/api/map/")) return map({ request, env, waitUntil: (p) => ctx.waitUntil(p) });
    if (path.startsWith("/api/nh/")) return nh({ request, env, waitUntil: (p) => ctx.waitUntil(p) });
    if (path === "/api/health/closures" || path === "/api/health/planned") return check(env, (p) => ctx.waitUntil(p), path.endsWith("planned"));
    // Setup check without showing any value: is the team code set, is the storage bound?
    if (path === "/api/health") return Response.json({ v: 2, teamCode: !!(env.TEAM_CODE || "").trim(), storage: !!env.TRAILERS, map: !!(env.TOMTOM_KEY || "").trim(), closures: !!(env.NH_KEY || "").trim() });
    if (path.startsWith("/api/")) return new Response("Not found", { status: 404 });
    return env.ASSETS.fetch(request);
  },
};
