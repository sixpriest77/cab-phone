import { loadNationalRoads } from "../../src/lib/cab/national.ts";

/** National Highways has no CORS headers, so the app asks this function instead. */
export default async (req: Request) => {
  if (req.method !== "POST") return new Response("POST only", { status: 405 });
  let body: unknown = null;
  try {
    body = await req.json();
  } catch {
    return new Response("Bad JSON", { status: 400 });
  }
  const result = await loadNationalRoads(body);
  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
};

export const config = { path: "/api/national" };
