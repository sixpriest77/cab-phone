/**
 * Cloudflare Worker: the /api/* endpoints. Everything else is the built app in ./dist (static assets).
 * Same handlers as functions/api/* (Pages), so either Cloudflare product can host the app.
 */
import { onRequestPost as national } from "../functions/api/national.ts";
import { onRequestGet as routeTest } from "../functions/api/route-test.ts";
import { onRequest as trailers } from "../functions/api/trailers.ts";

type Env = {
  TEAM_CODE?: string;
  TOMTOM_KEY?: string;
  TRAILERS?: { get: (k: string, t: "json") => Promise<unknown>; put: (k: string, v: string) => Promise<void> };
  ASSETS: { fetch: (req: Request) => Promise<Response> };
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === "/api/national") return request.method === "POST" ? national({ request }) : new Response("POST only", { status: 405 });
    if (path === "/api/trailers") return trailers({ request, env });
    if (path === "/api/route-test") return request.method === "GET" ? routeTest({ env }) : new Response("GET only", { status: 405 });
    // Setup check without showing any value: is the team code set, is the storage bound?
    if (path === "/api/health") return Response.json({ v: 2, teamCode: !!(env.TEAM_CODE || "").trim(), storage: !!env.TRAILERS, map: !!(env.TOMTOM_KEY || "").trim() });
    if (path.startsWith("/api/")) return new Response("Not found", { status: 404 });
    return env.ASSETS.fetch(request);
  },
};
