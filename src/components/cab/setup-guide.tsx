import { useEffect, useRef, useState, type ReactNode } from "react";
import { pad } from "@/components/cab/keypad";
import { inviteLink } from "@/lib/cab/invite";

/**
 * Leads a new driver through the setup, one card at a time, on a page of its own under the panel
 * picture. A new driver gets the app opened on it; anyone else finds it under Settings > Panel.
 */
export type Phone = "iphone" | "android";
export type GuideStep = "ask" | "browser" | "connect" | "help" | "mine" | "icon" | "team" | "ready" | "done";
export const GUIDE_STEPS: GuideStep[] = ["ask", "browser", "connect", "help", "mine", "icon", "team", "ready", "done"];

const BLUEFY = "https://apps.apple.com/app/id1492822055";
/** iPhone or iPad; an iPad says it is a Mac, but has a touch screen. */
export function thisPhone(): Phone {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? "iphone" : "android";
}

export function hasBluetooth() {
  return !!(navigator as Navigator & { bluetooth?: unknown }).bluetooth;
}

/** Opened from its own icon, not in a browser tab. */
export function fromIcon() {
  return (navigator as Navigator & { standalone?: boolean }).standalone === true || window.matchMedia?.("(display-mode: standalone)").matches === true;
}

/** The code at the end of a panel's Bluetooth name ("Cab Card K7M", "Cab Card Master1"). Panels before that update have none. */
export function panelCode(name: string | undefined): string {
  return name?.match(/^Cab Card ([A-Za-z0-9]{2,10})$/)?.[1] ?? "";
}

type InstallEvent = Event & { prompt: () => Promise<unknown> };
let installEvent: InstallEvent | null = null;
const installListeners = new Set<() => void>();
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    installEvent = e as InstallEvent;
    installListeners.forEach((f) => f());
  });
}

function useInstall() {
  const [, redraw] = useState(0);
  useEffect(() => {
    const f = () => redraw((n) => n + 1);
    installListeners.add(f);
    return () => void installListeners.delete(f);
  }, []);
  return installEvent;
}

function Item({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li>
      <b>{n}</b>
      <div>{children}</div>
    </li>
  );
}

export function SetupGuide({
  step,
  phone,
  hasPanel,
  code,
  connecting,
  message,
  teamCode,
  named,
  onPhone,
  onHasPanel,
  onStep,
  onConnect,
  onChange,
  onJoin,
  onTrailer,
}: {
  step: GuideStep;
  phone: Phone;
  hasPanel: boolean | null;
  /** Code of the connected panel, "" when it has none. */
  code: string;
  connecting: boolean;
  /** Why the last try to connect did not work. */
  message: string;
  /** The team code this phone has, "" for none. */
  teamCode: string;
  /** The driver's name is known too. */
  named: boolean;
  onPhone: (p: Phone) => void;
  onHasPanel: (yes: boolean) => void;
  onStep: (s: GuideStep) => void;
  /** all: list every Bluetooth device, for a panel the short list does not show. */
  onConnect: (all: boolean) => void;
  /** Forget the panel just connected and choose again. */
  onChange: () => void;
  onJoin: (code: string, name: string) => void;
  onTrailer: () => void;
}) {
  const [team, setTeam] = useState("");
  const [name, setName] = useState("");
  const [copied, setCopied] = useState<"" | "yes" | "no">("");
  const install = useInstall();
  // Opened from further down in Settings: bring it into view.
  const top = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (top.current && top.current.getBoundingClientRect().top < 0) top.current.scrollIntoView();
  }, [step]);
  const joined = !!teamCode;
  // For Bluefy or Chrome on this phone: the questions are answered, and the team code goes along.
  const link = inviteLink({ panel: true, team: teamCode });
  const copy = (what: string) =>
    navigator.clipboard.writeText(what).then(
      () => setCopied("yes"),
      () => setCopied("no"),
    );
  const skip = (label: string, to: GuideStep) => (
    <button type="button" className="guide-skip" onClick={() => onStep(to)}>
      {label}
    </button>
  );
  const go = (label: string, act: () => void, off = false) => (
    <button type="button" className="solid" disabled={off} onClick={act}>
      {label}
    </button>
  );
  /** iPhone: the icon came first, because the icon keeps its own data. */
  const afterTeam: GuideStep = phone === "iphone" || fromIcon() ? "ready" : "icon";
  const afterIcon: GuideStep = phone === "iphone" && !(joined && named) ? "team" : "ready";
  const afterPanel: GuideStep = joined && named ? afterTeam : "team";

  if (step === "ask")
    return (
      <section className="guide" aria-label="Setup guide">
        <span ref={top} />
        <h2>Welcome</h2>
        <p>Your phone</p>
        <div className="guide-two">
          {(["iphone", "android"] as const).map((p) => (
            <button key={p} type="button" className={phone === p ? "solid" : "ghost"} aria-pressed={phone === p} onClick={() => onPhone(p)}>
              {p === "iphone" ? "iPhone" : "Android"}
            </button>
          ))}
        </div>
        <p>Do you have a Cab Card panel?</p>
        <div className="guide-two">
          <button type="button" className={hasPanel === true ? "solid" : "ghost"} onClick={() => onHasPanel(true)}>
            Yes
          </button>
          <button type="button" className={hasPanel === false ? "solid" : "ghost"} onClick={() => onHasPanel(false)}>
            No
          </button>
        </div>
        {skip("Skip", "done")}
      </section>
    );

  if (step === "browser")
    return (
      <section className="guide" aria-label="Setup guide">
        <span ref={top} />
        <h2>{phone === "iphone" ? "Get the Bluefy app" : "Open this in Chrome"}</h2>
        <p>{phone === "iphone" ? "Safari cannot use Bluetooth. Bluefy is a free browser that can." : "This browser cannot use Bluetooth. Chrome can."}</p>
        <ol>
          {phone === "iphone" ? (
            <Item n={1}>
              Install Bluefy.
              <a className="solid" href={BLUEFY} target="_blank" rel="noreferrer">
                Open the App Store
              </a>
            </Item>
          ) : null}
          <Item n={phone === "iphone" ? 2 : 1}>
            Copy your Cab Card link.
            {go(copied === "yes" ? "Copied" : "Copy my link", () => void copy(link))}
            {copied === "no" ? <span className="guide-link">{link}</span> : null}
          </Item>
          <Item n={phone === "iphone" ? 3 : 2}>
            Open {phone === "iphone" ? "Bluefy" : "Chrome"}, paste the link in its address bar, and always use Cab Card there.
          </Item>
        </ol>
        {skip("Back", "ask")}
        {skip("Close", "done")}
      </section>
    );

  if (step === "connect")
    return (
      <section className="guide" aria-label="Setup guide">
        <span ref={top} />
        <h2>Connect your panel</h2>
        <ol>
          <Item n={1}>Plug the panel in and stay near it.</Item>
          <Item n={2}>
            Tap Connect. If the phone asks for Bluetooth{phone === "android" ? " or nearby devices" : ""}, tap <b>Allow</b>.
          </Item>
          <Item n={3}>
            Choose <b>Cab Card</b>
            {phone === "android" ? (
              <>
                , then tap <b>Pair</b>
              </>
            ) : null}
            .
          </Item>
        </ol>
        {go(connecting ? "Connecting\u2026" : "Connect", () => onConnect(false), connecting)}
        {message ? <p className="guide-msg">{message}</p> : null}
        {skip("My panel is not in the list", "help")}
        {skip("Not now", "done")}
      </section>
    );

  if (step === "help")
    return (
      <section className="guide" aria-label="Setup guide">
        <span ref={top} />
        <h2>Cab Card not in the list?</h2>
        <ol>
          <Item n={1}>Is the panel plugged in?</Item>
          <Item n={2}>Is Bluetooth on in the phone?</Item>
          <Item n={3}>Is another phone connected to it? Close Cab Card there.</Item>
          <Item n={4}>
            {phone === "iphone" ? "In the iPhone's Settings, open Bluefy and turn Bluetooth on." : "In the phone's settings, allow Chrome to use Nearby devices."}
          </Item>
        </ol>
        {go(connecting ? "Connecting\u2026" : "Try again", () => onConnect(false), connecting)}
        <button type="button" className="ghost" disabled={connecting} onClick={() => onConnect(true)}>
          Show all Bluetooth devices
        </button>
        {message ? <p className="guide-msg">{message}</p> : null}
        {skip("Back", "connect")}
      </section>
    );

  if (step === "mine")
    return (
      <section className="guide" aria-label="Setup guide">
        <span ref={top} />
        <h2>
          Panel {code ? <em>{code}</em> : null} connected
        </h2>
        <p>{code ? "Is this the code on your panel?" : "Is it yours? The picture above shows the height that is on this panel now."}</p>
        {go("Yes, this is mine", () => onStep(afterPanel))}
        <button type="button" className="guide-skip" onClick={onChange}>
          No, choose again
        </button>
      </section>
    );

  if (step === "icon")
    return (
      <section className="guide" aria-label="Setup guide">
        <span ref={top} />
        <h2>Add to Home Screen</h2>
        {phone === "android" && install ? (
          <>
            <p>So you can open Cab Card from its own icon.</p>
            {go("Add", () => {
              void install.prompt().catch(() => undefined);
              installEvent = null;
              onStep(afterIcon);
            })}
          </>
        ) : (
          <ol>
            <Item n={1}>{phone === "iphone" ? "Tap the Share button in Safari." : "Tap the three dots in Chrome."}</Item>
            <Item n={2}>
              Choose <b>{phone === "iphone" ? "Add to Home Screen" : "Add to home screen"}</b>.
            </Item>
            {phone === "iphone" && joined ? (
              <Item n={3}>
                The new icon asks for your team code once. Copy it here, then paste it there.
                {go(copied === "yes" ? "Copied" : "Copy the team code", () => void copy(teamCode))}
                {copied === "no" ? <span className="guide-link">{teamCode}</span> : null}
              </Item>
            ) : null}
            <Item n={phone === "iphone" && joined ? 4 : 3}>
              Open Cab Card from the new icon{phone === "iphone" ? " and carry on there. What you typed here stays in Safari." : "."}
            </Item>
          </ol>
        )}
        {skip("Not now", afterIcon)}
      </section>
    );

  if (step === "team")
    return (
      <section className="guide" aria-label="Setup guide">
        <span ref={top} />
        <h2>{joined ? "Your name" : "Shared trailer list"}</h2>
        <p>{joined ? "Other drivers see it next to the trailers you add." : "With the team code you get every trailer height the other drivers saved."}</p>
        {joined ? null : <input {...pad("text")} value={team} aria-label="Team code" placeholder="Team code" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={40} onChange={(e) => setTeam(e.target.value)} />}
        <input {...pad("text")} value={name} aria-label="Your name" placeholder="Your name" autoComplete="off" maxLength={24} onChange={(e) => setName(e.target.value)} />
        {go(
          "Next",
          () => {
            onJoin(joined ? teamCode : team, name);
            onStep(afterTeam);
          },
          joined ? !name.trim() : !team.trim(),
        )}
        {skip(joined ? "Skip" : "I have no code", afterTeam)}
      </section>
    );

  if (step === "ready")
    return (
      <section className="guide" aria-label="Setup guide">
        <span ref={top} />
        <h2>{hasPanel ? "Ready" : "No panel"}</h2>
        <p>
          {hasPanel
            ? "Type your trailer number. OK sends its height to the panel."
            : "The height shows here on the phone. Roads, Weather and Time work as usual."}
        </p>
        {go("Enter trailer", () => {
          onStep("done");
          onTrailer();
        })}
        {skip("Close", "done")}
      </section>
    );

  return null;
}
