import { loadNationalRoads } from "../../src/lib/cab/national.ts";
import { panelAnswer } from "../../src/lib/cab/panel-feed.ts";

/** Cloudflare Pages Function: POST /api/panel, the panel's own road check (firmware 3.4+). */
const TFL = "https://api.tfl.gov.uk/Road/all/Disruption";

async function tfl(): Promise<unknown> {
  const res = await fetch(TFL, { headers: { Accept: "application/json", "User-Agent": "CabCard/1.0" }, signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

export const onRequestPost = async ({ request }: { request: Request }) => {
  let body: unknown = null;
  try {
    body = JSON.parse(await request.text());
  } catch {
    body = null;
  }
  const answer = await panelAnswer(body, { tfl, national: (roads) => loadNationalRoads({ roads }) });
  return new Response(JSON.stringify(answer), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
};
