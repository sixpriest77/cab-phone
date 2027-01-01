import { useEffect, useMemo, useRef, useState } from "react";
import { HeightChips, PanelDeck, clampHeight } from "@/components/cab/sign";
import { fetchNationalRoads } from "@/lib/cab/national";
import { type Wx, fetchWx, wxWindows } from "@/lib/cab/weather";
import { type Loc, cleanLoc, currentPosition, locMessage, metresBetween, placeName, SAME_PLACE_M } from "@/lib/cab/location";
import { type Feed, kindLabel, linesFor } from "@/lib/cab/panel-feed";
import { type Echo, PAGE_KIND, PING, PanelLink } from "@/lib/cab/panel-link";
import { MAX_SHARED, validHeight } from "@/lib/cab/shared";
import { TimeSheet, useShiftLog } from "@/components/cab/time-sheet";
import { takeShared } from "@/lib/cab/card-file";
import { serviceSign } from "@/lib/cab/shift-log";
import { GUIDE_STEPS, type GuideStep, type Phone, SetupGuide, fromIcon, hasBluetooth, panelCode, thisPhone } from "@/components/cab/setup-guide";
import { DeleteButton, Notice } from "@/components/cab/notice";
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
  matchRoads,
  mergeRoadEvents,
  heightBody,
  pageBody,
  settingsBody,
  fwAtLeast,
  FW_APP_FEED,
  FW_QUEUES,
  type PanelPayload,
  type RoadEvent,
} from "@/lib/cab/model";
import {
  MUTE_MS,
  QUICK_ID,
  evaluate,
  exampleJourney,
  journeyRoads,
  liveMutes,
  parseLegs,
  placeOf,
  quickJourney,
  type Journey,
  type Variant,
  hitPlace,
  tripWindow,
  wayBack,
  type TripTime,
} from "@/lib/cab/route";
import { RouteEditor, TripHours } from "./route-editor";

const STORAGE = "cab-card-v1";
const MAX_JOURNEYS = 6;
const MAX_VARIANTS = 4;
const CHECK_EVERY_MS = 5 * 60_000;

const MAX_TRAILERS = MAX_SHARED;
const ROT_MAIN = [5, 10, 15, 20, 30];
const ROT_ROAD = [1, 2, 3, 4, 5];
const ROT_WEATHER = [1, 2, 3, 4, 5];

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
/** Two quick taps on the page keys become one message. */
const PAGE_TAP_MS = 150;
/** After a tap was sent the panel may still report the page before it for this long: it draws first. */
const PAGE_SETTLE_MS = 6000;
/** A tap made without a link still goes out if the panel is back within this time. */
const PAGE_TAP_KEEP_MS = 60_000;
/** Longest wait for the panel's answers to be switched on before the first question goes out. */
const ANSWERS_MS = 1000;
/** An unchanged forecast goes out again after this, so the panel does not call it STALE (20 minutes there). */
const WX_RESEND_MS = 9 * 60_000;
function matches(e: Echo, s: Sent) {
  return e.feet === s.feet && e.inches === s.inches && e.trailer === s.trailer;
}

/** What the panel last confirmed (or reported by itself). */
type Sent = { feet: number; inches: number; trailer: string; fromList: boolean };

type Saved = {
  /** Not used any more; kept so an older version of the app still reads this phone's settings. */
  feet: number;
  inches: number;
  /** The trailer ID being typed. Not on the panel until Send. */
  trailer: string;
  /** Known trailers by ID, upper case. Edited only in Settings. */
  trailers: Record<string, Spec>;
  sent: Sent | null;
  /** Height of the truck with no trailer (tractor only). Used when no trailer ID is typed. */
  tractor: Spec;
  /** Page rotation, stored here and on the panel. */
  rotOn: boolean;
  rotMain: number;
  rotRoad: number;
  /** Weather page time in the rotation (panel 3.5+). */
  rotWeather: number;
  /** Where the panel shows the weather for. Set with "Update location". */
  loc: Loc | null;
  /** Keep the phone screen on while the app is open. */
  awake: boolean;
  /** 0 height, 1 road issues, 2 weather (panel 3.5+). */
  page: 0 | 1 | 2;
  pair: Pair | null;
  journeys: Journey[];
  journeyId: string;
  /** Plain delays count as a reason to change route. Closures and accidents always do. */
  delaysSerious: boolean;
  /** Show events whose place on the road cannot be read, marked with a ?. */
  showUnplaced: boolean;
  /** When the driver leaves on a route from the map. Null: now. */
  leaveMs?: number | null;
  /** Check the roads again every five minutes while the app is open. */
  auto: boolean;
  /** When the trip is driven. Only closures in these hours count. */
  trip: TripTime;
  /** The quick trip, one road per line. Not saved as a journey until you say so. */
  quick: string;
  /** List only events that are a reason to change route. */
  onlySerious: boolean;
  /** Events the driver said are not theirs, with the time they come back. */
  muted: Record<string, number>;
  /** false: this driver has no panel, the height shows on the phone only. null: not asked yet. */
  hasPanel: boolean | null;
  phone: Phone | null;
  /** Where the setup guide stands. null: not decided yet, see firstGuide. */
  guide: GuideStep | null;
};

const EXAMPLE = exampleJourney();

const DEFAULTS: Saved = {
  feet: 13,
  inches: 6,
  trailer: "",
  trailers: {},
  sent: null,
  tractor: { feet: 13, inches: 1 },
  rotOn: false,
  rotMain: 10,
  rotRoad: 3,
  rotWeather: 3,
  loc: null,
  awake: true,
  page: 0,
  pair: null,
  journeys: [EXAMPLE],
  journeyId: EXAMPLE.id,
  delaysSerious: false,
  showUnplaced: true,
  auto: true,
  trip: { on: false, from: "22:00", to: "03:00" },
  quick: "",
  onlySerious: false,
  muted: {},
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

type PageTap = { page: 0 | 1 | 2; at: number; sent: boolean };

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

function clockNow() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function uid() {
  return Math.random().toString(36).slice(2, 8);
}

function text(value: unknown, max: number, fallback: string) {
  return typeof value === "string" && value.trim() ? value.slice(0, max) : fallback;
}

function cleanTrip(value: unknown): TripTime {
  const t = (value ?? {}) as Partial<TripTime>;
  const clock = (v: unknown, fallback: string) => (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : fallback);
  return { on: t.on === true, from: clock(t.from, DEFAULTS.trip.from), to: clock(t.to, DEFAULTS.trip.to) };
}

function cleanJourneys(value: unknown): Journey[] {
  const out: Journey[] = [];
  if (Array.isArray(value)) {
    for (const item of value.slice(0, MAX_JOURNEYS)) {
      const j = item as (Partial<Journey> & { reverse?: boolean }) | null;
      if (!j || !Array.isArray(j.variants)) continue;
      const variants: Variant[] = [];
      for (const v of j.variants.slice(0, MAX_VARIANTS)) {
        const variant = v as Partial<Variant> | null;
        if (!variant) continue;
        variants.push({
          id: text(variant.id, 24, uid()),
          name: text(variant.name, 11, variants.length ? "ALT" : "MAIN"),
          // "Other way round" used to be a switch on the journey. Now the list itself is turned round.
          text: typeof variant.text === "string" ? (j.reverse === true ? wayBack(variant.text.slice(0, 2000)) : variant.text.slice(0, 2000)) : "",
        });
      }
      if (!variants.length) continue;
      out.push({ id: text(j.id, 24, uid()), name: text(j.name, 40, "Journey"), variants });
    }
  }
  return out.length ? out : [exampleJourney()];
}

function cleanMuted(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (value && typeof value === "object") {
    const now = Date.now();
    for (const [id, until] of Object.entries(value as Record<string, unknown>).slice(0, 200)) {
      if (typeof until === "number" && until > now && until < now + MUTE_MS * 2) out[id.slice(0, 80)] = until;
    }
  }
  return out;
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
  return { ...clampHeight(s.feet, s.inches), trailer: trailerId(String(s.trailer ?? "")), fromList: s.fromList === true };
}

function heightText(spec: Spec) {
  return `${spec.feet}'${spec.inches}"`;
}

function loadSaved(): Saved {
  try {
    const raw = localStorage.getItem(STORAGE);
    if (!raw) return DEFAULTS;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const clamped = clampHeight(Number(parsed.feet), Number(parsed.inches));
    const journeys = cleanJourneys(parsed.journeys);
    const pair = parsed.pair as Partial<Pair> | null | undefined;
    return {
      feet: clamped.feet,
      inches: clamped.inches,
      trailer: typeof parsed.trailer === "string" ? trailerId(parsed.trailer) : "",
      trailers: cleanTrailers(parsed.trailers),
      sent: cleanSent(parsed.sent),
      tractor:
        parsed.tractor && typeof parsed.tractor === "object"
          ? clampHeight(Number((parsed.tractor as Partial<Spec>).feet), Number((parsed.tractor as Partial<Spec>).inches))
          : DEFAULTS.tractor,
      rotOn: parsed.rotOn === true,
      rotMain: ROT_MAIN.includes(Number(parsed.rotMain)) ? Number(parsed.rotMain) : 10,
      rotRoad: ROT_ROAD.includes(Number(parsed.rotRoad)) ? Number(parsed.rotRoad) : 3,
      rotWeather: ROT_WEATHER.includes(Number(parsed.rotWeather)) ? Number(parsed.rotWeather) : 3,
      loc: cleanLoc(parsed.loc),
      awake: parsed.awake !== false,
      page: parsed.page === 1 ? 1 : parsed.page === 2 ? 2 : 0,
      pair: pair && pair.id ? { id: String(pair.id), name: String(pair.name || "Cab panel") } : null,
      journeys,
      journeyId:
        parsed.journeyId === QUICK_ID || String(parsed.journeyId).startsWith(MAP_ID) || journeys.some((j) => j.id === parsed.journeyId) ? String(parsed.journeyId) : journeys[0].id,
      delaysSerious: parsed.delaysSerious === true,
      showUnplaced: parsed.showUnplaced !== false,
      auto: parsed.auto !== false,
      trip: cleanTrip(parsed.trip),
      leaveMs: typeof parsed.leaveMs === "number" ? parsed.leaveMs : null,
      quick: typeof parsed.quick === "string" ? parsed.quick.slice(0, 600) : "",
      onlySerious: parsed.onlySerious === true,
      muted: cleanMuted(parsed.muted),
      hasPanel: typeof parsed.hasPanel === "boolean" ? parsed.hasPanel : null,
      phone: parsed.phone === "iphone" || parsed.phone === "android" ? parsed.phone : null,
      guide: GUIDE_STEPS.find((g) => g === parsed.guide) ?? null,
    };
  } catch {
    return DEFAULTS;
  }
}


export function CabApp() {
  const [saved, setSaved] = useState<Saved>(DEFAULTS);
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<"height" | "roads" | "weather" | "settings" | "time">("height");
  /** The page's menu is shut by default: only the panel picture and the big page buttons show. */
  const [menuOpen, setMenuOpen] = useState(false);
  /** Working time log. Kept on this phone; nothing of it goes to the panel or the shared list. */
  const shiftLog = useShiftLog();
  const service = serviceSign(shiftLog.log, Date.now());
  /** Card files that came through the phone's Share list. */
  const [sharedCard, setSharedCard] = useState<Blob[] | null>(null);
  useEffect(() => {
    void takeShared().then((files) => {
      if (!files) return;
      setSharedCard(files);
      setTab("time");
      setMenuOpen(true);
    });
    navigator.serviceWorker?.register("/sw.js").catch(() => undefined);
  }, []);
  const [now, setNow] = useState(() => new Date());
  const [events, setEvents] = useState<RoadEvent[]>([]);
  const [feed, setFeed] = useState<Feed | null>(null);
  const [roadNote, setRoadNote] = useState("Not checked yet. An empty list is not an all-clear.");
  const [checkedAt, setCheckedAt] = useState("");
  const [updated, setUpdated] = useState("--");
  const [linkMsg, setLinkMsg] = useState("");
  // Bluetooth diagnostics, shown in Settings > Panel: why the app could not reconnect by itself.
  const [bleDiag, setBleDiag] = useState<string[]>([]);
  const diag = (line: string) => {
    const t = new Date();
    const hhmmss = [t.getHours(), t.getMinutes(), t.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":");
    setBleDiag((d) => [`${hhmmss} ${line}`, ...d].slice(0, 6));
  };
  const [linkStatus, setLinkStatus] = useState<"off" | "connecting" | "on">("off");
  const [sendMsg, setSendMsg] = useState("");
  const [newId, setNewId] = useState("");
  const [newSpec, setNewSpec] = useState<Pick>(NO_PICK);
  /** New trailer on the Height page, and "No trailer" chosen by a tap (an empty field alone means nothing). */
  const [pick, setPick] = useState<Pick>(NO_PICK);
  const [bare, setBare] = useState(false);
  const [quickId, setQuickId] = useState("");
  /** The panel has answered once on this link, so its firmware and height are known. */
  const [panelReady, setPanelReady] = useState(false);
  /** The page on the panel: what it reports, or what was just tapped. null = not known, then no page button is lit. */
  const [panelPage, setPanelPage] = useState<0 | 1 | 2 | null>(null);
  /** The last page tap. A new object for every tap, so the same page can be asked for again. */
  const [pageTap, setPageTap] = useState<PageTap | null>(null);
  const lastTap = useRef<PageTap | null>(null);
  /** Without the panel's answers nothing says the roads arrived, so opening the Roads page sends them again. */
  /** The roads went out on this link. While they still wait, sending them again would only put them last. */
  /** Kept, so the browser does not drop it together with its listener. */
  const txRef = useRef<BleChar | null>(null);
  const answer = useRef("");
  const justSent = useRef<{ next: Sent; until: number } | null>(null);
  const answerLen = useRef(0);
  const [editId, setEditId] = useState<string | null>(null);
  const [confirmDrop, setConfirmDrop] = useState<string | null>(null);
  const [listMsg, setListMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmChange, setConfirmChange] = useState(false);
  const [invitedTeam, setInvitedTeam] = useState("");
  const [qrOpen, setQrOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmHide, setConfirmHide] = useState<string | null>(null);
  const [viewId, setViewId] = useState<string | null>(null);
  const [quickName, setQuickName] = useState("");
  const [editRoute, setEditRoute] = useState(false);
  /** A road is being picked: the rest of the page steps aside. */
  const [picking, setPicking] = useState(false);
  useEffect(() => {
    setViewId(null);
    setEditRoute(false);
    setPicking(false);
  }, [saved.journeyId]);
  useEffect(() => setPicking(false), [tab, viewId]);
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
  /** The weather place name the panel says it has (from its notify), null until it says. */
  const [panelLoc, setPanelLoc] = useState<string | null>(null);
  const [locMsg, setLocMsg] = useState("");
  const [locBusy, setLocBusy] = useState(false);
  const [locFailed, setLocFailed] = useState(false);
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
  const firstLoad = useRef(true);
  const lastSig = useRef("");
  const lastStamp = useRef(0);
  const lastCheck = useRef(0);

  useEffect(() => {
    const invite = readInvite(window.location.hash);
    // Out of the address bar at once, with the team code in it.
    if (invite) window.history.replaceState(null, "", window.location.pathname + window.location.search);
    setInvitedTeam(invite?.team ?? "");
    const first = firstGuide(loadSaved(), invite);
    setSaved(first);
    // Only a new driver is led to the guide; for everyone else it waits in Settings.
    if (first.guide !== "done") {
      setTab("settings");
      setMenuOpen(true);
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
    localStorage.setItem(STORAGE, JSON.stringify(saved));
  }, [saved, ready]);

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 15000);
    return () => window.clearInterval(id);
  }, []);

  // What the panel shows: only what was confirmed with Send.
  const sent = saved.sent;
  const height = useMemo(() => heightFrom(sent?.feet ?? 13, sent?.inches ?? 0), [sent?.feet, sent?.inches]);

  // What is being prepared on the Height page.
  const draftId = trailerId(saved.trailer);
  const known = draftId ? saved.trailers[draftId] : undefined;
  // Shared trailer list on the website: uploads local changes, fills in trailers other drivers saved.
  const listed = sent?.trailer ? saved.trailers[sent.trailer] : undefined;
  const shared = useSharedTrailers({
    ready,
    trailers: saved.trailers,
    draftId: quickId || draftId,
    setTrailers: (next) => setSaved((s) => ({ ...s, trailers: next })),
  });
  // A team code that came with a scanned QR code. A phone that is on a shared list already stays on it.
  const { join } = shared;
  useEffect(() => {
    if (!invitedTeam) return;
    setInvitedTeam("");
    if (!shared.view.code) join(invitedTeam, shared.view.name);
  }, [invitedTeam, shared.view, join]);
  // No trailer typed: the truck alone, with the height set in Settings (13'1" unless changed). Locked.
  const noTrailer = !draftId && bare;
  const draft: Spec | null = noTrailer ? saved.tractor : draftId ? (known ?? picked2(pick)) : null;
  const draftLine = !draft
    ? draftId
      ? `${draftId}: new trailer, choose the height`
      : "Type the trailer number, or tap No trailer"
    : noTrailer
    ? `No trailer \u2192 ${heightText(draft)} (truck only)`
    : `${draftId} \u2192 ${heightText(draft)}${known ? " (from list)" : " (new, saved on Send)"}`;
  const draftSame =
    !!sent && !!draft && sent.feet === draft.feet && sent.inches === draft.inches && sent.trailer === draftId && sent.fromList === !!known;

  const quickOn = saved.journeyId === QUICK_ID;
  const journey = useMemo(
    () => (quickOn ? quickJourney(saved.quick) : (saved.journeys.find((j) => j.id === saved.journeyId) ?? saved.journeys[0])),
    [quickOn, saved.quick, saved.journeys, saved.journeyId],
  );
  const mutedIds = useMemo(() => liveMutes(saved.muted, now.getTime()), [saved.muted, now]);
  const shownEvents = useMemo(() => events.filter((e) => !mutedIds.has(e.id)), [events, mutedIds]);
  const hiddenEvents = useMemo(() => events.filter((e) => mutedIds.has(e.id)), [events, mutedIds]);
  const roads = useMemo(() => journeyRoads(journey), [journey]);
  const roadsKey = roads.join(",");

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

  const typed = useMemo(
    () =>
      evaluate(journey.variants, shownEvents, {
        delaysSerious: saved.delaysSerious,
        showUnplaced: saved.showUnplaced,
        onlySerious: saved.onlySerious,
        nowMs: now.getTime(),
        window: tripWindow(saved.trip, now.getTime()),
      }),
    [journey, shownEvents, saved.delaysSerious, saved.showUnplaced, saved.onlySerious, saved.trip, now],
  );

  const report = watch?.report ?? typed;
  const noRoads = (report.variants[report.pick]?.legs.length ?? 0) === 0;
  const typedLines = useMemo(() => linesFor(typed, feed), [typed, feed]);
  const lines = watch?.lines ?? typedLines;
  const roadsAt = watch?.updated ?? updated;

  const payload: PanelPayload = {
    page: saved.page,
    feet: height.feet,
    inches: height.inches,
    imperial: height.imperial,
    metres: height.metres,
    trailer: sent?.trailer ?? "",
    fromList: sent?.fromList ?? false,
    heightSet: !!sent,
    rotOn: saved.rotOn,
    rotMain: saved.rotMain,
    rotRoad: saved.rotRoad,
    rotWeather: saved.rotWeather,
    lines,
    updated: roadsAt,
  };

  async function loadRoads(auto = false, lock = true) {
    if (watch) return watch.closures.again();
    if (lock) setBusy(true);
    lastCheck.current = Date.now();
    try {
      const [tflResult, nhResult] = await Promise.allSettled([
        fetch("https://api.tfl.gov.uk/Road/all/Disruption").then(async (res) => {
          if (!res.ok) throw new Error("tfl");
          return res.json();
        }),
        fetchNationalRoads({ data: { roads } }),
      ]);
      const tflOk = tflResult.status === "fulfilled";
      const national = nhResult.status === "fulfilled" ? nhResult.value : null;
      const nhOk = !!national?.live;
      const closureOk = !!national?.closures;
      const next: Feed = { live: nhOk, closures: closureOk, tfl: tflOk };
      setFeed(next);
      if (!tflOk && !nhOk && !closureOk) {
        // Keep the last list and its time. The panel gets a "no data" line on top.
        setRoadNote("Road feeds did not answer. The list below is from the last good check. Try again in a minute. An empty list is not an all-clear.");
        return;
      }
      const tflEvents = tflOk ? matchRoads(roads, Array.isArray(tflResult.value) ? tflResult.value : []) : [];
      const nhEvents = national?.ok ? national.events : [];
      const merged = mergeRoadEvents([nhEvents, tflEvents]);
      setEvents(merged);
      setCheckedAt(clockNow());
      // The panel repaints when this changes, so an unchanged automatic check leaves it alone for half an hour.
      const sig = merged
        .map((event) => event.id)
        .sort()
        .join("|");
      const stamp = Date.now();
      if (!auto || sig !== lastSig.current || stamp - lastStamp.current > 30 * 60_000) {
        setUpdated(clockNow());
        lastStamp.current = stamp;
      }
      lastSig.current = sig;
      const sources = [
        nhOk && closureOk ? "National Highways" : null,
        nhOk && !closureOk ? "National Highways live events (planned closures missed)" : null,
        !nhOk && closureOk ? "National Highways planned closures only (live events missed)" : null,
        !nhOk && !closureOk ? "National Highways did not answer" : null,
        tflOk ? "TfL London" : "TfL did not answer",
      ].filter(Boolean);
      setRoadNote(`${sources.join(" · ")}. Only the roads in this journey are checked. An empty list is not an all-clear.`);
    } finally {
      if (lock) setBusy(false);
    }
  }

  const loadRef = useRef(loadRoads);
  loadRef.current = loadRoads;

  // First check when the app opens, and again a moment after the roads of the journey change.
  useEffect(() => {
    if (!ready) return;
    const timer = window.setTimeout(() => void loadRef.current(true, false), firstLoad.current ? 300 : 900);
    firstLoad.current = false;
    return () => window.clearTimeout(timer);
  }, [ready, roadsKey, watching]);

  useEffect(() => {
    if (!ready || !saved.auto) return;
    const id = window.setInterval(() => void loadRef.current(true, false), CHECK_EVERY_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - lastCheck.current > CHECK_EVERY_MS) {
        void loadRef.current(true, false);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [ready, saved.auto]);

  async function refreshScreens() {
    setSendMsg("");
    await loadRoads(false, true);
  }

  /** The only way a height or trailer reaches the panel. A new trailer goes on the list here. */
  const [quickOpen, setQuickOpen] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const [mapStart, setMapStart] = useState<string>();
  const [mapAlt, setMapAlt] = useState(false);
  const openMap = (route?: string, alt = false) => {
    setMapStart(route);
    setMapAlt(alt);
    setMapOpen(true);
  };
  /** Resolves to "" once the height has gone out, else to what is wrong. The picture then shows what was sent,
   *  and goes back to the panel's own height if the panel reports another one. */
  async function sendNow(over?: { id: string; spec: Spec; fromList: boolean }): Promise<string> {
    const id = over ? over.id : draftId;
    const spec = over ? over.spec : draft;
    const isKnown = over ? over.fromList : !!known;
    if (!spec) return draftId ? "Choose the feet and the inches first." : "Type the trailer number, or tap No trailer.";
    // A number this phone does not know may already be on the shared list.
    if (id && !isKnown) {
      const row = await shared.lookup(id);
      if (row) return `${id} is already on the shared list: ${heightText(row)}. Check it, then send again.`;
    }
    const noPanel = saved.hasPanel === false;
    // The quick window never opens the Bluetooth list; the Send button on the Height page still may.
    if (!noPanel && (!deviceRef.current?.gatt?.connected || !rxRef.current)) await reconnectFromTap(!over, true);
    const next: Sent = { feet: spec.feet, inches: spec.inches, trailer: id, fromList: isKnown };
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
      // The quick window also leaves the Height page showing what was sent.
      ...(over ? { trailer: id } : {}),
      trailers: isNew && !s.trailers[id] && Object.keys(s.trailers).length < MAX_TRAILERS ? { ...s.trailers, [id]: { feet: next.feet, inches: next.inches } } : s.trailers,
    }));
    setBare(!id);
    shiftLog.sent({ trailer: id, feet: next.feet, inches: next.inches });
    return "";
  }

  /** Queue a message for the panel (see PanelLink). False when there is no link. */
  const linkRef = useRef<PanelLink | null>(null);
  function writePanel(kind: string, body: string, accept?: (e: Echo) => boolean): Promise<boolean> {
    if (!linkRef.current || !rxRef.current || !deviceRef.current?.gatt?.connected) return Promise.resolve(false);
    return linkRef.current.send(kind, body, accept);
  }
  /** What this connection last got, by kind. A new connection starts empty, so the panel then gets everything once. */
  const delivered = useRef(new Map<string, { sig: string; at: number }>());
  /** Send, unless this connection already got the same content (sig) less than maxAge ago: every message can redraw the panel. */
  async function writeOnce(kind: "loc" | "feed" | "wx" | "settings", body: string, sig = body, maxAge = Infinity): Promise<boolean> {
    const had = delivered.current.get(kind);
    if (had && had.sig === sig && Date.now() - had.at < maxAge) return true;
    const mark = { sig, at: Date.now() };
    delivered.current.set(kind, mark);
    let ok = false;
    try {
      ok = await writePanel(kind, body);
      return ok;
    } finally {
      if (!ok && delivered.current.get(kind) === mark) delivered.current.delete(kind);
    }
  }
  function dropLink() {
    delivered.current.clear();
    linkRef.current?.close();
    linkRef.current = null;
    rxRef.current = null;
    setPanelReady(false);
    if (!lastTap.current || lastTap.current.sent) setPanelPage(null);
  }

  /** The panel said which page it shows; it also changes page by itself and by its own buttons. */
  function followPage(page: number) {
    if (page !== 0 && page !== 1 && page !== 2) return;
    const tap = lastTap.current;
    if (tap && tap.page !== page && (!tap.sent || Date.now() - tap.at < PAGE_SETTLE_MS)) return;
    lastTap.current = null;
    setPanelPage(page);
    setSaved((s) => (s.page === page ? s : { ...s, page }));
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
      const msg = JSON.parse(text) as { feet?: number; inches?: number; page?: number; fw?: string; trailer?: string; fromList?: number; loc?: unknown };
      if (typeof msg.fw === "string") {
        setFw(msg.fw);
        if (linkRef.current) linkRef.current.queues = fwAtLeast(msg.fw, FW_QUEUES);
      }
      if (typeof msg.loc === "string") setPanelLoc(msg.loc);
      else if (msg.loc && typeof msg.loc === "object") setPanelLoc(String((msg.loc as { name?: unknown }).name ?? ""));
      if (typeof msg.page === "number") followPage(msg.page);
      if (typeof msg.feet !== "number" || typeof msg.inches !== "number") return;
      const said: Echo = { feet: msg.feet, inches: msg.inches, trailer: String(msg.trailer ?? "") };
      linkRef.current?.echo(said);
      const js = justSent.current;
      if (js && !matches(said, js.next) && Date.now() < js.until) return;
      justSent.current = null;
      // The panel says what it shows. That is "sent"; the height being edited is left alone.
      const h = clampHeight(msg.feet, msg.inches);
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
      /* a short notify is not a card */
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
    if (own && other && own !== other) throw new Error(`That is panel ${other}, yours is ${own}. To switch, use Change panel in Settings.`);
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
    const pair = { id: device.id, name: device.name || "Cab panel" };
    diag(`Connected to ${pair.name}.`);
    wantLink.current = true;
    deviceRef.current = device;
    setNeedsTap(false);
    setSaved((s) => ({ ...s, pair, hasPanel: true, guide: s.guide === "connect" || s.guide === "help" ? "mine" : s.guide }));
    setLinkStatus("on");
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
      wantLink.current = !!pair;
      forceChooser.current = true;
      setNeedsTap(true);
      setLinkStatus("off");
      const closed = /cancel/i.test(message) || (err instanceof DOMException && err.name === "NotFoundError");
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
    lastTap.current = null;
    const old = [deviceRef.current, attaching.current];
    deviceRef.current = null;
    attaching.current = null;
    dropLink();
    for (const device of old) device?.gatt?.disconnect?.();
    setPanelPage(null);
    setNeedsTap(false);
    setFw("");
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
    setTab("settings");
    setMenuOpen(guide !== "done");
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

  const settings = settingsBody(saved);

  // After each (re)connect: send the weather place once, unless the panel already reports the same name.
  useEffect(() => {
    if (linkStatus !== "on") {
      setPanelLoc(null);
      return;
    }
    const loc = saved.loc;
    if (!loc || !panelReady) return;
    const timer = window.setTimeout(() => {
      if (panelLocRef.current === loc.name) return;
      void writeOnce("loc", locMessage(loc)).catch(() => undefined);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [linkStatus, panelReady, saved.loc]);
  const panelLocRef = useRef<string | null>(null);
  panelLocRef.current = panelLoc;

  // Weather: when the place changes, when the weather page opens (updateLocation), then every 10 minutes.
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
    const id = window.setInterval(() => void wxLoad.current(), 10 * 60_000);
    return () => window.clearInterval(id);
  }, [ready, locKey]);

  // Firmware 3.7+: the panel no longer downloads on Wi-Fi; the app sends what it has.
  // {"feed"} has the same shape as the /api/panel answer, {"wx"} the same as the Open-Meteo answer,
  // so the panel reads them with the parsers it already has. Older panels never get these messages.
  // Some phones never deliver the panel's answer whole, so its version stays unknown: send then too. Only a
  // panel that says it is older goes without.
  const appFeed = linkStatus === "on" && panelReady && (!fw || fwAtLeast(fw, FW_APP_FEED));
  const feedBody = useMemo(() => {
    if (roadsAt === "--") return "";
    const ok = watch ? (watch.feed.closures || watch.feed.live ? 1 : 0) : feed ? (feed.live || feed.closures || feed.tfl ? 1 : 0) : 0;
    const serious = [...new Set(report.variants.flatMap((v) => v.serious.map((h) => h.event.id)))].slice(0, 20);
    return JSON.stringify({ feed: { ok, lines: lines.slice(0, 6), updated: roadsAt, serious } });
  }, [lines, roadsAt, feed, report, watch?.feed.closures, watch?.feed.live]); // eslint-disable-line react-hooks/exhaustive-deps
  const wxBody = wx?.raw ? JSON.stringify({ wx: { ...wx.raw, name: wx.place || "", upd: wx.upd } }) : "";
  // The same forecast fetched again is not news, except when "in 1 hour" moves on to the next full hour.
  const wxSig = wx?.raw ? JSON.stringify([wx.raw, wx.place, wxWindows(wx).next?.time]) : "";
  useEffect(() => {
    if (!appFeed || !feedBody) return;
    const timer = window.setTimeout(() => void writeOnce("feed", feedBody).catch(() => undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [appFeed, feedBody]);
  useEffect(() => {
    if (!appFeed || !wxBody) return;
    const timer = window.setTimeout(() => void writeOnce("wx", wxBody, wxSig, WX_RESEND_MS).catch(() => undefined), 2000);
    return () => window.clearTimeout(timer);
  }, [appFeed, wxBody]);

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

  const weatherBox = (
    <div className="field">
      <label>Weather location</label>
      <p className="fine">
        {saved.loc
          ? `Weather location: ${saved.loc.name || `${saved.loc.lat}, ${saved.loc.lon}`}, set ${new Date(saved.loc.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}.`
          : "No weather location yet."}
      </p>
      <div className="status-line">
        <button type="button" className="solid" disabled={locBusy} onClick={() => void updateLocation()}>
          {locBusy ? "Finding\u2026" : "Update location"}
        </button>
      </div>
      {locMsg ? <p className="link-msg">{locMsg}</p> : null}
    </div>
  );

  function freshWx() {
    if (!wx || Date.now() - wx.at > 60_000) void wxLoad.current();
  }

  async function updateLocation() {
    setLocBusy(true);
    setLocFailed(false);
    setLocMsg("Finding where you are\u2026");
    try {
      const pos = await currentPosition();
      const old = saved.loc;
      if (old?.name && metresBetween(old, pos) < SAME_PLACE_M) {
        setSaved((s) => (s.loc ? { ...s, loc: { ...s.loc, at: Date.now() } } : s));
        setLocMsg(`Still at ${old.name}.`);
        freshWx();
        return;
      }
      const name = await placeName(pos.lat, pos.lon);
      const loc: Loc = { ...pos, name, at: Date.now() };
      // A new position loads its own weather (locKey).
      if (old && old.lat === loc.lat && old.lon === loc.lon) freshWx();
      setSaved((s) => ({ ...s, loc }));
      const sent = await writeOnce("loc", locMessage(loc)).catch(() => false);
      setLocMsg(sent ? name ? `Sent to the panel: ${name}.` : "Position sent to the panel. No place name found nearby." : "Saved. It goes to the panel when it is linked.");
    } catch (err) {
      freshWx();
      setLocFailed(true);
      setLocMsg(err instanceof Error ? err.message : "No location.");
    } finally {
      setLocBusy(false);
    }
  }

  // Only a tap sends a page: opening the app or a new link leaves the panel on the page it shows.
  useEffect(() => {
    if (linkStatus !== "on" || !pageTap || pageTap.sent) return;
    if (Date.now() - pageTap.at > PAGE_TAP_KEEP_MS) {
      if (lastTap.current === pageTap) lastTap.current = null;
      setPanelPage(null);
      return;
    }
    const timer = window.setTimeout(() => {
      writePanel(PAGE_KIND, pageBody(pageTap.page))
        .then((ok) => {
          if (!ok) return;
          pageTap.sent = true;
          pageTap.at = Date.now();
        })
        .catch(() => {
          dropLink();
          setLinkStatus("off");
          setLinkMsg("Link dropped. Tap any button to reconnect.");
        });
    }, PAGE_TAP_MS);
    return () => window.clearTimeout(timer);
  }, [linkStatus, pageTap]);

  useEffect(() => {
    if (linkStatus !== "on" || !panelReady) return;
    void writeOnce("settings", settings).catch(() => undefined);
  }, [linkStatus, panelReady, settings]);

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

  function openTab(next: "height" | "roads" | "weather" | "settings") {
    // Without a known panel a page button is no reason to open the Bluetooth list.
    if (saved.pair) void reconnectFromTap(true);
    setTab(next);
    if (next === "settings") return;
    const page = next === "height" ? 0 : next === "roads" ? 1 : 2;
    const tap: PageTap = { page, at: Date.now(), sent: false };
    lastTap.current = tap;
    setPageTap(tap);
    setPanelPage(page);
    setSaved((s) => ({ ...s, page }));
    if (next === "weather") {
      // Opening the weather page also refreshes where the weather is for.
      if (!locBusy) void updateLocation();
    }
  }

  /* ---------- journeys and routes ---------- */

  function hideEvent(ids: string[], serious: boolean) {
    const id = ids[0];
    if (serious && confirmHide !== id) {
      setConfirmHide(id);
      window.setTimeout(() => setConfirmHide((cur) => (cur === id ? null : cur)), 4000);
      return;
    }
    setConfirmHide(null);
    setSaved((s) => ({ ...s, muted: { ...s.muted, ...Object.fromEntries(ids.map((each) => [each, Date.now() + MUTE_MS])) } }));
  }

  function showEvent(id: string) {
    setSaved((s) => {
      const rest = { ...s.muted };
      delete rest[id];
      return { ...s, muted: rest };
    });
  }

  function saveQuick() {
    const parsed = parseLegs(saved.quick);
    if (!parsed.legs.length || saved.journeys.length >= MAX_JOURNEYS) return;
    const fresh: Journey = {
      id: uid(),
      name: (quickName.trim() || `Trip ${clockNow()}`).slice(0, 40),
      variants: [{ id: uid(), name: "MAIN", text: saved.quick }],
    };
    setQuickName("");
    setSaved((s) => ({ ...s, journeys: [...s.journeys, fresh], journeyId: fresh.id }));
  }

  function editJourney(id: string, change: (j: Journey) => Journey) {
    setSaved((s) => ({ ...s, journeys: s.journeys.map((j) => (j.id === id ? change(j) : j)) }));
  }

  function editVariant(journeyId: string, variantId: string, change: (v: Variant) => Variant) {
    editJourney(journeyId, (j) => ({ ...j, variants: j.variants.map((v) => (v.id === variantId ? change(v) : v)) }));
  }

  function pickJourney(id: string) {
    setConfirmDelete(false);
    setSaved((s) => ({ ...s, journeyId: id }));
  }

  function addJourney() {
    if (saved.journeys.length >= MAX_JOURNEYS) return;
    const fresh: Journey = { id: uid(), name: "New journey", variants: [{ id: uid(), name: "MAIN", text: "" }] };
    setConfirmDelete(false);
    setSaved((s) => ({ ...s, journeys: [...s.journeys, fresh], journeyId: fresh.id }));
  }

  function addExample() {
    if (saved.journeys.length >= MAX_JOURNEYS) return;
    const fresh = exampleJourney();
    fresh.id = uid();
    setConfirmDelete(false);
    setSaved((s) => ({ ...s, journeys: [...s.journeys, fresh], journeyId: fresh.id }));
  }

  function removeJourney() {
    if (saved.journeys.length < 2) return;
    setEvents([]);
    setSaved((s) => {
      const rest = s.journeys.filter((j) => j.id !== journey.id);
      return { ...s, journeys: rest, journeyId: rest[0].id };
    });
  }

  function deleteJourney() {
    if (confirmDelete) removeJourney();
    setConfirmDelete(!confirmDelete);
  }

  function removeMapRoute(id: string) {
    const rest = loadRoutes().filter((r) => r.id !== id);
    if (!storeRoutes(rest)) return;
    setMapRoutes(rest);
    pickJourney(rest[0] ? MAP_ID + rest[0].id : QUICK_ID);
  }

  function addVariant() {
    if (journey.variants.length >= MAX_VARIANTS) return;
    const first = journey.variants[0];
    const fresh: Variant = { id: uid(), name: `ALT ${journey.variants.length}`, text: first ? first.text : "" };
    editJourney(journey.id, (j) => ({ ...j, variants: [...j.variants, fresh] }));
  }

  function removeVariant(variantId: string) {
    editJourney(journey.id, (j) => (j.variants.length < 2 ? j : { ...j, variants: j.variants.filter((v) => v.id !== variantId) }));
  }

  const picked = report.variants[report.pick];
  const main = report.variants[0];
  // The list under the route rows follows the route the driver tapped; by default it is the recommended one.
  const shown = report.variants.find((r) => r.variant.id === viewId) ?? picked;
  const firstWhy = main?.serious[0];
  const verdict: { tone: "idle" | "ok" | "warn" | "hot"; head: string; sub: string } = noRoads
    ? {
        tone: "idle",
        head: "NO ROADS SET",
        sub: quickOn ? "Add the roads of your trip above." : "Add the roads of this route above.",
      }
    : !feed
    ? { tone: "idle", head: "NOT CHECKED YET", sub: "Tap Check roads." }
    : report.allBlocked && report.variants.length === 1
      ? {
          tone: "hot",
          head: "SERIOUS ISSUE ON ROUTE",
          sub: firstWhy
            ? `${firstWhy.event.road} ${hitPlace(firstWhy)} ${kindLabel(firstWhy.event)}${main.serious.length > 1 ? `, and ${main.serious.length - 1} more` : ""}.`
            : "See the list below.",
        }
    : report.allBlocked
      ? {
          tone: "hot",
          head: "ALL ROUTES AFFECTED",
          sub: `Least bad: ${picked.variant.name}.${firstWhy ? ` ${firstWhy.event.road} ${hitPlace(firstWhy)} on ${main.variant.name}.` : ""}`,
        }
      : report.pick > 0
        ? {
            tone: "warn",
            head: `USE ${picked.variant.name}`,
            sub: firstWhy ? `${firstWhy.event.road} ${hitPlace(firstWhy)} ${kindLabel(firstWhy.event)} on ${main.variant.name}.` : `${main.variant.name} is affected.`,
          }
        : {
            tone: "ok",
            head: `${picked.variant.name}: NO SERIOUS ISSUE`,
            sub: `${picked.hits.length} event${picked.hits.length === 1 ? "" : "s"} on this route.${hiddenEvents.length ? ` ${hiddenEvents.length} hidden by you.` : ""} An empty list is not an all-clear.`,
          };

  const noPanel = saved.hasPanel === false;
  const typedNotice = JSON.stringify([saved.journeyId, verdict, report.variants.map((r) => r.serious.map((h) => [h.event.id, h.event.where]))]);
  const lit = noPanel ? saved.page : linkStatus === "on" ? panelPage : null;
  const guide = ready && saved.guide && saved.guide !== "done" ? saved.guide : null;
  // Someone who already uses the app and leaves Settings is done with the guide; the next time Settings is just Settings.
  const guideLeft = !!guide && !(menuOpen && tab === "settings") && (!!saved.pair || !!sent || Object.keys(saved.trailers).length > 0);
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
  /** Shows what a tap does: crossed out = stop searching, blue = search again. Nothing to stop once connected. */
  const searchToggle = (where: "" | " corner") =>
    saved.pair && !needsTap && linkStatus !== "on" ? (
      <button
        type="button"
        className={`search-toggle${where}`}
        aria-label={paused ? "Search for the panel again" : "Stop searching for the panel"}
        onClick={() => (paused ? startSearch(false) : stopSearch())}
      >
        <svg viewBox="0 0 32 32" aria-hidden="true">
          {paused ? <circle cx="16" cy="16" r="15" fill="#1f6fe0" /> : null}
          <path d="M7 7l10 10-5 4V3l5 4L7 17" transform={paused ? "translate(5.2 5.2) scale(.9)" : "translate(6.4 6.4) scale(.8)"} fill="none" stroke={paused ? "#fff" : "#f3efe4"} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          {paused ? null : <path d="M6.5 6.5l19 19M29.5 16a13.5 13.5 0 1 1-27 0a13.5 13.5 0 1 1 27 0" fill="none" stroke="#e0463a" strokeWidth="3" />}
        </svg>
      </button>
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
      <div className={menuOpen ? "cab-wrap open" : "cab-wrap"}>
        <section className="top">
          <div className="wordmark">
            <div>
              <h1>
                Cab <span>Card</span>
              </h1>
            </div>
            <button
              type="button"
              className={`link-badge ${badge}`}
              aria-label={linkStatus === "on" ? "Panel connected" : linkStatus === "connecting" ? "Connecting to the panel" : paused ? "Search stopped, tap to search again" : "Panel not connected, tap to connect"}
              title={linkMsg || undefined}
              hidden={noPanel}
              onClick={tapLink}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 7l10 10-5 4V3l5 4L7 17" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span>{badge === "on" || badge === "paused" ? "" : badge === "connecting" ? "\u2026" : "!"}</span>
            </button>
            {searchToggle("")}
          </div>
          <button
            type="button"
            className={`link-badge corner ${badge}`}
            aria-label={linkStatus === "on" ? "Panel connected" : linkStatus === "connecting" ? "Connecting to the panel" : paused ? "Search stopped, tap to search again" : "Panel not connected, tap to connect"}
            title={linkMsg || undefined}
            hidden={noPanel}
            onClick={tapLink}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M7 7l10 10-5 4V3l5 4L7 17" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>{badge === "on" || badge === "paused" ? "" : badge === "connecting" ? "\u2026" : "!"}</span>
          </button>
          {searchToggle(" corner")}
          <PanelDeck
            payload={payload}
            onPage={(page) => openTab(page === 0 ? "height" : page === 1 ? "roads" : "weather")}
            weather={{ wx, place: wx ? wx.place : (saved.loc?.name ?? ""), hasLoc: !!saved.loc || !!wx }}
            tools={{
              busy,
              settingsOn: tab === "settings" && menuOpen,
              onRefresh: () => void refreshScreens(),
              onQuick: () => setQuickOpen(true),
              onSettings: () => {
                if (tab === "settings" && menuOpen) setMenuOpen(false);
                else {
                  openTab("settings");
                  setMenuOpen(true);
                }
              },
            }}
          />
          {sent?.trailer && listed && (listed.feet !== sent.feet || listed.inches !== sent.inches) ? (
            <p className="link-msg warn" role="alert">
              Panel: {heightText(sent)}. List: {sent.trailer} is {heightText(listed)}. Check it, then send again.
            </p>
          ) : null}
          {lit === 2 && !menuOpen && locFailed ? (
            <p className="link-msg warn" role="alert">
              {locMsg}
            </p>
          ) : null}
          <div className="pages" role="tablist">
            {(
              [
                ["height", "Height", 0],
                ["roads", "Roads", 1],
                ["weather", "Weather", 2],
              ] as const
            ).map(([key, label, page]) => (
              <div key={key} className="page-col">
                <button type="button" role="tab" aria-selected={lit === page} className={lit === page ? `menu-tab ${key} on` : `menu-tab ${key}`} onClick={() => openTab(key)}>
                  {label}
                </button>
                <button
                  type="button"
                  className={tab === key && menuOpen ? "edit-btn on" : "edit-btn"}
                  onClick={() => {
                    if (tab === key && menuOpen) setMenuOpen(false);
                    else {
                      openTab(key);
                      setMenuOpen(true);
                    }
                  }}
                >
                  {tab === key && menuOpen ? "Close" : "Set"}
                </button>
              </div>
            ))}
            <button
              type="button"
              className={tab === "time" && menuOpen ? "menu-tab time on" : "menu-tab time"}
              aria-expanded={tab === "time" && menuOpen}
              onClick={() => {
                // Only in the app: the page on the panel stays as it is.
                setMenuOpen(!(tab === "time" && menuOpen));
                setTab("time");
              }}
            >
              Time
              {service ? (
                <i className={service === "soon" ? "service-sign soon" : "service-sign"} role="img" aria-label="Unit service due">
                  !
                </i>
              ) : null}
            </button>
          </div>
          {saved.pair && needsTap && linkStatus !== "on" && !menuOpen ? (
            <button type="button" className="solid connect-now" onClick={tapLink}>
              Connect to the panel
            </button>
          ) : null}
        </section>

        {qrOpen ? <InviteQr team={shared.state === "bad-code" ? "" : shared.view.code} onClose={() => setQrOpen(false)} /> : null}
        {mapOpen ? <RouteMap now={sent} team={shared.state === "bad-code" ? "" : shared.view.code} start={mapStart} alt={mapAlt} leaveMs={saved.leaveMs ?? null} onClose={(route) => {
          const routes = loadRoutes();
          setMapRoutes(routes);
          setMapOpen(false);
          if (route && routes.some((r) => r.id === route)) pickJourney(MAP_ID + route);
        }} /> : null}
        {quickOpen ? (
          <QuickEntry
            start={sent?.trailer ?? ""}
            sending={!noPanel}
            trailers={saved.trailers}
            tractor={saved.tractor}
            onId={setQuickId}
            onOk={(over) => sendNow(over)}
            onClose={() => {
              setQuickOpen(false);
              setQuickId("");
            }}
          />
        ) : null}
        {menuOpen ? (
        <section className="panel">
          <button type="button" className="menu-close" aria-label="Close menu" onClick={() => setMenuOpen(false)}>
            {"\u2715"}
          </button>

          {tab === "height" && (
            <div className="sheet height">
              <h2>Height page</h2>
              <div className="field">
                <label htmlFor="trailer">Trailer ID</label>
                <input
                  id="trailer"
                  value={saved.trailer}
                  maxLength={10}
                  autoCapitalize="characters"
                  autoComplete="off"
                  placeholder="C12345"
                  enterKeyHint="send"
                  onKeyDown={(e) => {
                    // The keyboard's key sends the height; it never jumps to another field.
                    if (e.key === "Enter") {
                      e.preventDefault();
                      (e.target as HTMLInputElement).blur();
                      void sendNow().then(setSendMsg);
                    }
                  }}
                  onChange={(e) => {
                    setSendMsg("");
                    setPick(NO_PICK);
                    setBare(false);
                    setSaved((s) => ({ ...s, trailer: trailerId(e.target.value) }));
                  }}
                />
                <div className="status-line">
                  <button
                    type="button"
                    className={noTrailer ? "chip on" : "chip"}
                    onClick={() => {
                      setSendMsg("");
                      setBare(true);
                      setSaved((s) => ({ ...s, trailer: "" }));
                    }}
                  >
                    No trailer
                  </button>
                </div>
              </div>
              <HeightChips
                feet={draft ? draft.feet : draftId ? pick.feet : null}
                inches={draft ? draft.inches : draftId ? pick.inches : null}
                locked={!!known || !draftId}
                onFeet={(feet) => setPick((p) => ({ ...p, feet }))}
                onInches={(inches) => setPick((p) => ({ ...p, inches }))}
              />
              {known ? <p className="fine">Locked: from the trailer list.</p> : null}
              {noTrailer ? <p className="fine">Truck only. Change it in Settings.</p> : null}
              <div className="field send-bar">
                <p className="send-preview">{draftLine}</p>
                <p className="fine">
                  {noPanel ? "Showing now" : "On the panel now"}: {sent ? `${sent.trailer || "no trailer"} \u2192 ${heightText(sent)}${sent.fromList ? " (from list)" : ""}` : noPanel ? "nothing yet" : "not sent yet"}.
                  {draftSame ? " Same as above." : ""}
                </p>
                <div className="shift-row">
                  <button type="button" className="solid" disabled={!draft} onClick={() => void sendNow().then(setSendMsg)}>
                    {noPanel ? "Show" : "Send"}
                  </button>
                </div>
                {sendMsg ? <p className="link-msg">{sendMsg}</p> : null}
              </div>
            </div>
          )}

          {tab === "time" && <TimeSheet data={shiftLog} shared={sharedCard} onSharedDone={() => setSharedCard(null)} />}

          {tab === "weather" && (
            <div className="sheet weather">
              <h2>Weather page</h2>
              {weatherBox}
            </div>
          )}

          {tab === "roads" && (
            <div className="sheet roads">
              <h2>Roads page</h2>
              <div className="chips">
                {mapRoutes.map((r) => (
                  <button key={r.id} type="button" className={r.id === watching ? "chip on" : "chip"} onClick={() => pickJourney(MAP_ID + r.id)}>
                    {r.name}
                  </button>
                ))}
                <button type="button" className={mapRoutes.length ? "chip" : "solid"} onClick={() => openMap()}>
                  + New route on map
                </button>
              </div>
              {watch ? (
                <>
                  <LeaveAt leaveMs={saved.leaveMs ?? null} planned={watch.when.planned} endMs={watch.when.endMs} onChange={(leaveMs) => setSaved((s) => ({ ...s, leaveMs }))} />
                  <MapWatchSheet watch={watch} now={sent} onPick={pickWay} onMap={() => openMap(watching)} onAlt={() => openMap(watching, true)} onDelete={() => removeMapRoute(watching)} />
                  {!watch.state.checking && Object.values(watch.state.missing).some(Boolean) ? (
                    <button type="button" className="solid" onClick={watch.closures.again}>
                      Try again
                    </button>
                  ) : null}
                </>
              ) : null}
              {mapRoutes.length ? <p className="step">Typed routes</p> : null}
              <div className="chips">
                <button type="button" className={quickOn ? "chip on" : "chip"} onClick={() => pickJourney(QUICK_ID)}>
                  Quick trip
                </button>
                {saved.journeys.map((j) => (
                  <button key={j.id} type="button" className={!watch && !quickOn && j.id === journey.id ? "chip on" : "chip"} onClick={() => pickJourney(j.id)}>
                    {j.name}
                  </button>
                ))}
              </div>

              {watch ? null : (() => {
                const variant = journey.variants.find((v) => v.id === shown?.variant.id) ?? journey.variants[0];
                const write = (value: string) =>
                  quickOn ? setSaved((s) => ({ ...s, quick: value })) : editVariant(journey.id, variant.id, (v) => ({ ...v, text: value }));
                const editing = editRoute || !variant.text.trim();
                return (
                  <>
                    {editing ? (
                      <>
                        {picking ? null : <p className="step">{journey.variants.length > 1 ? `Roads of ${variant.name}, in order` : "Roads, in order"}</p>}
                        <RouteEditor key={variant.id} text={variant.text} onChange={(value) => { setEditRoute(true); write(value); }} onEditing={setPicking} />
                      </>
                    ) : (
                      <div className="shift-row">
                        <span className="leg-line">{parseLegs(variant.text).legs.map((leg) => leg.road).join(" → ") || "Not readable"}</span>
                        <button type="button" className="ghost" onClick={() => setEditRoute(true)}>
                          Change
                        </button>
                        {!quickOn && saved.journeys.length > 1 ? <DeleteButton key={journey.id} onDelete={removeJourney} /> : null}
                      </div>
                    )}
                    {editing && !picking && variant.text.trim() ? (
                      <>
                        {quickOn ? (
                          <div className="shift-row under">
                            <input aria-label="Name to save this trip under" value={quickName} maxLength={40} placeholder="Name, to keep it" onChange={(e) => setQuickName(e.target.value)} />
                            <button type="button" className="ghost" disabled={!parseLegs(saved.quick).legs.length || saved.journeys.length >= MAX_JOURNEYS} onClick={saveQuick}>
                              Keep
                            </button>
                          </div>
                        ) : null}
                        <div className="status-line">
                          {quickOn ? (
                            <button type="button" className="ghost" onClick={() => setSaved((s) => ({ ...s, quick: "" }))}>
                              Clear
                            </button>
                          ) : null}
                          <button type="button" className="ghost" onClick={() => setEditRoute(false)}>
                            Done
                          </button>
                        </div>
                      </>
                    ) : null}
                  </>
                );
              })()}

              {picking || watch ? null : (
              <>
              <TripHours trip={saved.trip} onChange={(trip) => setSaved((s) => ({ ...s, trip }))} />

              <div className="status-line">
                <button type="button" className="ghost" onClick={() => setSaved((s) => ({ ...s, onlySerious: !s.onlySerious }))}>
                  {saved.onlySerious ? "Serious only" : "All events"}
                </button>
                <button type="button" className="solid" disabled={busy} onClick={() => void loadRoads()}>
                  {busy ? "Checking…" : "Check roads"}
                </button>
              </div>

              {verdict.tone === "hot" ? (
                <Notice key={typedNotice} id={typedNotice} head={verdict.head} className="verdict hot">
                  <strong>{verdict.head}</strong>
                  <p>{verdict.sub}</p>
                </Notice>
              ) : (
                <div className={`verdict ${verdict.tone}`}>
                  <strong>{verdict.head}</strong>
                  <p>{verdict.sub}</p>
                </div>
              )}
              <p className="fine">
                {checkedAt ? `Checked ${checkedAt}. ` : ""}
                {roadNote}
              </p>

              {report.variants.length > 1 ? (
                <div className="route-list">
                  {report.variants.map((r, index) => (
                    <button
                      type="button"
                      key={r.variant.id}
                      aria-pressed={r === shown}
                      className={r === shown ? "route-row on" : "route-row"}
                      onClick={() => setViewId(r.variant.id)}
                    >
                      <b>{r.variant.name}</b>
                      <span>
                        {r.serious.length} serious · {r.hits.length - r.serious.length} other
                      </span>
                      {index === report.pick && feed ? <i>{report.allBlocked ? "LEAST BAD" : "USE"}</i> : null}
                    </button>
                  ))}
                  <p className="fine">
                    {shown === picked
                      ? `${shown.variant.name}.`
                      : `${shown.variant.name}. Panel follows ${picked.variant.name}.`}
                  </p>
                </div>
              ) : null}

              {shown && shown.errors.length && !noRoads ? (
                <p className="link-msg warn">
                  One road is not readable, so it is not checked. Tap Change above.
                </p>
              ) : null}

              {feed && shown && !noRoads && shown.hits.length === 0 ? (
                <p className="fine">Nothing on {shown.variant.name}. Not an all-clear.</p>
              ) : null}
              {shown?.hits.map((h) => (
                <article key={h.event.id} className={h.serious ? "event serious" : "event"}>
                  <strong>
                    {h.event.road} · {kindLabel(h.event)}
                    {h.placed ? "" : " · place unknown"}
                  </strong>
                  <p>{hitPlace(h)}</p>
                  {h.event.detail ? <p>{h.event.detail}</p> : null}
                  <button type="button" className="ghost small" onClick={() => hideEvent(h.ids, h.serious)}>
                    {confirmHide === h.event.id ? "This is a closure. Tap again to hide" : "Not mine"}
                  </button>
                </article>
              ))}
              {saved.onlySerious && feed ? <p className="fine">Only reasons to change route.</p> : null}

              {hiddenEvents.length ? (
                <details className="off">
                  <summary>Hidden by you ({hiddenEvents.length})</summary>
                  {hiddenEvents.map((event) => (
                    <article key={event.id} className="event">
                      <strong>
                        {event.road} · {kindLabel(event)}
                      </strong>
                      <p>{placeOf(event)}</p>
                      <button type="button" className="ghost small" onClick={() => showEvent(event.id)}>
                        Show again
                      </button>
                    </article>
                  ))}
                </details>
              ) : null}

              {report.off.length ? (
                <details className="off">
                  <summary>Not on your route ({report.off.length})</summary>
                  {report.off.slice(0, 40).map((event) => (
                    <article key={event.id} className="event">
                      <strong>
                        {event.road} · {kindLabel(event)}
                      </strong>
                      <p>{placeOf(event)}</p>
                    </article>
                  ))}
                  {report.off.length > 40 ? <p className="fine">and {report.off.length - 40} more.</p> : null}
                </details>
              ) : null}
              </>
              )}
            </div>
          )}

          {tab === "settings" && (
            <div className="sheet settings">
              {guide ? (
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
              <button type="button" className="solid invite-open" onClick={() => setQrOpen(true)}>
                Show QR code for another driver
              </button>
              <details className="group">
                <summary>Journeys</summary>
                <div className="group-body">
              <div className="chips">
                {saved.journeys.map((j) => (
                  <button key={j.id} type="button" className={!quickOn && j.id === journey.id ? "chip on" : "chip"} onClick={() => pickJourney(j.id)}>
                    {j.name}
                  </button>
                ))}
              </div>
              {quickOn ? (
                <p className="fine">
                  Quick trip active (edit on Roads).
                </p>
              ) : (
              <>
              <div className="field">
                <label htmlFor="journey-name">Journey name</label>
                <input
                  id="journey-name"
                  value={journey.name}
                  maxLength={40}
                  onChange={(e) => editJourney(journey.id, (j) => ({ ...j, name: e.target.value }))}
                />
              </div>
              {journey.variants.map((variant, index) => {
                return (
                  <div key={variant.id} className="variant">
                    <div className="shift-row">
                      <input
                        aria-label="Route name"
                        value={variant.name}
                        maxLength={11}
                        onChange={(e) => editVariant(journey.id, variant.id, (v) => ({ ...v, name: e.target.value.toUpperCase() }))}
                      />
                      {index > 0 ? (
                        <button type="button" className="ghost" onClick={() => removeVariant(variant.id)}>
                          Remove
                        </button>
                      ) : null}
                    </div>
                    <p className="fine">{variant.text.split("\n").filter((line) => line.trim()).join(" · ") || "No roads yet."}</p>
                  </div>
                );
              })}
              <div className="status-line">
                <button type="button" className="solid" disabled={journey.variants.length >= MAX_VARIANTS} onClick={addVariant}>
                  Add alternative
                </button>
                <button type="button" className="ghost" disabled={saved.journeys.length >= MAX_JOURNEYS} onClick={addJourney}>
                  New journey
                </button>
              </div>
              <div className="status-line">
                <button type="button" className="ghost" disabled={saved.journeys.length >= MAX_JOURNEYS} onClick={addExample}>
                  Add example
                </button>
                <button type="button" className="ghost" disabled={saved.journeys.length < 2} onClick={deleteJourney}>
                  {confirmDelete ? "Tap again to delete" : "Delete journey"}
                </button>
              </div>
              </>
              )}
<p className="fine">Pick the roads on the Roads page. The first route is the one you want to use. If it is blocked, the panel says to use the next clear one.</p>

              <div className="toggle">
                <div>
                  <strong>Check every 5 minutes</strong>
                </div>
                <button type="button" className="ghost" onClick={() => setSaved((s) => ({ ...s, auto: !s.auto }))}>
                  {saved.auto ? "On" : "Off"}
                </button>
              </div>
              <div className="toggle">
                <div>
                  <strong>Delays change the route</strong>
                  <p className="fine">
                    On: any delay counts too.
                  </p>
                </div>
                <button type="button" className="ghost" onClick={() => setSaved((s) => ({ ...s, delaysSerious: !s.delaysSerious }))}>
                  {saved.delaysSerious ? "On" : "Off"}
                </button>
              </div>
              <div className="toggle">
                <div>
                  <strong>Show events with an unclear place</strong>
                </div>
                <button type="button" className="ghost" onClick={() => setSaved((s) => ({ ...s, showUnplaced: !s.showUnplaced }))}>
                  {saved.showUnplaced ? "On" : "Off"}
                </button>
              </div>
                </div>
              </details>
              <details className="group">
                <summary>Page rotation</summary>
                <div className="group-body">
              <div className="toggle">
                <div>
                  <strong>Switch pages by itself</strong>
                  <p className="fine">
                    {"Height \u2192 roads \u2192 weather \u2192 height."}
                  </p>
                </div>
                <button type="button" className="ghost" onClick={() => setSaved((s) => ({ ...s, rotOn: !s.rotOn }))}>
                  {saved.rotOn ? "On" : "Off"}
                </button>
              </div>
              <div className="field">
                <label>Height page stays (minutes)</label>
                <div className="chips">
                  {ROT_MAIN.map((n) => (
                    <button key={n} type="button" className={saved.rotMain === n ? "chip on" : "chip"} onClick={() => setSaved((s) => ({ ...s, rotMain: n }))}>
                      {n}
                    </button>
                  ))}
                </div>
              </div>
              <div className="field">
                <label>Road issues stay (minutes)</label>
                <div className="chips">
                  {ROT_ROAD.map((n) => (
                    <button key={n} type="button" className={saved.rotRoad === n ? "chip on" : "chip"} onClick={() => setSaved((s) => ({ ...s, rotRoad: n }))}>
                      {n}
                    </button>
                  ))}
                </div>
              </div>
              <div className="field">
                <label>Weather page stays (minutes)</label>
                <div className="chips">
                  {ROT_WEATHER.map((n) => (
                    <button key={n} type="button" className={saved.rotWeather === n ? "chip on" : "chip"} onClick={() => setSaved((s) => ({ ...s, rotWeather: n }))}>
                      {n}
                    </button>
                  ))}
                </div>
              </div>
              {weatherBox}
                </div>
              </details>
              <details className="group">
                <summary>Panel</summary>
                <div className="group-body">
              <p className="fine">
                {noPanel ? "Used without a panel." : saved.pair ? `Saved panel: ${saved.pair.name}.` : "No panel saved yet."}{" "}
                {noPanel ? "" : linkStatus === "on" ? "Connected." : linkStatus === "connecting" ? "Connecting…" : "Not connected."}
              </p>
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
                  onClick={() => {
                    goGuide("ask");
                  }}
                >
                  Setup guide
                </button>
              </div>
              <p className="fine">
                
                {fw ? ` Panel software ${fw}.` : ""}
              </p>
                </div>
              </details>
              <details className="group">
                <summary>Trailer list</summary>
                <div className="group-body">
              <SharedPanel sync={shared} />
              <p className="fine">
                Heights here are locked on the Height page.
              </p>
              <div className="field">
                <label>Truck without a trailer</label>
                <p className="fine">Used when no trailer ID is typed. Now {heightText(saved.tractor)}.</p>
              </div>
              <HeightChips
                feet={saved.tractor.feet}
                inches={saved.tractor.inches}
                locked={false}
                onFeet={(feet) => setSaved((s) => ({ ...s, tractor: clampHeight(feet, s.tractor.inches) }))}
                onInches={(inches) => setSaved((s) => ({ ...s, tractor: clampHeight(s.tractor.feet, inches) }))}
              />
              <div className="field">
                <label htmlFor="new-trailer">Add a trailer</label>
                <input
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
                </div>
              </details>
              <details className="group">
                <summary>Screen</summary>
                <div className="group-body">
                  <div className="toggle">
                    <div>
                      <strong>Keep the screen on</strong>
                    </div>
                    <button type="button" className="ghost" onClick={() => setSaved((s) => ({ ...s, awake: !s.awake }))}>
                      {saved.awake ? "On" : "Off"}
                    </button>
                  </div>
                </div>
              </details>
            </div>
          )}

          {linkMsg && tab !== "time" ? <p className="link-msg">{linkMsg}</p> : null}
        </section>
        ) : null}
      </div>
    </main>
  );
}





/** Tap on the height or trailer number in the panel picture: type the trailer, OK sends it.
 *  Known trailer: its height from the list, locked. New trailer: pick the height; OK saves it to the list.
 *  Empty: no trailer (truck only). Closing without OK changes nothing. */
function QuickEntry({
  start,
  sending,
  trailers,
  tractor,
  onId,
  onOk,
  onClose,
}: {
  start: string;
  /** false without a panel: the height only shows on the phone. */
  sending: boolean;
  trailers: Record<string, Spec>;
  tractor: Spec;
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
  const [letters, setLetters] = useState(/[A-Z]/.test(start));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [letters]);
  const known = id ? trailers[id] : undefined;
  const shown: Spec | null = !id ? (bare ? tractor : null) : (known ?? picked2(pick));
  async function ok() {
    if (busy) return;
    if (!shown) {
      setMsg(id ? "Choose the feet and the inches first." : "Type the trailer number, or tap No trailer.");
      return;
    }
    setBusy(true);
    setMsg(sending ? "Sending\u2026" : "One moment\u2026");
    const wrong = await onOk({ id, spec: shown, fromList: !!known });
    setBusy(false);
    if (wrong) setMsg(wrong);
    else onClose();
  }
  return (
    <div className="quick" role="dialog" aria-label="Trailer and height" onClick={busy ? undefined : onClose}>
      <div className="quick-box" onClick={(e) => e.stopPropagation()}>
        <div className="quick-row">
          <input
            ref={inputRef}
            className="quick-id"
            value={id}
            disabled={busy}
            maxLength={10}
            inputMode={letters ? "text" : "numeric"}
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
          <button type="button" className="ghost small" onClick={() => setLetters((v) => !v)}>
            {letters ? "123" : "ABC"}
          </button>
          <button type="button" className={bare && !id ? "ghost small on" : "ghost small"} disabled={busy} onClick={() => {
            setMsg("");
            setId("");
            onId("");
            setBare(true);
          }}>
            No trailer
          </button>
        </div>
        {!id ? (
          <p className="quick-info">
            {bare ? (
              <>
                No trailer: <b>{heightText(tractor)}</b> (truck only)
              </>
            ) : (
              "Type the trailer number, or tap No trailer."
            )}
          </p>
        ) : known ? (
          <p className="quick-info">
            <b>{heightText(known)}</b> from the list
          </p>
        ) : (
          <>
            <p className="quick-info">New trailer: set the height. OK saves it to the list.</p>
            <HeightChips
              feet={pick.feet}
              inches={pick.inches}
              locked={busy}
              onFeet={(feet) => {
                setMsg("");
                setPick((p) => ({ ...p, feet }));
              }}
              onInches={(inches) => {
                setMsg("");
                setPick((p) => ({ ...p, inches }));
              }}
            />
          </>
        )}
        {msg ? <p className="fine">{msg}</p> : null}
        <div className="shift-row">
          <button type="button" className="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="solid" disabled={busy || !shown} onClick={() => void ok()}>
            OK {id} {shown ? `\u2192 ${heightText(shown)}` : ""}
          </button>
        </div>
      </div>
    </div>
  );
}
