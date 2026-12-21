import { loadNationalRoads } from "../../src/lib/cab/national.ts";

/** Cloudflare Pages Function: POST /api/national (National Highways has no CORS). */
export const onRequestPost = async ({ request }: { request: Request }) => {
  let body: unknown = null;
  try {
    body = await request.json();
  } catch {
    return new Response("Bad JSON", { status: 400 });
  }
  const result = await loadNationalRoads(body);
  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
};
