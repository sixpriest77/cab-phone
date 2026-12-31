/**
 * Links that open the app for another driver, or in another browser on the same phone. Everything after the # stays
 * on the phone: the browser never sends it to the website, so the team code does not get into any server log.
 */
export const SITE = "https://cab-phone.sixpriest77.workers.dev/";

export type Invite = { panel: boolean; team: string };

export function inviteLink({ panel, team }: Invite): string {
  const parts = [panel ? "panel" : "", team ? `team=${encodeURIComponent(team)}` : ""].filter(Boolean);
  return SITE + (parts.length ? `#${parts.join("&")}` : "");
}

export function readInvite(hash: string): Invite | null {
  const q = new URLSearchParams(hash.replace(/^#/, ""));
  const team = (q.get("team") ?? "").trim().slice(0, 40);
  return q.has("panel") || team ? { panel: q.has("panel"), team } : null;
}
