import { useEffect, useMemo, useState } from "react";
import qrcode from "qrcode-generator";
import { SITE, inviteLink } from "@/lib/cab/invite";

/** Full screen QR code for another driver to scan. White whatever the app's colours are: cameras read that best. */
export function InviteQr({ team, onClose }: { team: string; onClose: () => void }) {
  const [withCode, setWithCode] = useState(!!team);
  const link = inviteLink({ panel: false, team: withCode ? team : "" });
  const { path, size } = useMemo(() => {
    const qr = qrcode(0, "M");
    qr.addData(link);
    qr.make();
    const n = qr.getModuleCount();
    let d = "";
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (qr.isDark(y, x)) d += `M${x + 4} ${y + 4}h1v1h-1z`;
    return { path: d, size: n + 8 };
  }, [link]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="invite" role="dialog" aria-label="QR code for another driver">
      <svg viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" role="img" aria-label="QR code">
        <rect width={size} height={size} fill="#fff" />
        <path d={path} fill="#000" />
      </svg>
      <div>
        <h2>Cab Card</h2>
        <p>Scan this with your phone camera.</p>
        <p className="invite-site">{SITE.replace(/^https:\/\/|\/$/g, "")}</p>
        {team ? (
          <p className="invite-note">
            {withCode ? "The team code is inside. Whoever has this code can change the shared trailer heights." : "Without the team code. The driver types it in."}
            <button type="button" className="guide-skip" onClick={() => setWithCode((v) => !v)}>
              {withCode ? "Leave the team code out" : "Put the team code in"}
            </button>
          </p>
        ) : null}
        <button type="button" className="solid" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  );
}
