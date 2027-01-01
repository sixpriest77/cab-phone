import { LANGS, type Lang, lang, setLang } from "@/i18n/lang";
import { CHAPTERS, Chapter, FirstNotice, Important, mustRead } from "@/components/cab/user-guide";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { HeightChips, clampHeight } from "@/components/cab/sign";
import { LightButton, LightKeys, LightSwitch, TimerPage, timerText } from "@/components/cab/light";
import { FW_TIMER, type LampTimer, NO_PLAN, TIMER_OFF, cleanTimer, planBody, timerSet } from "@/lib/cab/lamp-timer";
import { PIC_DEFAULT, PIC_TIMES, Picture, type Pic, TimeCard, RoadsCard, WeatherCard, HeightCard, useTurns, cleanPic } from "@/components/cab/home";
import { type Wx, fetchWx } from "@/lib/cab/weather";
import { type Loc, cleanLoc, currentPosition, mayLocate, metresBetween, placeName, SAME_PLACE_M } from "@/lib/cab/location";
import { Keypad, closePad, pad } from "@/components/cab/keypad";
import { type Echo, PAGE_KIND, PING, PanelLink } from "@/lib/cab/panel-link";
import { MAX_SHARED, TRUCK_MIN, validHeight } from "@/lib/cab/shared";
import { TruckPage, truckText } from "@/components/cab/truck-page";
import { useTruckHeights } from "@/components/cab/use-truck";
import { setTruckHeight, showReg, unitOf } from "@/lib/cab/shift-log";
import { TimeSheet, useShiftLog } from "@/components/cab/time-sheet";
import { takeShared } from "@/lib/cab/card-file";
import { GUIDE_STEPS, type GuideStep, type Phone, SetupGuide, fromIcon, hasBluetooth, panelCode, thisPhone } from "@/components/cab/setup-guide";
import { Face38, type Shown } from "@/components/cab/face38";
import { LeaveAt, MapWatchSheet, useMapWatch } from "@/components/cab/map-watch";
import { MAP_ID } from "@/lib/cab/watch";
import { type RouteAnswer, type SavedRoute, loadRoutes, storeRoutes } from "@/lib/cab/truck-map";
import { RouteMap } from "@/components/cab/route-map";
import { InviteQr } from "@/components/cab/invite-qr";
import { type Invite, readInvite } from "@/lib/cab/invite";
import { SharedMeta, SharedPanel, useSharedTrailers } from "@/components/cab/shared-sync";
import {
  NORDIC_RX,
  NORDIC_TX,
  NORDIC_UART,
  heightFrom,
  heightBody,
  pageBody,
  NO_TURNS,
  fwAtLeast,
  FW_QUEUES,
  FW_LIGHT,
  FW_LOW,
  LIGHT_START,
  type Light,
  lightBody,
  lightFrom,
} from "@/lib/cab/model";
const STORAGE = "cab-card-v1";
const MAX_TRAILERS = MAX_SHARED;
type Pair = { id: string; name: string };

/** A trailer's height, saved once and then used automatically. */
type Spec = { feet: number; inches: number };
/** A new trailer's height while it is being chosen: nothing is chosen for the driver. */
type Pick = { feet: number | null; inches: number | null };
const NO_PICK: Pick = { feet: null, inches: null };
function picked2(p: Pick): Spec | null {
  return p.feet === null || p.inches === null ? null : { feet: p.feet, inches: p.inches };
}

/** Right after Send the panel may still report the height before it, until it has redrawn. */
const SETTLE_MS = 10_000;
/** After the panel was asked back to its height page it may still report the old one for this long: it draws first. */
const PAGE_SETTLE_MS = 6000;
/** After a tap on the light the answers already under way are not listened to. */
const LIGHT_SETTLE_MS = 1500;
/** Longest wait for the panel's answers to be switched on before the first question goes out. */
const ANSWERS_MS = 1000;
function matches(e: Echo, s: Sent) {
  return e.feet === s.feet && e.inches === s.inches && e.trailer === s.trailer;
}

/** What the panel last confirmed (or reported by itself). */
type Sent = { feet: number; inches: number; trailer: string; fromList: boolean };

type Saved = {
  /** Known trailers by ID, upper case. Edited only in Settings. */
  trailers: Record<string, Spec>;
  sent: Sent | null;
  /** Where the weather is for. */
  loc: Loc | null;
  /** Keep the phone screen on while the app is open. */
  awake: boolean;
  pair: Pair | null;
  /** The watched route, MAP_ID + its id. An older version's typed route can still stand here: then none is watched. */
  journeyId: string;
  /** When the driver leaves. Null: now. */
  leaveMs: number | null;
  /** List only closures and accidents. */
  onlySerious: boolean;
  /** What takes turns on the picture. */
  pic: Pic;
  /** The daily timer of the panel's light. */
  timer: LampTimer;
  /** false: this driver has no panel, the height shows on the phone only. null: not asked yet. */
  hasPanel: boolean | null;
  phone: Phone | null;
  /** Where the setup guide stands. null: not decided yet, see firstGuide. */
  guide: GuideStep | null;
};

const DEFAULTS: Saved = {
  trailers: {},
  sent: null,
  loc: null,
  awake: true,
  pair: null,
  journeyId: "",
  leaveMs: null,
  onlySerious: false,
  pic: PIC_DEFAULT,
  timer: TIMER_OFF,
  hasPanel: null,
  phone: null,
  guide: null,
};

/** What the guide does when the app opens. Someone already using the app never sees it by itself. */
function firstGuide(s: Saved, invite: Invite | null): Saved {
  // The link copied for Bluefy or Chrome: the questions are answered already.
  const link = invite?.panel === true;
  // Opened from Settings and left half way: it does not come back by itself.
  if (s.pair) return { ...s, hasPanel: true, guide: "done" };
  if (link) return { ...s, hasPanel: true, phone: thisPhone(), guide: hasBluetooth() ? "connect" : "browser" };
  if (s.sent || Object.keys(s.trailers).length) return { ...s, guide: "done" };
  if (s.guide) return s;
  // The icon on an iPhone keeps its own data and never has Bluetooth: no panel, and nothing to install.
  if (fromIcon() && thisPhone() === "iphone" && !hasBluetooth()) return { ...s, phone: "iphone", hasPanel: false, guide: "team" };
  return { ...s, phone: thisPhone(), guide: "ask" };
}


type BleChar = {
  writeValue?: (value: BufferSource) => Promise<void>;
  writeValueWithoutResponse?: (value: BufferSource) => Promise<void>;
  startNotifications?: () => Promise<unknown>;
  addEventListener?: (type: string, cb: (ev: Event) => void) => void;
  value?: DataView;
};

type BleService = {
  getCharacteristic: (uuid: string) => Promise<BleChar>;
};

type BleDevice = {
  id: string;
  name?: string;
  gatt?: {
    connected?: boolean;
    connect: () => Promise<{
      getPrimaryService: (uuid: string) => Promise<BleService>;
    }>;
    disconnect?: () => void;
  };
  addEventListener?: (type: string, cb: () => void, opts?: { once?: boolean }) => void;
  watchAdvertisements?: (opts?: { signal?: AbortSignal }) => Promise<void>;
};

type ChooserOptions = {
  acceptAllDevices?: boolean;
  filters?: ({ services: string[] } | { name: string } | { namePrefix: string })[];
  optionalServices?: string[];
};

/** What the phone's Bluetooth list shows: only this phone's own panel when its code is known, else every Cab Card. */
function chooserFor(pair: Pair | null): ChooserOptions {
  const own = pair && panelCode(pair.name);
  return {
    filters: own ? [{ name: pair.name }] : [{ services: [NORDIC_UART] }, { namePrefix: "Cab Card" }],
    optionalServices: [NORDIC_UART],
  };
}

type BluetoothApi = {
  getDevices?: () => Promise<BleDevice[]>;
  requestDevice: (opts: ChooserOptions) => Promise<BleDevice>;
};

function bluetooth(): BluetoothApi | undefined {
  return (navigator as Navigator & { bluetooth?: BluetoothApi }).bluetooth;
}

function trailerId(value: string) {
  return value.toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 10);
}

function cleanTrailers(value: unknown): Record<string, Spec> {
  const out: Record<string, Spec> = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [rawId, spec] of Object.entries(value as Record<string, unknown>)) {
      const id = trailerId(rawId);
      const s = spec as Partial<Spec> | null;
      if (!id || !s) continue;
      out[id] = clampHeight(Number(s.feet), Number(s.inches));
    }
  }
  return out;
}

/** Heights from a file: anything outside 13'0" to 16'11" is refused, never changed to the nearest one. */
function readImport(value: unknown): { good: Record<string, Spec>; bad: string[] } {
  const good: Record<string, Spec> = {};
  const bad: string[] = [];
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [rawId, spec] of Object.entries(value as Record<string, unknown>)) {
      const id = trailerId(rawId);
      const s = spec as Partial<Spec> | null;
      const h = s && typeof s === "object" && typeof s.feet === "number" && typeof s.inches === "number" ? validHeight(s.feet, s.inches) : null;
      if (id && id === rawId.trim().toUpperCase() && h) good[id] = h;
      else bad.push(rawId.slice(0, 12));
    }
  }
  return { good, bad };
}

function cleanSent(value: unknown): Sent | null {
  const s = value as Partial<Sent> | null | undefined;
  if (!s || typeof s !== "object") return null;
  if (typeof s.feet !== "number" || typeof s.inches !== "number") return null;
  return { ...clampHeight(s.feet, s.inches, TRUCK_MIN), trailer: trailerId(String(s.trailer ?? "")), fromList: s.fromList === true };
}

function heightText(spec: Spec) {
  return `${spec.feet}'${spec.inches}"`;
}

/** All that is stored under the key. What this version does not use (typed routes, page turns) goes back
 *  unchanged, so an older version of the app finds it again. */
function readStored(): Record<string, unknown> {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE) ?? "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function loadSaved(): Saved {
  const parsed = readStored();
  const pair = parsed.pair as Partial<Pair> | null | undefined;
  return {
    trailers: cleanTrailers(parsed.trailers),
    sent: cleanSent(parsed.sent),
    loc: cleanLoc(parsed.loc),
    awake: parsed.awake !== false,
    pair: pair && pair.id ? { id: String(pair.id), name: String(pair.name || "Cab panel") } : null,
    journeyId: typeof parsed.journeyId === "string" ? parsed.journeyId : "",
    leaveMs: typeof parsed.leaveMs === "number" ? parsed.leaveMs : null,
    onlySerious: parsed.onlySerious === true,
    pic: cleanPic(parsed.pic),
    timer: cleanTimer(parsed.timer),
    hasPanel: typeof parsed.hasPanel === "boolean" ? parsed.hasPanel : null,
    phone: parsed.phone === "iphone" || parsed.phone === "android" ? parsed.phone : null,
    guide: GUIDE_STEPS.find((g) => g === parsed.guide) ?? null,
  };
}

/** The pages. Settings has pages of its own; Back goes one step up. */
type Page = "home" | "roads" | "time" | "settings" | "trailers" | "truck" | "panel" | "team" | "picture" | "warnings" | "screen" | "light" | "timer" | "guide" | "language" | "manual" | "chapter";
const TITLES: Record<Exclude<Page, "home">, string> = {
  roads: "Roads",
  time: "Time",
  settings: "Settings",
  trailers: "Trailer list",
  truck: "Truck height",
  panel: "Panel",
  team: "Team and name",
  picture: "Picture",
  warnings: "Road warnings",
  screen: "Screen",
  light: "Panel light",
  timer: "Light timer",
  guide: "Setup",
  language: "Language",
  manual: "User guide",
  chapter: "User guide",
};
const picTime = (s: number) => (s === 0 ? "Off" : s === 60 ? "1 min" : `${s} s`);
const above = (page: Page): Page => (["home", "roads", "time", "settings"].includes(page) ? "home" : page === "guide" ? "panel" : page === "timer" ? "light" : page === "chapter" ? "manual" : "settings");

export function CabApp() {
  const [saved, setSaved] = useState<Saved>(DEFAULTS);
  const [ready, setReady] = useState(false);
  const [page, setPage] = useState<Page>("home");
  /** The open chapter of the user guide. */
  const [chapter, setChapter] = useState(0);
  /** Where the setup guide was opened. */
  const guideFrom = useRef<Page>("panel");
  const openSetup = () => {
    setLinkMsg("");
    guideFrom.current = page;
    setSaved((s) => ({ ...s, guide: "ask" }));
    open("guide");
  };
  /** Only draws the app again: the language itself is kept in src/i18n. */
  const [, setShownLang] = useState(lang());
  const [langMsg, setLangMsg] = useState("");
  const [unread, setUnread] = useState(mustRead);
  const pickLang = async (code: Lang) => {
    setLangMsg("");
    if (await setLang(code)) setShownLang(code);
    else setLangMsg("The language could not be loaded. Check the signal and try again.");
  };
  /** How many pages the phone's own Back can undo. */
  const depth = useRef(0);
  const open = (next: Page) => {
    window.history.pushState({ cab: next }, "");
    depth.current++;
    setPage(next);
  };
  const back = () => {
    if (depth.current > 0) window.history.back();
    else setPage("home");
  };
  /** Working time log. Kept on this phone; nothing of it goes to the panel or the shared list. */
  const shiftLog = useShiftLog();
  /** Card files that came through the phone's Share list. */
  const [sharedCard, setSharedCard] = useState<Blob[] | null>(null);
  useEffect(() => {
    void takeShared().then((files) => {
      if (!files) return;
      setSharedCard(files);
      setPage("time");
    });
    navigator.serviceWorker?.register("/sw.js").catch(() => undefined);
  }, []);
  const [now, setNow] = useState(() => new Date());
  const [linkMsg, setLinkMsg] = useState("");
  /** The phone's list was closed without a choice: the panel may have got a new name. */
  const [notListed, setNotListed] = useState(false);
  // Bluetooth diagnostics, shown in Settings > Panel: why the app could not reconnect by itself.
  const [bleDiag, setBleDiag] = useState<string[]>([]);
  const diag = (line: string) => {
    const t = new Date();
    const hhmmss = [t.getHours(), t.getMinutes(), t.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
    setBleDiag((d) => [`${hhmmss} ${line}`, ...d].slice(0, 6));
  };
  const [linkStatus, setLinkStatus] = useState<"off" | "connecting" | "on">("off");
  const [newId, setNewId] = useState("");
  const [newSpec, setNewSpec] = useState<Pick>(NO_PICK);
  const [quickId, setQuickId] = useState("");
  /** The panel has answered once on this link, so its firmware and height are known. */
  const [panelReady, setPanelReady] = useState(false);
  /** When the panel was last asked back to its height page. */
  const askedHeight = useRef(0);
  /** Kept, so the browser does not drop it together with its listener. */
  const txRef = useRef<BleChar | null>(null);
  const answer = useRef("");
  const justSent = useRef<{ next: Sent; until: number } | null>(null);
  const answerLen = useRef(0);
  const [editId, setEditId] = useState<string | null>(null);
  const [confirmDrop, setConfirmDrop] = useState<string | null>(null);
  const [listMsg, setListMsg] = useState("");
  const [confirmChange, setConfirmChange] = useState(false);
  const [invitedTeam, setInvitedTeam] = useState("");
  const [qrOpen, setQrOpen] = useState(false);
  const rxRef = useRef<BleChar | null>(null);
  const deviceRef = useRef<BleDevice | null>(null);
  const wantLink = useRef(false);
  const connecting = useRef(false);
  const forceChooser = useRef(false);
  const linkGen = useRef(0);
  /** The driver stopped the search. Not saved: the app always searches when it opens. */
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  /** No connection may come up now. While paused only a Send lifts this, for one try. */
  const blocked = useRef(false);
  const advertStop = useRef<AbortController | null>(null);
  const attaching = useRef<BleDevice | null>(null);
  function pauseSearch(on: boolean) {
    pausedRef.current = on;
    blocked.current = on;
    setPaused(on);
  }
  const listened = useRef(new WeakSet<BleDevice>());
  /** Counts "Change panel": whatever began before it (a connect, a Send) must not end up on the old panel. */
  const panelChanges = useRef(0);
  /** This phone cannot reach the saved panel by itself: the driver has to pick it from the list. */
  const [needsTap, setNeedsTap] = useState(false);
  const [fw, setFw] = useState("");
  /** The same for work that waits for the panel's first answer. */
  const fwNow = useRef("");
  const [locMsg, setLocMsg] = useState("");
  const [locBusy, setLocBusy] = useState(false);
  /** Weather for the preview, fetched by the phone the same way the panel does. */
  // The last good forecast stays on show (with its own time and place) until a newer one arrives, as on the panel.
  const [wx, setWx] = useState<(Wx & { place: string }) | null>(null);
  useEffect(() => {
    try {
      const raw = localStorage.getItem("cab-wx-v1");
      if (raw) setWx(JSON.parse(raw));
    } catch {
      /* no saved forecast */
    }
  }, []);
  const booted = useRef(false);

  useEffect(() => {
    const invite = readInvite(window.location.hash);
    // Out of the address bar at once, with the team code in it.
    if (invite) window.history.replaceState(null, "", window.location.pathname + window.location.search);
    setInvitedTeam(invite?.team ?? "");
    const first = firstGuide(loadSaved(), invite);
    setSaved(first);
    // Only a new driver is led to the guide; for everyone else it waits in Settings.
    if (first.guide !== "done") {
      setPage("guide");
    }
    setReady(true);
    // The same address with another # does not load the page again by itself.
    const onHash = () => {
      if (readInvite(window.location.hash)) window.location.reload();
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    if (!ready) return;
    localStorage.setItem(STORAGE, JSON.stringify({ ...readStored(), ...saved }));
  }, [saved, ready]);

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 15000);
    return () => window.clearInterval(id);
  }, []);

  // What the panel shows: only what was confirmed with Send.
  const sent = saved.sent;
  const height = useMemo(() => heightFrom(sent?.feet ?? 13, sent?.inches ?? 0), [sent?.feet, sent?.inches]);

  // Shared trailer list on the website: uploads local changes, fills in trailers other drivers saved.
  const listed = sent?.trailer ? saved.trailers[sent.trailer] : undefined;
  const shared = useSharedTrailers({
    ready,
    trailers: saved.trailers,
    draftId: quickId,
    setTrailers: (next) => setSaved((s) => ({ ...s, trailers: next })),
  });
  const truck = unitOf(shiftLog.log, shiftLog.log.unit);
  /** The registration whose height is being looked up. */
  const looking = useTruckHeights(shiftLog.log, shiftLog.change, shared.view.code);
  // A team code that came with a scanned QR code. A phone that is on a shared list already stays on it.
  const { join } = shared;
  useEffect(() => {
    if (!invitedTeam) return;
    setInvitedTeam("");
    if (!shared.view.code) join(invitedTeam, shared.view.name);
  }, [invitedTeam, shared.view, join]);
  // Routes drawn on the truck map. They live in their own storage on this phone.
  const [mapRoutes, setMapRoutes] = useState<SavedRoute[]>(() => (typeof window === "undefined" ? [] : loadRoutes()));
  const watch = useMapWatch({
    routes: mapRoutes,
    journeyId: saved.journeyId,
    team: shared.state === "bad-code" ? "" : shared.view.code,
    now: sent,
    leaveMs: saved.leaveMs ?? null,
    onlySerious: saved.onlySerious,
    nowMs: now.getTime(),
    onChecked: (id, choice, drawn, was) => {
      // From the storage, not from here: the map may have saved something since. Not over a way drawn again meanwhile.
      const same = (d: RouteAnswer) => JSON.stringify(d) === JSON.stringify(was);
      const next = loadRoutes().map((r) => (r.id !== id ? r : { ...r, choices: r.choices.map((c) => (c.id === choice && same(c.drawn) ? { ...c, drawn } : c)) }));
      storeRoutes(next);
      setMapRoutes(next);
    },
  });
  const watching = watch?.route.id ?? "";
  const pickWay = (choice: string) => {
    const next = mapRoutes.map((r) => (r.id === watching ? { ...r, pick: choice } : r));
    setMapRoutes(next);
    storeRoutes(next);
  };

  const [quickOpen, setQuickOpen] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const [mapStart, setMapStart] = useState<string>();
  const [mapAlt, setMapAlt] = useState(false);
  // The phone's own Back goes one page up instead of leaving the app. An open window closes first; the map has its own way out.
  const onBack = useRef(() => {});
  onBack.current = () => {
    if (closePad()) return window.history.pushState({ cab: page }, "");
    if (mapOpen || quickOpen || qrOpen) {
      window.history.pushState({ cab: page }, "");
      if (mapOpen) return;
      setQuickOpen(false);
      setQuickId("");
      setQrOpen(false);
      return;
    }
    if (!depth.current) guard.current = false;
    depth.current = Math.max(0, depth.current - 1);
    // The light's page can be opened from the main page too.
    setPage(page === "light" && !depth.current ? "home" : page === "guide" ? guideFrom.current : above(page));
  };
  // A window on the main page needs a step of its own in the history, else Back would leave the app.
  const guard = useRef(false);
  const anyOpen = mapOpen || quickOpen || qrOpen;
  useEffect(() => {
    if (!anyOpen || depth.current || guard.current) return;
    guard.current = true;
    window.history.pushState({ cab: "home" }, "");
  }, [anyOpen]);
  useEffect(() => {
    const go = () => onBack.current();
    window.addEventListener("popstate", go);
    return () => window.removeEventListener("popstate", go);
  }, []);
  const openMap = (route?: string, alt = false) => {
    setMapStart(route);
    setMapAlt(alt);
    setMapOpen(true);
  };
  /** The only way a height or trailer reaches the panel. A new trailer goes on the list here.
   *  Resolves to "" once the height has gone out, else to what is wrong. The picture then shows what was sent,
   *  and goes back to the panel's own height if the panel reports another one. */
  async function sendNow({ id, spec, fromList: isKnown }: { id: string; spec: Spec; fromList: boolean }): Promise<string> {
    // A number this phone does not know may already be on the shared list.
    if (id && !isKnown) {
      const row = await shared.lookup(id);
      if (row) return `${id} is already on the shared list: ${heightText(row)}. Check it, then send again.`;
    }
    const noPanel = saved.hasPanel === false;
    // Never opens the Bluetooth list.
    if (!noPanel && (!deviceRef.current?.gatt?.connected || !rxRef.current)) await reconnectFromTap(false, true);
    // An older panel refuses a height under 13 feet and would go on showing the one before.
    if (!noPanel && spec.feet < 13 && rxRef.current) {
      for (let i = 0; i < 20 && !fwNow.current; i++) await new Promise((r) => window.setTimeout(r, 100));
      if (!fwAtLeast(fwNow.current, FW_LOW)) return `NOT SENT: this panel cannot show a height under 13'0" until its software is updated (${FW_LOW}). It still shows the height before. Go by the sign in the cab.`;
    }
    const next: Sent = { feet: spec.feet, inches: spec.inches, trailer: id, fromList: !!id && isKnown };
    const changes = panelChanges.current;
    if (!noPanel) justSent.current = { next, until: Date.now() + SETTLE_MS };
    const ok = noPanel || (await writePanel("height", heightBody(next), (e) => matches(e, next)).catch(() => false));
    if (changes !== panelChanges.current) return "NOT SENT: the panel was changed meanwhile. Check the panel, then send again.";
    if (!ok) {
      justSent.current = null;
      return "NOT SENT: the panel is not connected, so its height did not change. Tap the Bluetooth icon at the top, then send again.";
    }
    const isNew = !!id && !isKnown;
    setSaved((s) => ({
      ...s,
      sent: next,
      trailers: isNew && !s.trailers[id] && Object.keys(s.trailers).length < MAX_TRAILERS ? { ...s.trailers, [id]: { feet: next.feet, inches: next.inches } } : s.trailers,
    }));
    // A truck whose height was just chosen: kept with its registration.
    if (!id && !isKnown && truck) shiftLog.change((l) => setTruckHeight(l, truck.reg, { feet: next.feet, inches: next.inches, at: Date.now(), hot: true }));
    shiftLog.sent({ trailer: id, feet: next.feet, inches: next.inches });
    return "";
  }

  /** Queue a message for the panel (see PanelLink). False when there is no link. */
  const linkRef = useRef<PanelLink | null>(null);
  function writePanel(kind: string, body: string, accept?: (e: Echo) => boolean): Promise<boolean> {
    if (!linkRef.current || !rxRef.current || !deviceRef.current?.gatt?.connected) return Promise.resolve(false);
    return linkRef.current.send(kind, body, accept);
  }
  /** The light in the panel's case. Null until the panel says that it can switch one (fw 3.10+). */
  const [light, setLight] = useState<Light | null>(null);
  const lightAsked = useRef(0);
  // The version comes first in the answer: it is enough when the rest of a long answer got lost on the way.
  const lamp = linkStatus === "on" ? (light ?? (fwAtLeast(fw, FW_LIGHT) ? LIGHT_START : null)) : null;
  const noLamp = linkStatus !== "on" ? "The panel is not connected. Its light can be switched only while it is." : fw ? `The software on this panel (${fw}) cannot switch a light.` : "Waiting for the panel's answer.";
  function changeLight(part: Partial<Light>) {
    if (!lamp) return;
    const next = { ...lamp, ...part };
    lightAsked.current = Date.now();
    setLight(next);
    void writePanel("led", lightBody(next)).catch(() => undefined);
  }
  /** How many switches the panel still has on its list. Null until it says so (fw 3.12+). */
  const [planLeft, setPlanLeft] = useState<number | null>(null);
  const canTime = linkStatus === "on" && (planLeft !== null || fwAtLeast(fw, FW_TIMER));
  const place = saved.loc ? { lat: Math.round(saved.loc.lat * 10) / 10, lon: Math.round(saved.loc.lon * 10) / 10 } : null;
  function changeTimer(part: Partial<LampTimer>) {
    setSaved((s) => {
      const next = { ...s.timer, ...part };
      return { ...s, timer: { ...next, clear: !timerSet(next) && (timerSet(s.timer) || s.timer.clear) } };
    });
  }
  // The coming week goes to the panel on connecting, after a change and once a day.
  const timerKey = JSON.stringify([saved.timer, place, now.toDateString()]);
  useEffect(() => {
    if (!canTime || !panelReady) return;
    const { timer } = saved;
    const id = window.setTimeout(() => {
      const body = timerSet(timer) ? planBody(timer, place, Date.now()) : timer.clear ? NO_PLAN : "";
      if (!body) return;
      void writePanel("led-plan", body)
        .then((ok) => {
          if (ok && body === NO_PLAN) setSaved((s) => (timerSet(s.timer) ? s : { ...s, timer: { ...s.timer, clear: false } }));
        })
        .catch(() => undefined);
    }, 800);
    return () => window.clearTimeout(id);
  }, [canTime, panelReady, timerKey]);
  function dropLink() {
    setLight(null);
    setPlanLeft(null);
    linkRef.current?.close();
    linkRef.current = null;
    rxRef.current = null;
    setPanelReady(false);
  }

  /** The panel shows nothing but height and trailer: from any other page (its own buttons) it is called back. */
  function keepOnHeight(page: number) {
    if (page === 0 || Date.now() - askedHeight.current < PAGE_SETTLE_MS) return;
    askedHeight.current = Date.now();
    void writePanel(PAGE_KIND, pageBody(0)).catch(() => undefined);
  }

  function applyFromPanel(part: string) {
    // An answer longer than one Bluetooth packet can come in pieces, or cut at the end.
    answer.current = part.startsWith("{") ? part : answer.current + part;
    let text = answer.current;
    if (!text.trimEnd().endsWith("}")) {
      const head = text.match(/^\{.*?"feet":\d+,"inches":\d+,"page":\d+,"trailer":"[^"]*"/);
      if (!head) return;
      text = `${head[0]}}`;
    }
    try {
      const msg = JSON.parse(text) as { feet?: number; inches?: number; page?: number; fw?: string; trailer?: string; fromList?: number; name?: string; ledPlan?: number };
      if (typeof msg.fw === "string") {
        setFw(msg.fw);
        fwNow.current = msg.fw;
        if (linkRef.current) linkRef.current.queues = fwAtLeast(msg.fw, FW_QUEUES);
      }
      const name = msg.name;
      if (typeof name === "string" && panelCode(name)) setSaved((s) => (s.pair && s.pair.name !== name ? { ...s, pair: { ...s.pair, name } } : s));
      if (typeof msg.page === "number") keepOnHeight(msg.page);
      // An answer from before the last tap is not what the light does now.
      if (typeof msg.ledPlan === "number") setPlanLeft(msg.ledPlan);
      const told = lightFrom(msg);
      if (told && Date.now() - lightAsked.current > LIGHT_SETTLE_MS) setLight(told);
      if (typeof msg.feet !== "number" || typeof msg.inches !== "number") return;
      const said: Echo = { feet: msg.feet, inches: msg.inches, trailer: String(msg.trailer ?? "") };
      linkRef.current?.echo(said);
      const js = justSent.current;
      if (js && !matches(said, js.next) && Date.now() < js.until) return;
      justSent.current = null;
      // The panel says what it shows. That is "sent"; the height being edited is left alone.
      const h = clampHeight(msg.feet, msg.inches, TRUCK_MIN);
      setSaved((s) => {
        const shown: Sent = {
          ...h,
          trailer: typeof msg.trailer === "string" ? trailerId(msg.trailer) : (s.sent?.trailer ?? ""),
          fromList: typeof msg.fromList === "number" ? msg.fromList === 1 : (s.sent?.fromList ?? false),
        };
        const same =
          !!s.sent &&
          s.sent.feet === shown.feet &&
          s.sent.inches === shown.inches &&
          s.sent.trailer === shown.trailer &&
          s.sent.fromList === shown.fromList;
        return same ? s : { ...s, sent: shown };
      });
    } catch {
      // A piece got lost on the way. What its start said has been used already.
      if (text === answer.current) diag(`Panel answer damaged, ${text.length} characters arrived.`);
    }
  }

  /** Listen to the panel's reports. The panel takes pages and heights without this too. */
  async function switchOnAnswers(service: BleService, link: PanelLink) {
    try {
      const tx = await service.getCharacteristic(NORDIC_TX);
      if (linkRef.current !== link) return;
      txRef.current = tx;
      answer.current = "";
      answerLen.current = 0;
      tx.addEventListener?.("characteristicvaluechanged", (ev) => {
        const view = (ev.target as BleChar | null)?.value;
        if (!view || linkRef.current !== link) return;
        const text = new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
        if (text.length !== answerLen.current) {
          answerLen.current = text.length;
          diag(`Panel answer: ${text.length} bytes${text.trimEnd().endsWith("}") ? "" : ", cut"}.`);
        }
        applyFromPanel(text);
      });
      await tx.startNotifications?.();
    } catch (err) {
      // The panel still takes pages and heights without its answers.
      diag(`Panel answers cannot be switched on: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function attach(device: BleDevice, mine = saved.pair) {
    setLinkStatus("connecting");
    setLinkMsg("");
    attaching.current = device;
    const changes = panelChanges.current;
    // Another panel than this phone's own never gets connected by a wrong pick; that takes Change panel.
    const own = panelCode(mine?.name);
    const other = panelCode(device.name);
    if (own && other && own !== other && device.id !== mine?.id) throw new Error(`That is panel ${other}, yours is ${own}. To switch, use Change panel in Settings.`);
    const server = await device.gatt?.connect();
    if (!server) throw new Error("no gatt");
    const service = await server.getPrimaryService(NORDIC_UART);
    const rx = await service.getCharacteristic(NORDIC_RX);
    if (blocked.current || changes !== panelChanges.current) {
      device.gatt?.disconnect?.();
      throw new Error("search stopped");
    }
    // Connected: if the link drops later, the app looks for the panel again.
    pauseSearch(false);
    dropLink();
    rxRef.current = rx;
    const link = new PanelLink(async (chunk) => {
      for (;;) {
        if (!device.gatt?.connected) throw new Error("link dropped");
        try {
          if (rx.writeValueWithoutResponse) await rx.writeValueWithoutResponse(chunk);
          else if (rx.writeValue) await rx.writeValue(chunk);
          else throw new Error("no write");
          return;
        } catch (err) {
          // Android does one Bluetooth step at a time: while the answers are being switched on a write can be refused.
          if (answersSet) throw err;
          await new Promise((r) => setTimeout(r, 100));
        }
      }
    });
    linkRef.current = link;
    let answersSet = false;
    // Once per connection and beside the link: pages and heights do not wait for this.
    const answers = switchOnAnswers(service, link).finally(() => {
      answersSet = true;
    });
    // The phone can go on showing the old name of a renamed panel: the name from its own answer stays.
    const pair = { id: device.id, name: (device.id === mine?.id && own ? mine?.name : device.name) || "Cab panel" };
    diag(`Connected to ${pair.name}.`);
    wantLink.current = true;
    deviceRef.current = device;
    setNeedsTap(false);
    setSaved((s) => ({ ...s, pair, hasPanel: true, guide: s.guide === "connect" || s.guide === "help" ? "mine" : s.guide }));
    setLinkStatus("on");
    setNotListed(false);
    setLinkMsg(`Linked to ${pair.name}. It stays linked while this page is open.`);
    if (!listened.current.has(device)) {
      listened.current.add(device);
      device.addEventListener?.("gattserverdisconnected", () => {
        if (deviceRef.current !== device) return;
        diag("Panel dropped the link.");
        dropLink();
        setLinkStatus("off");
        setLinkMsg(wantLink.current ? `${pair.name} dropped. Tap any button to reconnect.` : `${pair.name} dropped.`);
      });
    }
    // Ask first: the answer brings the firmware version and the height the panel shows. The app never
    // sends a height by itself, so another driver's phone cannot change it just by connecting.
    void Promise.race([answers, new Promise((r) => setTimeout(r, ANSWERS_MS))])
      .then(() => link.send("ping", PING))
      .catch(() => false)
      .then(() => {
        if (linkRef.current !== link) return;
        setPanelReady(true);
        window.setTimeout(() => {
          if (linkRef.current === link && !answerLen.current) diag("No answer from the panel yet.");
        }, 3000);
      });
  }

  function withTimeout<T>(promise: Promise<T>, ms: number) {
    return new Promise<T>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error("timeout")), ms);
      promise.then(
        (value) => {
          window.clearTimeout(timer);
          resolve(value);
        },
        (err) => {
          window.clearTimeout(timer);
          reject(err);
        },
      );
    });
  }

  /** Chrome only connects to a remembered device after it has heard it advertise in this session;
   *  otherwise gatt.connect() fails with "no longer in range". So listen first, then connect. */
  function waitForAdvert(device: BleDevice, ms: number) {
    if (!device.watchAdvertisements || !device.addEventListener) return Promise.resolve();
    const stop = new AbortController();
    advertStop.current = stop;
    return new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        reject(new Error("panel not heard (is it on and near?)"));
        stop.abort();
      }, ms);
      stop.signal.addEventListener("abort", () => {
        window.clearTimeout(timer);
        reject(new Error("search stopped"));
      });
      device.addEventListener!(
        "advertisementreceived",
        () => {
          window.clearTimeout(timer);
          resolve();
          stop.abort();
        },
        { once: true },
      );
      device.watchAdvertisements!({ signal: stop.signal }).catch((err) => {
        window.clearTimeout(timer);
        reject(err);
      });
    });
  }

  /** The small icon beside the Bluetooth icon: stop looking for a panel that is off or far away. */
  function stopSearch() {
    pauseSearch(true);
    wantLink.current = false;
    forceChooser.current = false;
    linkGen.current++;
    connecting.current = false;
    advertStop.current?.abort();
    if (!attaching.current?.gatt?.connected || !rxRef.current) attaching.current?.gatt?.disconnect?.();
    diag("Search stopped by you.");
    setLinkStatus("off");
    setLinkMsg("Search stopped. Tap the Bluetooth icon to search again.");
  }

  function startSearch(gesture: boolean) {
    pauseSearch(false);
    void reconnectFromTap(gesture);
  }

  const device0HasAdverts = useRef(true);
  /** While the search is stopped only a Send may try (once); the icons start it again with startSearch. */
  async function reconnectFromTap(gesture: boolean, sending = false) {
    if ((pausedRef.current && !sending) || saved.hasPanel === false) return;
    const api = bluetooth();
    if (!api) {
      setLinkMsg("Bluetooth needs Chrome on the phone.");
      return;
    }
    if (deviceRef.current?.gatt?.connected && rxRef.current) {
      setLinkStatus("on");
      return;
    }
    if (!gesture && !deviceRef.current) {
      if (!saved.pair?.id) return;
      if (!api.getDevices) {
        // Nothing to search with: this phone needs a tap and the list every time the app opens.
        if (!needsTap) diag("This Chrome cannot remember devices (no getDevices).");
        forceChooser.current = true;
        setNeedsTap(true);
        return;
      }
    }
    // A connect already running: let it finish. A tap opens the list only when the panel is not remembered.
    if (connecting.current && !(gesture && forceChooser.current)) return;
    const gen = ++linkGen.current;
    let remembered = false;
    connecting.current = true;
    wantLink.current = true;
    blocked.current = false;
    setLinkStatus("connecting");
    setLinkMsg("Connecting…");
    try {
      if (gesture && forceChooser.current) {
        forceChooser.current = false;
        const device = await api.requestDevice(chooserFor(saved.pair));
        if (gen !== linkGen.current) return;
        await attach(device);
        return;
      }
      let device = deviceRef.current ?? undefined;
      if ((!device || !device.gatt) && api.getDevices && saved.pair?.id) {
        const devices = await api.getDevices();
        if (gen !== linkGen.current) return;
        device = devices.find((item) => item.id === saved.pair!.id);
        diag(`Chrome remembers ${devices.length} device(s); saved panel ${device ? "found" : "NOT found"}.`);
      } else if (!device && !api.getDevices) {
        diag("This Chrome cannot remember devices (no getDevices).");
      } else if (!device && !saved.pair?.id) {
        diag("No saved panel on this phone.");
      }
      if (device) {
        remembered = true;
        device0HasAdverts.current = !!device.watchAdvertisements;
        if (!device.gatt?.connected) {
          setLinkMsg("Looking for the panel\u2026");
          // Not proven yet that an iPhone browser reports the panel's adverts: then try to connect without one.
          const apple = thisPhone() === "iphone";
          await waitForAdvert(device, apple ? 5000 : 15000).catch((err) => {
            if (!apple || gen !== linkGen.current) throw err;
          });
          if (gen !== linkGen.current) return;
          diag("Panel heard, connecting.");
        }
        await withTimeout(attach(device), 8000);
        return;
      }
      forceChooser.current = true;
      setNeedsTap(true);
      setLinkStatus("off");
      setLinkMsg("Tap again and choose Cab Card.");
    } catch (err) {
      if (gen !== linkGen.current) return;
      const message = err instanceof Error ? err.message : "";
      if (/cancel/i.test(message)) {
        setLinkStatus("off");
        setNotListed(!!panelCode(saved.pair?.name));
        setLinkMsg("Choose Cab Card in the list.");
        return;
      }
      diag(`Connect failed: ${message || String(err)}`);
      setLinkStatus("off");
      if (remembered) {
        // Chrome knows the panel but could not reach it. Keep trying quietly; a tap on the link icon
        // (the only tap that may open Chrome's list now) picks it from the list instead.
        if (!device0HasAdverts.current) diag("This Chrome cannot watch for the panel (no watchAdvertisements): turn on chrome://flags Experimental Web Platform features.");
        forceChooser.current = true;
        setLinkMsg(pausedRef.current ? "Panel not answering. Tap the Bluetooth icon to search again." : "Panel not answering. Trying again\u2026 or tap the Bluetooth icon.");
        return;
      }
      forceChooser.current = true;
      setLinkMsg("Not connected. Tap any button again and choose Cab Card.");
    } finally {
      if (gen === linkGen.current) {
        connecting.current = false;
        if (pausedRef.current) {
          // That was the one try of a Send. The search stays stopped.
          wantLink.current = false;
          blocked.current = true;
        }
      }
    }
  }

  /** Opens the phone's Bluetooth list at once. all: every device, for a panel the short list does not show. */
  async function pairNew(all = false, pair = saved.pair) {
    const api = bluetooth();
    if (!api) {
      setLinkMsg(thisPhone() === "iphone" ? "Bluetooth needs the Bluefy app on an iPhone." : "Bluetooth needs Chrome on Android.");
      return;
    }
    // A quiet search still running gives way to this tap.
    const gen = ++linkGen.current;
    advertStop.current?.abort();
    connecting.current = true;
    pauseSearch(false);
    wantLink.current = true;
    setLinkStatus("connecting");
    setLinkMsg("");
    try {
      const device = await api.requestDevice(all ? { acceptAllDevices: true, optionalServices: [NORDIC_UART] } : chooserFor(pair));
      if (gen !== linkGen.current) return;
      await attach(device, pair);
    } catch (err) {
      if (gen !== linkGen.current) return;
      const message = err instanceof Error ? err.message : "";
      diag(`Connect failed: ${message || String(err)}`);
      wantLink.current = !!saved.pair;
      forceChooser.current = true;
      setNeedsTap(true);
      setLinkStatus("off");
      const closed = /cancel/i.test(message) || (err instanceof DOMException && err.name === "NotFoundError");
      setNotListed(closed && !!pair && !!panelCode(pair.name));
      setLinkMsg(/^That is panel/.test(message) ? message : closed ? "No panel chosen." : "Could not connect. Check that the panel is on and near, then try again.");
    } finally {
      if (gen === linkGen.current) connecting.current = false;
    }
  }

  /** Forget this panel and really hang up, so nothing more can reach it. The picture is empty until a height is known again. */
  function leavePanel() {
    panelChanges.current++;
    linkGen.current++;
    connecting.current = false;
    advertStop.current?.abort();
    pauseSearch(false);
    wantLink.current = false;
    forceChooser.current = false;
    justSent.current = null;
    const old = [deviceRef.current, attaching.current];
    deviceRef.current = null;
    attaching.current = null;
    dropLink();
    for (const device of old) device?.gatt?.disconnect?.();
    setNeedsTap(false);
    setFw("");
    fwNow.current = "";
    setLinkStatus("off");
    setLinkMsg("");
    setSaved((s) => ({ ...s, pair: null, sent: null }));
  }

  /** Needs a tap: the list for the new panel opens at once. Closed without a choice, no panel is connected. */
  function changePanel() {
    leavePanel();
    void pairNew(false, null);
  }

  function setHasPanel(yes: boolean) {
    if (yes !== (saved.hasPanel ?? true)) leavePanel();
    setSaved((s) => ({ ...s, hasPanel: yes }));
  }

  /** The guide is part of Settings; when it ends, the main page is free again. */
  function goGuide(guide: GuideStep) {
    setLinkMsg("");
    setPage(guide === "done" ? "home" : "guide");
    setSaved((s) => ({ ...s, guide }));
  }

  // Trailer list (Settings). Known trailers set the height by themselves on the Height page.
  function addTrailer() {
    const id = trailerId(newId);
    if (!id) {
      setListMsg("Type the trailer ID first.");
      return;
    }
    const spec = picked2(newSpec);
    if (!spec) {
      setListMsg("Choose the feet and the inches first.");
      return;
    }
    if (saved.trailers[id]) {
      setListMsg(`${id} is already on the list. Tap it below to change it.`);
      return;
    }
    if (Object.keys(saved.trailers).length >= MAX_TRAILERS) {
      setListMsg(`The list is full (${MAX_TRAILERS}). Delete one first.`);
      return;
    }
    setSaved((s) => ({ ...s, trailers: { ...s.trailers, [id]: spec } }));
    setNewId("");
    setNewSpec(NO_PICK);
    setListMsg(`${id} \u2192 ${heightText(spec)} added.`);
  }

  function changeTrailer(id: string, spec: Spec) {
    setSaved((s) => ({ ...s, trailers: { ...s.trailers, [id]: clampHeight(spec.feet, spec.inches) } }));
    setListMsg(`${id} \u2192 ${heightText(spec)}. Press ${saved.hasPanel === false ? "Show on the Height page to see it" : "Send on the Height page to put it on the panel"}.`);
  }

  function dropTrailer(id: string) {
    if (confirmDrop !== id) {
      setConfirmDrop(id);
      return;
    }
    setConfirmDrop(null);
    setEditId(null);
    shared.remove(id);
    setSaved((s) => {
      const rest = { ...s.trailers };
      delete rest[id];
      return { ...s, trailers: rest };
    });
    setListMsg(`${id} deleted.`);
  }

  function exportTrailers() {
    const data = JSON.stringify({ cabCardTrailers: 1, trailers: saved.trailers }, null, 1);
    const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `cab-card-trailers-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setListMsg(`${Object.keys(saved.trailers).length} trailers exported.`);
  }

  async function importTrailers(file: File | undefined) {
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as { trailers?: unknown };
      const { good: incoming, bad } = readImport(parsed.trailers ?? parsed);
      const count = Object.keys(incoming).length;
      const skipped = bad.length ? ` NOT imported, wrong height or number: ${bad.slice(0, 10).join(", ")}${bad.length > 10 ? ` and ${bad.length - 10} more` : ""}.` : "";
      if (!count) {
        setListMsg(`No good trailers found in that file.${skipped}`);
        return;
      }
      if (Object.keys({ ...saved.trailers, ...incoming }).length > MAX_TRAILERS) {
        setListMsg(`Too many: the list holds ${MAX_TRAILERS}. Nothing was imported.`);
        return;
      }
      // Imported heights replace the ones with the same ID; the rest of the list stays.
      setSaved((s) => ({ ...s, trailers: { ...s.trailers, ...incoming } }));
      setListMsg(`${count} trailers imported.${skipped}`);
    } catch {
      setListMsg("That file could not be read.");
    }
  }

  useEffect(() => {
    if (!ready || booted.current) return;
    booted.current = true;
    if (saved.pair?.id) void reconnectFromTap(false);
  }, [ready, saved.pair]);

  useEffect(() => {
    if (!ready || linkStatus !== "off" || !saved.pair?.id) return;
    const timer = window.setInterval(() => {
      if (!wantLink.current) return;
      void reconnectFromTap(false);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [ready, linkStatus, saved.pair]);

  // Weather: when the place changes, then every 10 minutes. The phone looks where it is first, if it may.
  const locKey = saved.loc ? `${saved.loc.lat},${saved.loc.lon}` : "";
  const wxLoad = useRef(async () => {});
  wxLoad.current = async () => {
    const loc = saved.loc;
    if (!loc) return;
    try {
      const next = { ...(await fetchWx(loc.lat, loc.lon)), place: loc.name || "" };
      setWx(next);
      localStorage.setItem("cab-wx-v1", JSON.stringify(next));
    } catch {
      /* keep the last one; the preview says when it was from */
    }
  };
  useEffect(() => {
    if (!ready || !locKey) return;
    void wxLoad.current();
  }, [ready, locKey]);
  const locate = useRef(async () => {});
  locate.current = async () => ((await mayLocate()) ? updateLocation() : wxLoad.current());
  useEffect(() => {
    if (!ready) return;
    void locate.current();
    const id = window.setInterval(() => void locate.current(), 10 * 60_000);
    return () => window.clearInterval(id);
  }, [ready]);

  // Screen stays on while the app is in front (Settings > Screen). Chrome drops the lock when the app is hidden,
  // so it is asked for again each time the app comes back.
  useEffect(() => {
    if (!ready || !saved.awake) return;
    type Lock = { release: () => Promise<void> };
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<Lock> } };
    if (!nav.wakeLock) return;
    let lock: Lock | null = null;
    let stopped = false;
    const take = async () => {
      if (document.visibilityState !== "visible" || stopped) return;
      try {
        lock = await nav.wakeLock!.request("screen");
        if (stopped) void lock.release();
      } catch {
        /* battery saver or not allowed: the screen just sleeps as usual */
      }
    };
    void take();
    const onVis = () => void take();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVis);
      if (lock) void lock.release().catch(() => undefined);
    };
  }, [ready, saved.awake]);

  function freshWx() {
    if (!wx || Date.now() - wx.at > 60_000) void wxLoad.current();
  }

  async function updateLocation() {
    setLocBusy(true);
    setLocMsg("");
    try {
      const pos = await currentPosition();
      const old = saved.loc;
      if (old?.name && metresBetween(old, pos) < SAME_PLACE_M) {
        setSaved((s) => (s.loc ? { ...s, loc: { ...s.loc, at: Date.now() } } : s));
        freshWx();
        return;
      }
      const name = await placeName(pos.lat, pos.lon);
      const loc: Loc = { ...pos, name, at: Date.now() };
      // A new position loads its own weather (locKey).
      if (old && old.lat === loc.lat && old.lon === loc.lon) freshWx();
      setSaved((s) => ({ ...s, loc }));
    } catch (err) {
      freshWx();
      setLocMsg(err instanceof Error ? err.message : "No location.");
    } finally {
      setLocBusy(false);
    }
  }



  useEffect(() => {
    if (linkStatus !== "on" || !panelReady) return;
    // The panel keeps its page turning setting: off, whatever an older version of the app had set.
    void writePanel("settings", NO_TURNS).catch(() => undefined);
  }, [linkStatus, panelReady]);

  useEffect(() => {
    if (linkStatus !== "on") return;
    const timer = window.setInterval(() => {
      void writePanel("ping", PING).catch(() => {
        dropLink();
        setLinkStatus("off");
        setLinkMsg("Link dropped. Tap any button to reconnect.");
      });
    }, 12000);
    return () => window.clearInterval(timer);
  }, [linkStatus]);

  function pickJourney(id: string) {
    setSaved((s) => ({ ...s, journeyId: id }));
  }

  function removeMapRoute(id: string) {
    const rest = loadRoutes().filter((r) => r.id !== id);
    if (!storeRoutes(rest)) return;
    setMapRoutes(rest);
    pickJourney(rest[0] ? MAP_ID + rest[0].id : "");
  }

  const noPanel = saved.hasPanel === false;
  const guide = ready && saved.guide && saved.guide !== "done" ? saved.guide : null;
  // Someone who already uses the app and leaves Settings is done with the guide; the next time Settings is just Settings.
  const guideLeft = !!guide && page !== "guide" && (!!saved.pair || !!sent || Object.keys(saved.trailers).length > 0);
  useEffect(() => {
    if (guideLeft) setSaved((s) => ({ ...s, guide: "done" }));
  }, [guideLeft]);
  /** The panel's icon: a phone that never had a panel, or cannot remember it, gets the list with one tap. */
  const tapLink = () => {
    if (linkStatus === "on") return;
    if (!saved.pair || needsTap) void pairNew();
    else startSearch(true);
  };

  const badge = paused && linkStatus === "off" ? "paused" : linkStatus;
  const searching = saved.pair && !needsTap && linkStatus !== "on";
  const toggle = (label: string, on: boolean, change: (s: Saved) => Partial<Saved>) => (
    <div className="toggle">
      <strong>{label}</strong>
      <button type="button" className={on ? "ghost switch on" : "ghost switch"} aria-label={label} aria-pressed={on} onClick={() => setSaved((s) => ({ ...s, ...change(s) }))}>
        {on ? "On" : "Off"}
      </button>
    </div>
  );
  const line = (label: string, value: string, act: () => void, on = false) => (
    <button key={label} type="button" className={on ? "menu-line on" : "menu-line"} onClick={act}>
      <b>{label}</b>
      <span>{value}</span>
      <i aria-hidden="true">{"\u203a"}</i>
    </button>
  );
  const everyPanel =
    notListed && saved.pair && linkStatus === "off" ? (
      <button type="button" className="ghost wide-key every" onClick={() => void pairNew(false, null)}>
        {panelCode(saved.pair.name)} not in the list? Show every panel
      </button>
    ) : null;
  const timerLine = line("Timer", timerText(saved.timer), () => open("timer"));
  const count = Object.keys(saved.trailers).length;
  const shown: Shown = { imperial: height.imperial, trailer: sent?.trailer ?? "", fromList: sent?.fromList ?? false, heightSet: !!sent };
  const facts = { watch, saved: mapRoutes.length, wx, busy: locBusy, log: shiftLog.log, now: now.getTime() };
  const [turn, setTurn] = useTurns(saved.pic, page === "home" && !anyOpen, facts);
  const turnKey = (kind: typeof turn) => ({ on: turn === kind, onTap: () => setTurn(kind) });
  /** A tap on the big picture opens what belongs to the page it shows. */
  const tapPicture = () => {
    if (turn === "height") return setQuickOpen(true);
    setTurn(turn);
    if (turn !== "weather") return open(turn);
    if (!locBusy) void updateLocation();
  };
  const mismatch =
    sent?.trailer && listed && (listed.feet !== sent.feet || listed.inches !== sent.inches) ? (
      <p className="link-msg warn" role="alert">
        {noPanel ? "Shown" : "Panel"}: {heightText(sent)}. List: {sent.trailer} is {heightText(listed)}. Check it, then {noPanel ? "enter it" : "send"} again.
      </p>
    ) : sent && !sent.trailer && truck && !truck.h && looking !== truck.reg ? (
      <p className="link-msg warn" role="alert">
        {noPanel ? "Shown" : "Panel"}: {heightText(sent)}. The height of this truck is not set yet. Check it and {noPanel ? "enter it" : "send"} again.
      </p>
    ) : sent && !sent.trailer && truck?.h && (truck.h.feet !== sent.feet || truck.h.inches !== sent.inches) ? (
      <p className="link-msg warn" role="alert">
        {noPanel ? "Shown" : "Panel"}: {heightText(sent)}. This truck is {heightText(truck.h)}. Check it, then {noPanel ? "enter it" : "send"} again.
      </p>
    ) : null;

  return (
    <main
      className="cab"
      onClick={(ev) => {
        const el = ev.target as HTMLElement;
        if (el.closest("button, a, input, textarea, select, summary")) return;
        if (deviceRef.current?.gatt?.connected && rxRef.current) return;
        // Quietly, never the Bluetooth list: only the link icon (and Settings) may open that.
        void reconnectFromTap(false);
      }}
    >
      {page === "home" ? (
        <div className="home">
          <div className="home-top">
            <h1 translate="no">
              Cab <span translate="no">Card</span>
            </h1>
            <div className="icons">
              {searching ? (
                <button type="button" className="search-toggle" aria-label={paused ? "Search for the panel again" : "Stop searching for the panel"} onClick={() => (paused ? startSearch(false) : stopSearch())}>
                  {/* What a tap does: crossed out = stop searching, blue = search again. */}
                  <svg viewBox="0 0 32 32" aria-hidden="true">
                    {paused ? <circle cx="16" cy="16" r="15" fill="#1f6fe0" /> : null}
                    <path d="M7 7l10 10-5 4V3l5 4L7 17" transform={paused ? "translate(5.2 5.2) scale(.9)" : "translate(6.4 6.4) scale(.8)"} fill="none" stroke={paused ? "#fff" : "#f3efe4"} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                    {paused ? null : <path d="M6.5 6.5l19 19M29.5 16a13.5 13.5 0 1 1-27 0a13.5 13.5 0 1 1 27 0" fill="none" stroke="#e0463a" strokeWidth="3" />}
                  </svg>
                </button>
              ) : null}
              {noPanel ? null : (
                <button
                  type="button"
                  className={`icon link ${badge}`}
                  aria-label={linkStatus === "on" ? "Panel connected" : linkStatus === "connecting" ? "Connecting to the panel" : paused ? "Search stopped, tap to search again" : "Panel not connected, tap to connect"}
                  title={linkMsg || undefined}
                  onClick={tapLink}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M7 7l10 10-5 4V3l5 4L7 17" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  {badge === "off" ? <span>!</span> : null}
                </button>
              )}
              {noPanel ? null : (
                <button type="button" className={lamp?.on ? "icon lamp on" : lamp ? "icon lamp" : "icon lamp none"} aria-label={lamp ? "Panel light" : "Panel light, not available"} aria-pressed={lamp?.on ?? false} onClick={() => (lamp ? changeLight({ on: !lamp.on }) : open("light"))}>
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M9 17.5h6M10 21h4M9 17.5c0-2.5-3-4-3-8a6 6 0 0 1 12 0c0 4-3 5.5-3 8" />
                  </svg>
                </button>
              )}
              <button type="button" className="icon" aria-label="Settings" onClick={() => open("settings")}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <circle cx="12" cy="12" r="3.1" />
                  <path d="M10 2.5h4l.6 2.9 2 1.2 2.8-1 2 3.5-2.2 1.9v2l2.2 1.9-2 3.5-2.8-1-2 1.2-.6 2.9h-4l-.6-2.9-2-1.2-2.8 1-2-3.5 2.2-1.9v-2L2.6 9.1l2-3.5 2.8 1 2-1.2z" strokeLinejoin="round" />
                </svg>
              </button>
            </div>
          </div>
          <Picture p={shown} kind={turn} facts={facts} onTap={tapPicture} />
          {mismatch}
          {turn === "weather" && locMsg ? <p className="link-msg warn">{locMsg}</p> : null}
          {saved.pair && needsTap && linkStatus !== "on" ? (
            <button type="button" className="ghost wide-key" onClick={tapLink}>
              Connect to the panel
            </button>
          ) : null}
          {everyPanel}
          <div className={noPanel ? "now-cards" : "now-cards lit"}>
            <HeightCard p={shown} {...turnKey("height")} />
            <RoadsCard watch={watch} saved={mapRoutes.length} {...turnKey("roads")} />
            <WeatherCard wx={wx} place={wx?.place ?? saved.loc?.name ?? ""} busy={locBusy} trouble={locMsg} now={now.getTime()} {...turnKey("weather")} />
            <TimeCard log={shiftLog.log} now={now.getTime()} {...turnKey("time")} />
            {noPanel ? null : <LightButton lamp={lamp} onOpen={() => open("light")} />}
          </div>
          <p className="fine tap-hint">Tap the picture to {turn === "height" ? (sent ? "change the trailer" : "enter a trailer") : turn === "roads" ? "set the route" : turn === "weather" ? "refresh the weather" : "open the working time"}.</p>
        </div>
      ) : (
        <div className="sub">
          <div className="side">
            <Picture p={shown} kind="height" facts={facts} onTap={() => setQuickOpen(true)} />
            <button type="button" className="mini" aria-label={`${sent ? heightText(sent) : "No height"}, change trailer`} onClick={() => setQuickOpen(true)}>
              <b>{sent ? heightText(sent) : "--"}</b>
              <span>{sent ? sent.trailer || "SOLO" : ""}</span>
            </button>
            <div className="back">
              <button type="button" className="ghost" onClick={back}>
                {"\u2039"} Back
              </button>
              <h2>{page === "chapter" ? CHAPTERS[chapter].title : TITLES[page]}</h2>
            </div>
          </div>
          <div className={`body ${page}`} key={page === "chapter" ? `chapter${chapter}` : page}>
            {mismatch}
            {page === "time" ? <TimeSheet data={shiftLog} shared={sharedCard} onSharedDone={() => setSharedCard(null)} /> : null}

            {page === "roads" ? (
              <>
                {watch ? (
                  <>
                    <div className="menu-line on">
                      <b translate="no">{watch.route.name}</b>
                      <span>watching</span>
                    </div>
                    <MapWatchSheet watch={watch} now={sent} onPick={pickWay} onMap={() => openMap(watching)} onAlt={() => openMap(watching, true)} onDelete={() => removeMapRoute(watching)}>
                      <LeaveAt leaveMs={saved.leaveMs} planned={watch.when.planned} endMs={watch.when.endMs} onChange={(leaveMs) => setSaved((s) => ({ ...s, leaveMs }))} />
                      {!watch.state.checking && Object.values(watch.state.missing).some(Boolean) ? (
                        <button type="button" className="solid" onClick={watch.closures.again}>
                          Try again
                        </button>
                      ) : null}
                    </MapWatchSheet>
                  </>
                ) : (
                  <p className="fine lead">{mapRoutes.length ? "Tap the route you drive. Its closures are watched from then on." : "Draw your route on the map once and save it. Its closures are watched from then on."}</p>
                )}
                {mapRoutes.filter((r) => r.id !== watching).map((r) => line(r.name, "", () => pickJourney(MAP_ID + r.id)))}
                <button type="button" className={watch ? "ghost wide-key" : "solid wide-key"} onClick={() => openMap()}>
                  + New route
                </button>
              </>
            ) : null}

            {page === "settings" ? (
              <>
                {line("Language", LANGS.find((l) => l.code === lang())!.name, () => open("language"))}
                {line("User guide", "", () => open("manual"))}
                {line("Trailer list", `${count} trailer${count === 1 ? "" : "s"}`, () => open("trailers"))}
                {line("Truck height", truck ? `${showReg(truck.reg)} ${truckText(truck.h)}` : "not set", () => open("truck"))}
                {line("Panel", noPanel ? "none" : linkStatus === "on" ? "connected" : "not connected", () => open("panel"))}
                {line("Invite a driver", "QR code", () => setQrOpen(true))}
                {line("Team and name", !shared.view.code ? "not shared" : shared.state === "bad-code" ? "wrong code" : "shared", () => open("team"))}
                {noPanel ? null : line("Panel light", lamp ? (lamp.on ? "on" : "off") : "not available", () => open("light"))}
                {line("Picture", saved.pic.every ? `changes every ${picTime(saved.pic.every)}` : "height only", () => open("picture"))}
                {line("Road warnings", saved.onlySerious ? "closures only" : "all", () => open("warnings"))}
                {line("Screen", saved.awake ? "stays on" : "may sleep", () => open("screen"))}
              </>
            ) : null}

            {page === "trailers" ? (
              <>

              <div className="field">
                <label htmlFor="new-trailer">Add a trailer</label>
                <input
                  {...pad("num")}
                  id="new-trailer"
                  value={newId}
                  maxLength={10}
                  autoCapitalize="characters"
                  autoComplete="off"
                  placeholder="C12345"
                  onChange={(e) => setNewId(trailerId(e.target.value))}
                />
              </div>
              <HeightChips
                feet={newSpec.feet}
                inches={newSpec.inches}
                locked={false}
                onFeet={(feet) => setNewSpec((s) => ({ ...s, feet }))}
                onInches={(inches) => setNewSpec((s) => ({ ...s, inches }))}
              />
              <div className="status-line">
                <button type="button" className="solid" onClick={addTrailer}>
                  Add {trailerId(newId) || "trailer"} {picked2(newSpec) ? `\u2192 ${heightText(picked2(newSpec)!)}` : ""}
                </button>
              </div>
              {Object.keys(saved.trailers).length === 0 ? <p className="fine">No trailers yet.</p> : null}
              {Object.entries(saved.trailers)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([id, spec]) => (
                  <div key={id}>
                    <div className="trailer-row">
                      <b>
                        {id} {"\u2192"} {heightText(spec)}
                      </b>
                      <div className="status-line">
                        <button type="button" className="ghost" onClick={() => setEditId(editId === id ? null : id)}>
                          {editId === id ? "Done" : "Change"}
                        </button>
                        <button type="button" className="ghost" onClick={() => dropTrailer(id)}>
                          {confirmDrop === id ? "Tap again to delete" : "Delete"}
                        </button>
                      </div>
                    </div>
                    <SharedMeta sync={shared} id={id} />
                    {editId === id ? (
                      <HeightChips
                        feet={spec.feet}
                        inches={spec.inches}
                        locked={false}
                        onFeet={(feet) => changeTrailer(id, { feet, inches: spec.inches })}
                        onInches={(inches) => changeTrailer(id, { feet: spec.feet, inches })}
                      />
                    ) : null}
                  </div>
                ))}
              <div className="status-line">
                <button type="button" className="ghost" disabled={Object.keys(saved.trailers).length === 0} onClick={exportTrailers}>
                  Export list
                </button>
                <label className="ghost">
                  Import list
                  <input
                    type="file"
                    accept="application/json,.json"
                    hidden
                    onChange={(e) => {
                      void importTrailers(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </label>
              </div>
              {listMsg ? <p className="link-msg">{listMsg}</p> : null}
              </>
            ) : null}

            {page === "truck" ? <TruckPage log={shiftLog.log} change={shiftLog.change} shared={!!shared.view.code && shared.state !== "bad-code"} looking={looking} /> : null}

            {page === "panel" ? (
              <>

              <p className="fine">
                {noPanel ? "Used without a panel." : saved.pair ? `Saved panel: ${saved.pair.name}.` : "No panel saved yet."}{" "}
                {noPanel ? "" : linkStatus === "on" ? "Connected." : linkStatus === "connecting" ? "Connecting…" : "Not connected."}
              </p>
              <div className="status-line">
                {noPanel ? (
                  <button
                    type="button"
                    className="solid"
                    onClick={() => {
                      setHasPanel(true);
                      goGuide(hasBluetooth() ? "connect" : "browser");
                    }}
                  >
                    I have a panel now
                  </button>
                ) : saved.pair ? (
                  <>
                    {linkStatus !== "on" ? (
                      <button type="button" className="solid" onClick={tapLink}>
                        {linkStatus === "connecting" ? "Connecting\u2026" : "Connect saved"}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="ghost"
                      onClick={() => {
                        if (!confirmChange) {
                          setConfirmChange(true);
                          window.setTimeout(() => setConfirmChange(false), 4000);
                          return;
                        }
                        setConfirmChange(false);
                        changePanel();
                      }}
                    >
                      {confirmChange ? "Tap again to forget this panel" : "Change panel"}
                    </button>
                  </>
                ) : (
                  <button type="button" className="solid" onClick={() => void pairNew()}>
                    {linkStatus === "connecting" ? "Connecting\u2026" : "Connect a panel"}
                  </button>
                )}
                {!noPanel && linkStatus !== "on" && hasBluetooth() ? (
                  <button type="button" className="ghost" onClick={() => void pairNew(true)}>
                    Show all Bluetooth devices
                  </button>
                ) : null}
                {!noPanel && !saved.pair ? (
                  <button type="button" className="ghost" onClick={() => setHasPanel(false)}>
                    Use without a panel
                  </button>
                ) : null}
                <button
                  type="button"
                  className="ghost"
                  onClick={openSetup}
                >
                  Setup guide
                </button>
              </div>
              {linkMsg ? <p className="link-msg">{linkMsg}</p> : null}
              {everyPanel}
              {fw ? <p className="fine">Panel software {fw}.</p> : null}
              {bleDiag.length ? (
                <p className="fine ble-diag">
                  {typeof window !== "undefined" && window.matchMedia?.("(display-mode: standalone)").matches ? "App icon. " : "Browser tab. "}
                  {bleDiag.map((line, i) => (
                    <span key={i} style={{ display: "block" }}>
                      {line}
                    </span>
                  ))}
                </p>
              ) : null}
              </>
            ) : null}

            {page === "light" ? (
              lamp ? (
                <>
                  <div className="toggle">
                    <strong>Light</strong>
                    <LightSwitch lamp={lamp} change={changeLight} />
                  </div>
                  <LightKeys lamp={lamp} change={changeLight} />
                  {timerLine}
                </>
              ) : (
                <>
                  <p className="fine">{noLamp}</p>
                  {linkStatus === "off" ? (
                    <button type="button" className="ghost wide-key" onClick={tapLink}>
                      Connect to the panel
                    </button>
                  ) : null}
                  {everyPanel}
                  {timerLine}
                </>
              )
            ) : null}

            {page === "timer" ? (
              <TimerPage
                timer={saved.timer}
                place={place}
                now={now.getTime()}
                status={canTime ? (planLeft ? "The panel has the timer." : "") : linkStatus === "on" && fw ? `The software on this panel (${fw}) cannot keep a timer yet.` : "The panel gets it at the next connection."}
                change={changeTimer}
                onPlace={() => void updateLocation()}
              />
            ) : null}

            {page === "team" ? <SharedPanel sync={shared} /> : null}

            {page === "picture" ? (
              <>
                <p className="step">Changes every</p>
                <div className="chips">
                  {PIC_TIMES.map((t) => (
                    <button key={t} type="button" className={saved.pic.every === t ? "chip on" : "chip"} onClick={() => setSaved((s) => ({ ...s, pic: { ...s.pic, every: t } }))}>
                      {picTime(t)}
                    </button>
                  ))}
                </div>
                <p className="step">Shows, besides the height</p>
                {toggle("Roads", saved.pic.roads, (s) => ({ pic: { ...s.pic, roads: !s.pic.roads } }))}
                {toggle("Weather", saved.pic.weather, (s) => ({ pic: { ...s.pic, weather: !s.pic.weather } }))}
                {toggle("Working time", saved.pic.time, (s) => ({ pic: { ...s.pic, time: !s.pic.time } }))}
                <p className="fine">Only on this phone. {noPanel ? "" : "The panel always shows the height and the trailer."}</p>
              </>
            ) : null}

            {page === "warnings" ? (
              <>
                {toggle("Show roadworks and lane closures", !saved.onlySerious, (s) => ({ onlySerious: !s.onlySerious }))}
                <p className="fine">Closures and accidents are always shown. Checked again every few minutes while the app is open.</p>
              </>
            ) : null}

            {page === "language" ? (
              <>
                {LANGS.map((l) => (
                  <button key={l.code} type="button" lang={l.code} className={l.code === lang() ? "menu-line on" : "menu-line"} aria-pressed={l.code === lang()} onClick={() => void pickLang(l.code)}>
                    <b translate="no">{l.name}</b>
                    <i aria-hidden="true">{l.code === lang() ? "\u2713" : ""}</i>
                  </button>
                ))}
                {langMsg ? <p className="link-msg warn">{langMsg}</p> : null}
              </>
            ) : null}

            {page === "manual" ? (
              <>
                <Important />
                {CHAPTERS.map((c, i) =>
                  line(c.title, "", () => {
                    setChapter(i);
                    open("chapter");
                  }),
                )}
              </>
            ) : null}
            {page === "chapter" ? <Chapter key={chapter} n={chapter} onSetup={openSetup} onNext={() => (setChapter(chapter + 1), window.scrollTo(0, 0))} /> : null}

            {page === "screen" ? toggle("Keep the screen on", saved.awake, (s) => ({ awake: !s.awake })) : null}

            {page === "guide" && guide ? (
                <SetupGuide
                  step={guide}
                  phone={saved.phone ?? thisPhone()}
                  hasPanel={saved.hasPanel}
                  code={panelCode(saved.pair?.name)}
                  connecting={linkStatus === "connecting"}
                  message={linkStatus === "off" ? linkMsg : ""}
                  teamCode={shared.view.code}
                  named={!!shared.view.name}
                  onPhone={(phone) => setSaved((s) => ({ ...s, phone }))}
                  onHasPanel={(yes) => {
                    setHasPanel(yes);
                    const iphone = (saved.phone ?? thisPhone()) === "iphone";
                    goGuide(yes ? (linkStatus === "on" ? "mine" : hasBluetooth() ? "connect" : "browser") : iphone && !fromIcon() ? "icon" : shared.view.code && shared.view.name ? "ready" : "team");
                  }}
                  onStep={goGuide}
                  onConnect={(all) => void pairNew(all)}
                  onChange={() => {
                    goGuide("connect");
                    changePanel();
                  }}
                  onJoin={shared.join}
                  onTrailer={() => setQuickOpen(true)}
                />
            ) : null}
          </div>
        </div>
      )}

      {unread ? <FirstNotice onLang={(l) => void pickLang(l)} onDone={() => setUnread(false)} /> : null}
      {qrOpen ? <InviteQr team={shared.state === "bad-code" ? "" : shared.view.code} onClose={() => setQrOpen(false)} /> : null}
      {mapOpen ? (
        <RouteMap
          now={sent}
          team={shared.state === "bad-code" ? "" : shared.view.code}
          start={mapStart}
          alt={mapAlt}
          leaveMs={saved.leaveMs}
          onClose={(route) => {
            const routes = loadRoutes();
            setMapRoutes(routes);
            setMapOpen(false);
            if (route && routes.some((r) => r.id === route)) pickJourney(MAP_ID + route);
          }}
        />
      ) : null}
      {quickOpen ? (
        <QuickEntry
          face={<Face38 p={shown} turn={{ kind: "height" }} onTap={() => {}} />}
          start={sent?.trailer ?? ""}
          sending={!noPanel}
          trailers={saved.trailers}
          truck={truck ? { reg: truck.reg, spec: truck.h ?? null, looking: looking === truck.reg } : null}
          onTruck={() => {
            setQuickOpen(false);
            setQuickId("");
            open("truck");
          }}
          onId={setQuickId}
          onOk={sendNow}
          onClose={() => {
            setQuickOpen(false);
            setQuickId("");
          }}
        />
      ) : null}
      <Keypad />
    </main>
  );
}

function QuickEntry({
  face,
  start,
  sending,
  trailers,
  truck,
  onTruck,
  onId,
  onOk,
  onClose,
}: {
  /** The height and trailer as they are now. */
  face: ReactNode;
  start: string;
  /** false without a panel: the height only shows on the phone. */
  sending: boolean;
  trailers: Record<string, Spec>;
  /** The truck in use, for no trailer. Null: no registration typed yet. */
  truck: { reg: string; spec: Spec | null; looking: boolean } | null;
  /** Opens the truck page in Settings. */
  onTruck: () => void;
  /** The number being typed, so an unknown one is looked up on the shared list. */
  onId: (id: string) => void;
  /** Resolves to "" when it was sent, else to what is wrong. */
  onOk: (over: { id: string; spec: Spec; fromList: boolean }) => Promise<string>;
  onClose: () => void;
}) {
  const [id, setId] = useState(start);
  const [pick, setPick] = useState<Pick>(NO_PICK);
  /** "No trailer" was tapped. An empty field alone never sends the truck height. */
  const [bare, setBare] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  const known = id ? trailers[id] : undefined;
  const shown: Spec | null = !id ? (bare ? (truck?.spec ?? picked2(pick)) : null) : (known ?? picked2(pick));
  async function ok() {
    if (busy) return;
    if (!shown) {
      setMsg(id || bare ? "Choose the feet and the inches first." : "Type the trailer number, or tap No trailer.");
      return;
    }
    setBusy(true);
    setMsg(sending ? "Sending\u2026" : "One moment\u2026");
    const wrong = await onOk({ id, spec: shown, fromList: id ? !!known : !!truck?.spec });
    setBusy(false);
    if (wrong) setMsg(wrong);
    else onClose();
  }
  return (
    <div className="quick" role="dialog" aria-label="Trailer and height" onClick={busy ? undefined : onClose}>
      {/* In landscape the keyboard stands under it, and the picture of the page is behind. */}
      <div className="quick-face" aria-hidden="true">
        {face}
      </div>
      <div className="quick-box" onClick={(e) => e.stopPropagation()}>
        <div className="quick-row">
          <input
            ref={inputRef}
            className="quick-id"
            value={id}
            disabled={busy}
            maxLength={10}
            {...pad("num")}
            autoCapitalize="characters"
            autoComplete="off"
            placeholder="Trailer number"
            enterKeyHint="send"
            aria-label="Trailer number"
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void ok();
              }
            }}
            onChange={(e) => {
              const next = trailerId(e.target.value);
              setMsg("");
              setPick(NO_PICK);
              setBare(false);
              setId(next);
              onId(next);
            }}
          />
          <button type="button" className={bare && !id ? "ghost small on" : "ghost small"} disabled={busy} onClick={() => {
            setMsg("");
            setId("");
            onId("");
            setPick(NO_PICK);
            setBare(true);
            // Nothing is typed now: the keys would only cover the heights.
            closePad();
          }}>
            No trailer
          </button>
        </div>
        {!id ? (
          <p className="quick-info">
            {bare ? (
              truck?.spec ? (
                <>
                  No trailer, truck <span translate="no">{showReg(truck.reg)}</span>: <b>{heightText(truck.spec)}</b>
                </>
              ) : truck?.looking ? (
                "Looking for the height of this truck\u2026"
              ) : truck ? (
                <>
                  New truck <span translate="no">{showReg(truck.reg)}</span>: set the height without a trailer. OK keeps it for this registration.
                </>
              ) : (
                "Set the height of the truck. With its registration the app remembers it."
              )
            ) : (
              "Type the trailer number, or tap No trailer."
            )}
          </p>
        ) : known ? (
          <p className="quick-info">
            <b>{heightText(known)}</b> from the list
          </p>
        ) : (
          <p className="quick-info">New trailer: set the height. OK saves it to the list.</p>
        )}
        {(id ? !known : bare && !truck?.spec && !truck?.looking) ? (
          <HeightChips
            feet={pick.feet}
            inches={pick.inches}
            locked={busy}
              truck={!id}
            onFeet={(feet) => {
              setMsg("");
              setPick((p) => ({ ...p, feet }));
            }}
            onInches={(inches) => {
              setMsg("");
              setPick((p) => ({ ...p, inches }));
            }}
          />
        ) : null}
        {msg ? <p className="fine">{msg}</p> : null}
        <div className="shift-row">
          <button type="button" className="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          {!id && bare && !truck ? (
            <button type="button" className="ghost" disabled={busy} onClick={onTruck}>
              Add the registration
            </button>
          ) : null}
          <button type="button" className="solid" disabled={busy || !shown} onClick={() => void ok()}>
            OK {id} {shown ? `\u2192 ${heightText(shown)}` : ""}
          </button>
        </div>
      </div>
    </div>
  );
}
