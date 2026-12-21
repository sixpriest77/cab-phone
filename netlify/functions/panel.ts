import { loadNationalRoads } from "../../src/lib/cab/national.ts";
import { panelAnswer } from "../../src/lib/cab/panel-feed.ts";

/**
 * The panel's own road check (firmware 3.4+). The panel posts the {"watch"} object the app gave it
 * and gets back the lines to show, worked out exactly as the app does.
 */
const TFL = "https://api.tfl.gov.uk/Road/all/Disruption";

async function tfl(): Promise<unknown> {
  const res = await fetch(TFL, { headers: { Accept: "application/json", "User-Agent": "CabCard/1.0" }, signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

export default async (req: Request) => {
  if (req.method !== "POST") return new Response("POST only", { status: 405 });
  let body: unknown = null;
  try {
    body = JSON.parse(await req.text());
  } catch {
    body = null;
  }
  const answer = await panelAnswer(body, {
    tfl,
    national: (roads) => loadNationalRoads({ roads }),
  });
  // Compact JSON, the panel has little memory.
  return new Response(JSON.stringify(answer), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
};

export const config = { path: "/api/panel" };
