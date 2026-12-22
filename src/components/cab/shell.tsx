import { useEffect, useMemo, useRef, useState } from "react";
import { HeightChips, PanelDeck, clampHeight } from "@/components/cab/sign";
import { fetchNationalRoads } from "@/lib/cab/national";
import { type Wx, fetchWx } from "@/lib/cab/weather";
import { type Loc, cleanLoc, currentPosition, locMessage, placeName } from "@/lib/cab/location";
import { type Feed, fitWhere, kindLabel, linesFor, makeWatch } from "@/lib/cab/panel-feed";
import { type Echo, PanelLink } from "@/lib/cab/panel-link";
import { MAX_SHARED, validHeight } from "@/lib/cab/shared";
import { SharedMeta, SharedPanel, useSharedTrailers } from "@/components/cab/shared-sync";
import {
  NORDIC_RX,
  NORDIC_TX,
  NORDIC_UART,
  heightFrom,
  matchRoads,
  mergeRoadEvents,
  resolveShift,
  heightBody,
  wireBody,
  fwAtLeast,
  FW_APP_FEED,
  type PanelLine,
  type PanelPayload,
  type RoadEvent,
} from "@/lib/cab/model";
import {
  COMMON_ROADS,
  MUTE_MS,
  QUICK_ID,
  addQuickDir,
  addQuickRoad,
  evaluate,
  exampleJourney,
  journeyRoads,
  liveMutes,
  panelLines,
  parseLegs,
  placeOf,
  quickJourney,
  type Dir,
  type Journey,
  type Variant,
} from "@/lib/cab/route";

const STORAGE = "cab-card-v1";
const MAX_JOURNEYS = 6;
const MAX_VARIANTS = 4;
const PING = '{"cmd":"ping"}';
const CHECK_EVERY_MS = 5 * 60_000;

const MAX_TRAILERS = MAX_SHARED;
const ROT_MAIN = [5, 10, 15, 20, 30];
const ROT_ROAD = [1, 2, 3, 4, 5];
const FETCH_MIN = [5, 10];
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
  /** How often the panel checks the roads by itself on the hotspot (firmware 3.4+). */
  fetchMin: number;
  /** Weather page time in the rotation (panel 3.5+). */
  rotWeather: number;
  /** Where the panel shows the weather for. Set with "Update location". */
  loc: Loc | null;
  /** The hotspot name last saved to the panel. The password is never stored by the app. */
  wifiName: string;
  /** Keep the phone screen on while the app is open. */
  awake: boolean;
  shiftStart: string;
  reducedRest: boolean;
  /** 0 height, 1 road issues, 2 weather (panel 3.5+). */
  page: 0 | 1 | 2;
  pair: Pair | null;
  journeys: Journey[];
  journeyId: string;
  /** Plain delays count as a reason to change route. Closures and accidents always do. */
  delaysSerious: boolean;
  /** Show events whose place on the road cannot be read, marked with a ?. */
  showUnplaced: boolean;
  /** Check the roads again every five minutes while the app is open. */
  auto: boolean;
  /** The quick trip, one road per line. Not saved as a journey until you say so. */
  quick: string;
  /** List only events that are a reason to change route. */
  onlySerious: boolean;
  /** Events the driver said are not theirs, with the time they come back. */
  muted: Record<string, number>;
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
  fetchMin: 10,
  rotWeather: 3,
  loc: null,
  wifiName: "",
  awake: true,
  shiftStart: "06:00",
  reducedRest: true,
  page: 0,
  pair: null,
  journeys: [EXAMPLE],
  journeyId: EXAMPLE.id,
  delaysSerious: false,
  showUnplaced: true,
  auto: true,
  quick: "",
  onlySerious: false,
  muted: {},
};


type BleChar = {
  writeValue?: (value: BufferSource) => Promise<void>;
  writeValueWithoutResponse?: (value: BufferSource) => Promise<void>;
  startNotifications?: () => Promise<unknown>;
  addEventListener?: (type: string, cb: (ev: Event) => void) => void;
  value?: DataView;
};

type BleDevice = {
  id: string;
  name?: string;
  gatt?: {
    connected?: boolean;
    connect: () => Promise<{
      getPrimaryService: (uuid: string) => Promise<{
        getCharacteristic: (uuid: string) => Promise<BleChar>;
      }>;
    }>;
  };
  addEventListener?: (type: string, cb: () => void, opts?: { once?: boolean }) => void;
  watchAdvertisements?: (opts?: { signal?: AbortSignal }) => Promise<void>;
};

type BluetoothApi = {
  getDevices?: () => Promise<BleDevice[]>;
  requestDevice: (opts: { acceptAllDevices?: boolean; optionalServices?: string[] }) => Promise<BleDevice>;
};

function bluetooth(): BluetoothApi | undefined {
  return (navigator as Navigator & { bluetooth?: BluetoothApi }).bluetooth;
}

function clockNow() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function validClock(value: string) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function uid() {
  return Math.random().toString(36).slice(2, 8);
}

function text(value: unknown, max: number, fallback: string) {
  return typeof value === "string" && value.trim() ? value.slice(0, max) : fallback;
}

function cleanJourneys(value: unknown): Journey[] {
  const out: Journey[] = [];
  if (Array.isArray(value)) {
    for (const item of value.slice(0, MAX_JOURNEYS)) {
      const j = item as Partial<Journey> | null;
      if (!j || !Array.isArray(j.variants)) continue;
      const variants: Variant[] = [];
      for (const v of j.variants.slice(0, MAX_VARIANTS)) {
        const variant = v as Partial<Variant> | null;
        if (!variant) continue;
        variants.push({
          id: text(variant.id, 24, uid()),
          name: text(variant.name, 11, variants.length ? "ALT" : "MAIN"),
          text: typeof variant.text === "string" ? variant.text.slice(0, 2000) : "",
        });
      }
      if (!variants.length) continue;
      out.push({ id: text(j.id, 24, uid()), name: text(j.name, 40, "Journey"), variants, ...(j.reverse === true ? { reverse: true } : {}) });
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
      fetchMin: FETCH_MIN.includes(Number(parsed.fetchMin)) ? Number(parsed.fetchMin) : 10,
      rotWeather: ROT_WEATHER.includes(Number(parsed.rotWeather)) ? Number(parsed.rotWeather) : 3,
      loc: cleanLoc(parsed.loc),
      wifiName: typeof parsed.wifiName === "string" ? parsed.wifiName.slice(0, 32) : "",
      awake: parsed.awake !== false,
      shiftStart: typeof parsed.shiftStart === "string" ? parsed.shiftStart : DEFAULTS.shiftStart,
      reducedRest: parsed.reducedRest !== false,
      page: parsed.page === 1 ? 1 : parsed.page === 2 ? 2 : 0,
      pair: pair && pair.id ? { id: String(pair.id), name: String(pair.name || "Cab panel") } : null,
      journeys,
      journeyId:
        parsed.journeyId === QUICK_ID || journeys.some((j) => j.id === parsed.journeyId) ? String(parsed.journeyId) : journeys[0].id,
      delaysSerious: parsed.delaysSerious === true,
      showUnplaced: parsed.showUnplaced !== false,
      auto: parsed.auto !== false,
      quick: typeof parsed.quick === "string" ? parsed.quick.slice(0, 600) : "",
      onlySerious: parsed.onlySerious === true,
      muted: cleanMuted(parsed.muted),
    };
  } catch {
    return DEFAULTS;
  }
}


export function CabApp() {
  const [saved, setSaved] = useState<Saved>(DEFAULTS);
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<"height" | "roads" | "weather" | "settings" | "shift">("height");
  /** The page's menu is shut by default: only the panel picture and the big page buttons show. */
  const [menuOpen, setMenuOpen] = useState(false);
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
  const sending = useRef(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [confirmDrop, setConfirmDrop] = useState<string | null>(null);
  const [listMsg, setListMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmHide, setConfirmHide] = useState<string | null>(null);
  const [viewId, setViewId] = useState<string | null>(null);
  const [quickName, setQuickName] = useState("");
  useEffect(() => setViewId(null), [saved.journeyId]);
  const rxRef = useRef<BleChar | null>(null);
  const deviceRef = useRef<BleDevice | null>(null);
  const wantLink = useRef(false);
  const connecting = useRef(false);
  const forceChooser = useRef(false);
  const linkGen = useRef(0);
  const listened = useRef(new WeakSet<BleDevice>());
  const [fw, setFw] = useState("");
  const [panelWifi, setPanelWifi] = useState<boolean | null>(null);
  /** What the panel reports: its hotspot name ("" = built-in) and whether it was set from the app. */
  const [panelSsid, setPanelSsid] = useState<string | null>(null);
  const [panelWifiApp, setPanelWifiApp] = useState<boolean | null>(null);
  const [wifiName, setWifiName] = useState("");
  // The password lives only in this field until it is sent; never saved, logged or put in a payload.
  const [wifiPass, setWifiPass] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [wifiMsg, setWifiMsg] = useState("");
  /** The weather place name the panel says it has (from its notify), null until it says. */
  const [panelLoc, setPanelLoc] = useState<string | null>(null);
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
  const firstLoad = useRef(true);
  const lastSig = useRef("");
  const lastStamp = useRef(0);
  const lastCheck = useRef(0);

  useEffect(() => {
    setSaved(loadSaved());
    setReady(true);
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
  const shiftClock = validClock(saved.shiftStart) ? saved.shiftStart : "06:00";
  const shift = useMemo(
    () => resolveShift(shiftClock, saved.reducedRest, now),
    [shiftClock, saved.reducedRest, now],
  );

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

  const report = useMemo(
    () =>
      evaluate(journey.variants, shownEvents, {
        reverse: journey.reverse === true,
        delaysSerious: saved.delaysSerious,
        showUnplaced: saved.showUnplaced,
        onlySerious: saved.onlySerious,
        nowMs: now.getTime(),
      }),
    [journey, shownEvents, saved.delaysSerious, saved.showUnplaced, saved.onlySerious, now],
  );

  const noRoads = (report.variants[report.pick]?.legs.length ?? 0) === 0;
  const lines = useMemo(() => linesFor(report, feed), [report, feed]);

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
    fetchMin: saved.fetchMin,
    rotWeather: saved.rotWeather,
    breakBy: shift.breakOver ? "DUE" : shift.breakLabel,
    shiftEnd: shift.shiftOver ? "OVER" : shift.endLabel,
    windowHours: shift.windowHours,
    lines,
    updated,
  };

  async function loadRoads(auto = false, lock = true) {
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
  }, [ready, roadsKey]);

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
  async function sendNow(over?: { id: string; spec: Spec; fromList: boolean }): Promise<string> {
    const id = over ? over.id : draftId;
    const spec = over ? over.spec : draft;
    const isKnown = over ? over.fromList : !!known;
    const say = (msg: string) => {
      setSendMsg(msg);
      return msg;
    };
    if (sending.current) return say("Still sending the last one.");
    if (!spec) return say(draftId ? "Choose the feet and the inches first." : "Type the trailer number, or tap No trailer.");
    sending.current = true;
    try {
      // A number this phone does not know may already be on the shared list.
      if (id && !isKnown) {
        say("Checking the shared list\u2026");
        const row = await shared.lookup(id);
        if (row) return say(`${id} is already on the shared list: ${heightText(row)}. Check it, then send again.`);
      }
      if (!deviceRef.current?.gatt?.connected || !rxRef.current) {
        say("Connecting\u2026");
        // The quick window never opens the Bluetooth list; the Send button on the Height page still may.
        await reconnectFromTap(!over);
      }
      if (!rxRef.current) return say("NOT SENT: the panel is not connected, so its height did not change. Tap the Bluetooth icon at the top, then send again.");
      say("Sending\u2026 waiting for the panel.");
      const next: Sent = { feet: spec.feet, inches: spec.inches, trailer: id, fromList: isKnown };
      const ok = await writePanel("height", heightBody(next), (e) => e.feet === next.feet && e.inches === next.inches && e.trailer === next.trailer).catch(() => false);
      if (!ok) return say("NOT CONFIRMED: the panel did not report this height back. Look at the panel, then send again.");
      const isNew = !!id && !isKnown;
      setSaved((s) => ({
        ...s,
        sent: next,
        // The quick window also leaves the Height page showing what was sent.
        ...(over ? { trailer: id } : {}),
        trailers: isNew && !s.trailers[id] && Object.keys(s.trailers).length < MAX_TRAILERS ? { ...s.trailers, [id]: { feet: next.feet, inches: next.inches } } : s.trailers,
      }));
      setBare(!id);
      setSendMsg(`On the panel: ${id || "no trailer"} \u2192 ${heightText(next)}${isKnown ? " (from list)" : isNew ? " (saved to the list)" : ""}.`);
      return "";
    } finally {
      sending.current = false;
    }
  }

  /** Queue a message for the panel (see PanelLink). False when there is no link. */
  const linkRef = useRef<PanelLink | null>(null);
  function writePanel(kind: string, body: string, accept?: (e: Echo) => boolean): Promise<boolean> {
    if (!linkRef.current || !rxRef.current || !deviceRef.current?.gatt?.connected) return Promise.resolve(false);
    return linkRef.current.send(kind, body, accept);
  }
  function dropLink() {
    linkRef.current?.close();
    linkRef.current = null;
    rxRef.current = null;
    setPanelReady(false);
  }

  function applyFromPanel(text: string) {
    try {
      const msg = JSON.parse(text) as { feet?: number; inches?: number; page?: number; fw?: string; trailer?: string; fromList?: number; wifi?: number; loc?: unknown; ssid?: unknown; wifiApp?: unknown };
      if (typeof msg.fw === "string") setFw(msg.fw);
      if (typeof msg.loc === "string") setPanelLoc(msg.loc);
      else if (msg.loc && typeof msg.loc === "object") setPanelLoc(String((msg.loc as { name?: unknown }).name ?? ""));
      if (typeof msg.wifi === "number") setPanelWifi(msg.wifi === 1);
      if (typeof msg.ssid === "string") setPanelSsid(msg.ssid);
      if (typeof msg.wifiApp === "number") setPanelWifiApp(msg.wifiApp === 1);
      if (typeof msg.feet !== "number" || typeof msg.inches !== "number") return;
      linkRef.current?.echo({ feet: msg.feet, inches: msg.inches, trailer: String(msg.trailer ?? "") });
      // The panel says what it shows. That is "sent"; the height being edited is left alone.
      // The panel's page is not copied: the panel switches pages by itself now, and the app tabs should not jump.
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

  async function attach(device: BleDevice) {
    setLinkStatus("connecting");
    setLinkMsg("");
    const server = await device.gatt?.connect();
    if (!server) throw new Error("no gatt");
    const service = await server.getPrimaryService(NORDIC_UART);
    const rx = await service.getCharacteristic(NORDIC_RX);
    dropLink();
    rxRef.current = rx;
    const link = new PanelLink(async (chunk) => {
      if (!device.gatt?.connected) throw new Error("link dropped");
      if (rx.writeValueWithoutResponse) await rx.writeValueWithoutResponse(chunk);
      else if (rx.writeValue) await rx.writeValue(chunk);
      else throw new Error("no write");
    });
    linkRef.current = link;
    try {
      const tx = await service.getCharacteristic(NORDIC_TX);
      await tx.startNotifications?.();
      tx.addEventListener?.("characteristicvaluechanged", (ev) => {
        const view = (ev.target as BleChar | null)?.value;
        if (!view) return;
        const text = new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
        applyFromPanel(text);
      });
    } catch {
      /* the panel can still take pages if it has no notify characteristic */
    }
    const pair = { id: device.id, name: device.name || "Cab panel" };
    diag(`Connected to ${pair.name}.`);
    wantLink.current = true;
    deviceRef.current = device;
    setSaved((s) => ({ ...s, pair }));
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
    void link
      .send("ping", PING)
      .catch(() => false)
      .then(() => {
        if (linkRef.current === link) setPanelReady(true);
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
    return new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        stop.abort();
        reject(new Error("panel not heard (is it on and near?)"));
      }, ms);
      device.addEventListener!(
        "advertisementreceived",
        () => {
          window.clearTimeout(timer);
          stop.abort();
          resolve();
        },
        { once: true },
      );
      device.watchAdvertisements!({ signal: stop.signal }).catch((err) => {
        window.clearTimeout(timer);
        reject(err);
      });
    });
  }

  const device0HasAdverts = useRef(true);
  async function reconnectFromTap(gesture: boolean) {
    const api = bluetooth();
    if (!api) {
      setLinkMsg("Bluetooth needs Chrome on the phone.");
      return;
    }
    if (deviceRef.current?.gatt?.connected && rxRef.current) {
      setLinkStatus("on");
      return;
    }
    // A connect already running: let it finish. A tap opens the list only when the panel is not remembered.
    if (connecting.current && !(gesture && forceChooser.current)) return;
    const gen = ++linkGen.current;
    let remembered = false;
    connecting.current = true;
    wantLink.current = true;
    setLinkStatus("connecting");
    setLinkMsg("Connecting…");
    try {
      if (gesture && forceChooser.current) {
        forceChooser.current = false;
        const device = await api.requestDevice({ acceptAllDevices: true, optionalServices: [NORDIC_UART] });
        if (gen !== linkGen.current) return;
        await attach(device);
        return;
      }
      let device = deviceRef.current ?? undefined;
      if ((!device || !device.gatt) && api.getDevices && saved.pair?.id) {
        const devices = await api.getDevices();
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
          await waitForAdvert(device, 15000);
          diag("Panel heard, connecting.");
        }
        await withTimeout(attach(device), 8000);
        return;
      }
      forceChooser.current = true;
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
        setLinkMsg("Panel not answering. Trying again\u2026 or tap the Bluetooth icon.");
        return;
      }
      forceChooser.current = true;
      setLinkMsg("Not connected. Tap any button again and choose Cab Card.");
    } finally {
      if (gen === linkGen.current) connecting.current = false;
    }
  }

  async function pairNew() {
    const api = bluetooth();
    if (!api) {
      setLinkMsg("Bluetooth needs Chrome on Android. The phone stays on the internet either way.");
      return;
    }
    try {
      const device = await api.requestDevice({ acceptAllDevices: true, optionalServices: [NORDIC_UART] });
      await attach(device);
    } catch (err) {
      const message = err instanceof Error ? err.message : "";
      if (/cancel/i.test(message)) return;
      setLinkStatus("off");
      setLinkMsg("Could not pair. The panel needs the Nordic UART service.");
    }
  }

  function forgetPanel() {
    wantLink.current = false;
    forceChooser.current = false;
    deviceRef.current = null;
    dropLink();
    setFw("");
    setLinkStatus("off");
    setSaved((s) => ({ ...s, pair: null }));
    setLinkMsg("Forgotten. Pair a panel when you want a new one.");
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
    setListMsg(`${id} \u2192 ${heightText(spec)}. Press Send on the Height page to put it on the panel.`);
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

  // Firmware 3.7+ gets the roads as {"feed"}; only an older panel needs them (and the watch message) here.
  const oldPanel = !!fw && !fwAtLeast(fw, FW_APP_FEED);
  const body = wireBody(payload, oldPanel);

  // The journey, the three options and the live mutes go to the panel in their own message, so it can check the roads itself.
  const watchBody = useMemo(
    () =>
      JSON.stringify({
        watch: makeWatch(
          journey,
          { delaysSerious: saved.delaysSerious, showUnplaced: saved.showUnplaced, onlySerious: saved.onlySerious },
          [...mutedIds].sort(),
        ),
      }),
    [journey, saved.delaysSerious, saved.showUnplaced, saved.onlySerious, mutedIds],
  );
  useEffect(() => {
    if (!panelReady || !oldPanel) return;
    const timer = window.setTimeout(() => {
      void writePanel("watch", watchBody).catch(() => {
        /* the next change or reconnect sends it again */
      });
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [watchBody, panelReady, oldPanel]);

  // After each (re)connect: send the weather place once, unless the panel already reports the same name.
  const locSentForLink = useRef(false);
  useEffect(() => {
    if (linkStatus !== "on") {
      locSentForLink.current = false;
      setPanelLoc(null);
      return;
    }
    const loc = saved.loc;
    if (!loc || !panelReady || locSentForLink.current) return;
    const timer = window.setTimeout(() => {
      if (panelLocRef.current === loc.name) return;
      locSentForLink.current = true;
      void writePanel("loc", locMessage(loc)).catch(() => {
        locSentForLink.current = false;
      });
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [linkStatus, panelReady, saved.loc]);
  const panelLocRef = useRef<string | null>(null);
  panelLocRef.current = panelLoc;

  // Weather for the preview: when the place changes, when the weather page opens, then every 10 minutes.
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
  useEffect(() => {
    if (tab === "weather" && (!wx || Date.now() - wx.at > 60_000)) void wxLoad.current();
  }, [tab]);

  // Firmware 3.7+: the panel no longer downloads on Wi-Fi; the app sends what it has.
  // {"feed"} has the same shape as the /api/panel answer, {"wx"} the same as the Open-Meteo answer,
  // so the panel reads them with the parsers it already has. Older panels never get these messages.
  const appFeed = linkStatus === "on" && panelReady && fwAtLeast(fw, FW_APP_FEED);
  const feedBody = useMemo(() => {
    if (updated === "--") return "";
    const ok = feed ? (feed.live || feed.closures || feed.tfl ? 1 : 0) : 0;
    const serious = [...new Set(report.variants.flatMap((v) => v.serious.map((h) => h.event.id)))].slice(0, 20);
    return JSON.stringify({ feed: { ok, lines: lines.slice(0, 6), updated, serious } });
  }, [lines, updated, feed, report]);
  const wxBody = wx?.raw ? JSON.stringify({ wx: { ...wx.raw, name: wx.place || "", upd: wx.upd } }) : "";
  useEffect(() => {
    if (!appFeed || !feedBody) return;
    const timer = window.setTimeout(() => void writePanel("feed", feedBody).catch(() => undefined), 1500);
    return () => window.clearTimeout(timer);
  }, [appFeed, feedBody]);
  useEffect(() => {
    if (!appFeed || !wxBody) return;
    const timer = window.setTimeout(() => void writePanel("wx", wxBody).catch(() => undefined), 2000);
    return () => window.clearTimeout(timer);
  }, [appFeed, wxBody]);

  // Panel Wi-Fi (firmware 3.6+). The panel's parser does not unescape, so " and \ and non-ASCII are refused here.
  const wifiBad = (v: string) => /["\\]/.test(v) || /[^\x20-\x7e]/.test(v);
  useEffect(() => {
    if (ready) setWifiName(saved.wifiName);
  }, [ready]);
  const wifiNameErr = wifiBad(wifiName) ? 'No " or \\ or special letters in the name.' : "";
  const wifiPassErr = wifiBad(wifiPass) ? 'No " or \\ or special letters in the password.' : "";
  async function saveWifi() {
    const ssid = wifiName.trim();
    if (!ssid || wifiNameErr || wifiPassErr) return;
    const ok = await writePanel("wifi", JSON.stringify({ wifiSet: { ssid, pass: wifiPass } })).catch(() => false);
    setWifiPass("");
    setShowPass(false);
    if (!ok) {
      setWifiMsg("Not sent: the panel is not linked. Link it and type the password again.");
      return;
    }
    setSaved((s) => ({ ...s, wifiName: ssid }));
    setWifiMsg("Sent. The panel tries it within about 20 seconds.");
  }
  async function forgetWifi() {
    const ok = await writePanel("wifi", JSON.stringify({ wifiSet: { forget: 1 } })).catch(() => false);
    setWifiMsg(ok ? "Sent. The panel goes back to its built-in hotspot." : "Not sent: the panel is not linked.");
  }
  const wifiStatus =
    panelSsid === null
      ? panelWifi === null
        ? "Link the panel to see its Wi-Fi."
        : `Panel Wi-Fi: ${panelWifi ? "connected" : "not connected yet"}.`
      : panelSsid === ""
        ? `Panel uses: built-in hotspot${panelWifi === null ? "" : panelWifi ? " \u2014 connected" : " \u2014 not connected yet"}.`
        : `Panel uses: ${panelSsid} \u2014 ${panelWifi ? "connected" : "not connected yet"}.`;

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

  async function updateLocation() {
    setLocBusy(true);
    setLocMsg("Finding where you are\u2026");
    try {
      const pos = await currentPosition();
      const name = await placeName(pos.lat, pos.lon);
      const loc: Loc = { ...pos, name, at: Date.now() };
      setSaved((s) => ({ ...s, loc }));
      const sent = await writePanel("loc", locMessage(loc)).catch(() => false);
      locSentForLink.current = sent;
      setLocMsg(sent ? `Sent to the panel: ${name || "place name not found"}.` : "Saved. It goes to the panel when it is linked.");
    } catch (err) {
      setLocMsg(err instanceof Error ? err.message : "No location.");
    } finally {
      setLocBusy(false);
    }
  }

  useEffect(() => {
    if (linkStatus !== "on" || !panelReady) return;
    const timer = window.setTimeout(() => {
      void writePanel("state", body).catch(() => {
        dropLink();
        setLinkStatus("off");
        setLinkMsg("Link dropped. Tap any button to reconnect.");
      });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [body, linkStatus, panelReady]);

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
    void reconnectFromTap(true);
    setTab(next);
    if (next === "height") setSaved((s) => ({ ...s, page: 0 }));
    if (next === "roads") setSaved((s) => ({ ...s, page: 1 }));
    if (next === "weather") {
      setSaved((s) => ({ ...s, page: 2 }));
      // Opening the weather page also refreshes where the weather is for.
      if (!locBusy) void updateLocation();
    }
  }

  function onShift(raw: string) {
    const cleaned = raw.replace(/[^\d:]/g, "").slice(0, 5);
    const next = /^\d{3}$/.test(cleaned) ? `${cleaned.slice(0, 2)}:${cleaned.slice(2)}` : cleaned;
    setSaved((s) => ({ ...s, shiftStart: next }));
  }

  /* ---------- journeys and routes ---------- */

  function hideEvent(id: string, serious: boolean) {
    if (serious && confirmHide !== id) {
      setConfirmHide(id);
      window.setTimeout(() => setConfirmHide((cur) => (cur === id ? null : cur)), 4000);
      return;
    }
    setConfirmHide(null);
    setSaved((s) => ({ ...s, muted: { ...s.muted, [id]: Date.now() + MUTE_MS } }));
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

  function deleteJourney() {
    if (saved.journeys.length < 2) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    setConfirmDelete(false);
    setEvents([]);
    setSaved((s) => {
      const rest = s.journeys.filter((j) => j.id !== s.journeyId);
      return { ...s, journeys: rest, journeyId: rest[0].id };
    });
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
        sub: quickOn ? "Tap the roads of your trip above." : "This route has no readable stretch. Look at it in Settings.",
      }
    : !feed
    ? { tone: "idle", head: "NOT CHECKED YET", sub: "Tap Check roads." }
    : report.allBlocked && report.variants.length === 1
      ? {
          tone: "hot",
          head: "SERIOUS ISSUE ON ROUTE",
          sub: firstWhy
            ? `${firstWhy.event.road} ${placeOf(firstWhy.event)} ${kindLabel(firstWhy.event)}${main.serious.length > 1 ? `, and ${main.serious.length - 1} more` : ""}.`
            : "See the list below.",
        }
    : report.allBlocked
      ? {
          tone: "hot",
          head: "ALL ROUTES AFFECTED",
          sub: `Least bad: ${picked.variant.name}.${firstWhy ? ` ${firstWhy.event.road} ${placeOf(firstWhy.event)} on ${main.variant.name}.` : ""}`,
        }
      : report.pick > 0
        ? {
            tone: "warn",
            head: `USE ${picked.variant.name}`,
            sub: firstWhy ? `${firstWhy.event.road} ${placeOf(firstWhy.event)} ${kindLabel(firstWhy.event)} on ${main.variant.name}.` : `${main.variant.name} is affected.`,
          }
        : {
            tone: "ok",
            head: `${picked.variant.name}: NO SERIOUS ISSUE`,
            sub: `${picked.hits.length} event${picked.hits.length === 1 ? "" : "s"} on this route.${hiddenEvents.length ? ` ${hiddenEvents.length} hidden by you.` : ""} An empty list is not an all-clear.`,
          };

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
              className={`link-badge ${linkStatus}`}
              aria-label={linkStatus === "on" ? "Panel connected" : linkStatus === "connecting" ? "Connecting to the panel" : "Panel not connected, tap to connect"}
              title={linkMsg || undefined}
              onClick={() => {
                if (linkStatus === "on") return;
                void reconnectFromTap(true);
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 7l10 10-5 4V3l5 4L7 17" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span>{linkStatus === "on" ? "" : linkStatus === "connecting" ? "\u2026" : "!"}</span>
            </button>
          </div>
          <button
            type="button"
            className={`link-badge corner ${linkStatus}`}
            aria-label={linkStatus === "on" ? "Panel connected" : linkStatus === "connecting" ? "Connecting to the panel" : "Panel not connected, tap to connect"}
            title={linkMsg || undefined}
            onClick={() => {
              if (linkStatus === "on") return;
              void reconnectFromTap(true);
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M7 7l10 10-5 4V3l5 4L7 17" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span>{linkStatus === "on" ? "" : linkStatus === "connecting" ? "\u2026" : "!"}</span>
          </button>
          <PanelDeck
            payload={payload}
            onPage={(page) => openTab(page === 0 ? "height" : page === 1 ? "roads" : "weather")}
            weather={{ wx, place: wx ? wx.place : (saved.loc?.name ?? ""), hasLoc: !!saved.loc || !!wx }}
            tools={{
              busy,
              settingsOn: tab === "settings" && menuOpen,
              onRefresh: () => void refreshScreens(),
              onQuick: () => setQuickOpen(true),
              onShift: () => {
                if (tab === "shift" && menuOpen) setMenuOpen(false);
                else {
                  setTab("shift");
                  setMenuOpen(true);
                }
              },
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
          <div className="pages" role="tablist">
            {(
              [
                ["height", "Height"],
                ["roads", "Roads"],
                ["weather", "Weather"],
              ] as const
            ).map(([key, label]) => (
              <div key={key} className="page-col">
                <button type="button" role="tab" aria-selected={tab === key} className={tab === key ? `menu-tab ${key} on` : `menu-tab ${key}`} onClick={() => openTab(key)}>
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
          </div>
        </section>

        {quickOpen ? (
          <QuickEntry
            start={sent?.trailer ?? ""}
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
                      void sendNow();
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
                  On the panel now: {sent ? `${sent.trailer || "no trailer"} \u2192 ${heightText(sent)}${sent.fromList ? " (from list)" : ""}` : "not sent yet"}.
                  {draftSame ? " Same as above." : ""}
                </p>
                <div className="shift-row">
                  <button type="button" className="solid" disabled={!draft} onClick={() => void sendNow()}>
                    Send
                  </button>
                </div>
                {sendMsg ? <p className="link-msg">{sendMsg}</p> : null}
              </div>
            </div>
          )}

          {tab === "shift" && (
            <div className="sheet height">
              <h2>Shift</h2>
              <div className="field">
                <label htmlFor="shift">Shift start</label>
                <div className="shift-row">
                  <input
                    id="shift"
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="06:00"
                    aria-label="Shift start, hours and minutes"
                    value={saved.shiftStart}
                    onChange={(e) => onShift(e.target.value)}
                  />
                  <button type="button" className="solid" onClick={() => setSaved((s) => ({ ...s, shiftStart: clockNow() }))}>
                    Now
                  </button>
                </div>
              </div>
              {!validClock(saved.shiftStart) ? <p className="link-msg">Use 24-hour time, like 06:00.</p> : null}
              <div className="toggle">
                <div>
                  <strong>{saved.reducedRest ? "15-hour window" : "13-hour window"}</strong>
                  <p className="fine">
                    {saved.reducedRest
                      ? "Reduced 9-hour daily rest. Up to three times between weekly rests."
                      : "Regular 11-hour daily rest. The day finishes inside 13 hours."}
                  </p>
                </div>
                <button type="button" className="ghost" onClick={() => setSaved((s) => ({ ...s, reducedRest: !s.reducedRest }))}>
                  {saved.reducedRest ? "Use 13h" : "Use 15h"}
                </button>
              </div>
              <div className="times">
                <div className={shift.breakOver ? "time-card hot" : "time-card"}>
                  <span className="fine">Break by</span>
                  <b>{shift.breakOver ? "DUE" : shift.breakLabel}</b>
                </div>
                <div className={shift.shiftOver ? "time-card hot" : "time-card"}>
                  <span className="fine">{shift.windowHours}h ends</span>
                  <b>{shift.shiftOver ? "OVER" : shift.endLabel}</b>
                </div>
              </div>
            </div>
          )}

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
                <button type="button" className={quickOn ? "chip on" : "chip"} onClick={() => pickJourney(QUICK_ID)}>
                  Quick trip
                </button>
                {saved.journeys.map((j) => (
                  <button key={j.id} type="button" className={!quickOn && j.id === journey.id ? "chip on" : "chip"} onClick={() => pickJourney(j.id)}>
                    {j.name}
                  </button>
                ))}
              </div>

              {quickOn ? (
                <div className="variant">
                  <p className="fine">Tap roads in order, or type e.g. M25 J21-J27 CW.</p>
                  <div className="chips">
                    {COMMON_ROADS.map((road) => (
                      <button key={road} type="button" className="chip" onClick={() => setSaved((s) => ({ ...s, quick: addQuickRoad(s.quick, road) }))}>
                        {road}
                      </button>
                    ))}
                  </div>
                  <div className="chips">
                    {(["N", "S", "E", "W", "CW", "ACW"] as Dir[]).map((dir) => (
                      <button key={dir} type="button" className="chip" onClick={() => setSaved((s) => ({ ...s, quick: addQuickDir(s.quick, dir) }))}>
                        {dir}
                      </button>
                    ))}
                  </div>
                  <textarea
                    aria-label="Roads of the quick trip"
                    value={saved.quick}
                    rows={Math.min(10, Math.max(4, saved.quick.split("\n").length + 2))}
                    spellCheck={false}
                    autoCapitalize="characters"
                    autoCorrect="off"
                    placeholder={"M1 S\nM25 CW\nM11 S"}
                    onChange={(e) => setSaved((s) => ({ ...s, quick: e.target.value.slice(0, 600) }))}
                  />
                  {(() => {
                    const parsed = parseLegs(saved.quick);
                    return (
                      <p className={parsed.errors.length ? "link-msg warn" : "fine"}>
                        {parsed.errors.length
                          ? parsed.errors.join(" ")
                          : saved.quick.trim()
                            ? `${parsed.legs.length} road${parsed.legs.length === 1 ? "" : "s"} read. A road with no junctions watches the whole road, so mark the stretch when you can.`
                            : "Nothing here yet. Tap a road."}
                      </p>
                    );
                  })()}
                  <div className="shift-row">
                    <input
                      aria-label="Name to save this trip under"
                      value={quickName}
                      maxLength={40}
                      placeholder="Name, to keep it"
                      onChange={(e) => setQuickName(e.target.value)}
                    />
                    <button type="button" className="ghost" disabled={!parseLegs(saved.quick).legs.length || saved.journeys.length >= MAX_JOURNEYS} onClick={saveQuick}>
                      Keep
                    </button>
                  </div>
                  <div className="status-line">
                    <button type="button" className="ghost" onClick={() => setSaved((s) => ({ ...s, quick: "" }))}>
                      Clear
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="status-line">
                <button type="button" className="ghost" onClick={() => setSaved((s) => ({ ...s, onlySerious: !s.onlySerious }))}>
                  {saved.onlySerious ? "Serious only" : "All events"}
                </button>
                <button type="button" className="solid" disabled={busy} onClick={() => void loadRoads()}>
                  {busy ? "Checking…" : "Check roads"}
                </button>
              </div>

              {!quickOn && journey.reverse ? (
                <p className="fine">Checked the other way round.</p>
              ) : null}

              <div className={`verdict ${verdict.tone}`}>
                <strong>{verdict.head}</strong>
                <p>{verdict.sub}</p>
              </div>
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
                  {quickOn ? "One line is not readable: " : "Route text needs a look in Settings: "}
                  {shown.errors[0]}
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
                  <p>{placeOf(h.event)}</p>
                  {h.event.detail ? <p>{h.event.detail}</p> : null}
                  <button type="button" className="ghost small" onClick={() => hideEvent(h.event.id, h.serious)}>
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
            </div>
          )}

          {tab === "settings" && (
            <div className="sheet settings">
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
              <div className="field">
                <label>Direction</label>
                <div className="chips">
                  <button type="button" className={journey.reverse ? "chip" : "chip on"} onClick={() => editJourney(journey.id, (j) => ({ ...j, reverse: false }))}>
                    As written
                  </button>
                  <button type="button" className={journey.reverse ? "chip on" : "chip"} onClick={() => editJourney(journey.id, (j) => ({ ...j, reverse: true }))}>
                    Other way round
                  </button>
                </div>
              </div>
              {journey.variants.map((variant, index) => {
                const parsed = parseLegs(variant.text);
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
                    <textarea
                      aria-label={`Stretches of ${variant.name}`}
                      value={variant.text}
                      rows={Math.min(14, Math.max(5, variant.text.split("\n").length + 3))}
                      spellCheck={false}
                      autoCapitalize="characters"
                      autoCorrect="off"
                      placeholder={"M25 J21-J27 CW\nA5 @ Hinckley, Rugby"}
                      onChange={(e) => editVariant(journey.id, variant.id, (v) => ({ ...v, text: e.target.value }))}
                    />
                    <p className={parsed.errors.length ? "link-msg warn" : "fine"}>
                      {parsed.errors.length ? parsed.errors.join(" ") : `${parsed.legs.length} stretch${parsed.legs.length === 1 ? "" : "es"} read.`}
                    </p>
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
              <details className="help"><summary>?</summary><p className="fine">
                One line per stretch. <b>M25 J21-J27 CW</b> is the M25 from junction 21 to 27, clockwise only. <b>M1 J18-J6A S</b> is the M1
                southbound. Directions: N S E W CW ACW. Leave the direction out to watch both ways. A road without junction numbers uses
                place words or the road numbers around it: <b>A5 @ Hinckley, Rugby, A426</b>. A direction goes before the @, like <b>A1 S @ A421</b>. A line with only a road, like <b>A13</b>, watches the whole road. The first route is
                the one you want to use. If it has a closure or accident on your stretches, the panel says to use the next one that is clear.
                Each route of your shift is its own journey. Pick the one you are driving on the Roads page.
              </p></details>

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
              <div className="field">
                <label>Panel checks roads every (minutes)</label>
                <div className="chips">
                  {FETCH_MIN.map((n) => (
                    <button key={n} type="button" className={saved.fetchMin === n ? "chip on" : "chip"} onClick={() => setSaved((s) => ({ ...s, fetchMin: n }))}>
                      {n}
                    </button>
                  ))}
                </div>
              </div>
              <p className="fine">Also when the phone app is closed.</p>
                </div>
              </details>
              <details className="group">
                <summary>Panel Wi-Fi</summary>
                <div className="group-body">
              <p className="fine">{wifiStatus}</p>
              <div className="field">
                <label htmlFor="wifi-name">Hotspot name</label>
                <input id="wifi-name" value={wifiName} maxLength={32} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(e) => setWifiName(e.target.value)} />
                {wifiNameErr ? <p className="link-msg warn">{wifiNameErr}</p> : null}
              </div>
              <div className="field">
                <label htmlFor="wifi-pass">Hotspot password</label>
                <div className="row field">
                  <input
                    id="wifi-pass"
                    type={showPass ? "text" : "password"}
                    value={wifiPass}
                    maxLength={64}
                    autoComplete="new-password"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    onChange={(e) => setWifiPass(e.target.value)}
                  />
                  <button type="button" className="ghost" aria-label={showPass ? "Hide password" : "Show password"} onClick={() => setShowPass((v) => !v)}>
                    {showPass ? "Hide" : "Show"}
                  </button>
                </div>
                {wifiPassErr ? <p className="link-msg warn">{wifiPassErr}</p> : null}
              </div>
              <div className="status-line">
                <button type="button" className="solid" disabled={!wifiName.trim() || !!wifiNameErr || !!wifiPassErr} onClick={() => void saveWifi()}>
                  Save to panel
                </button>
                <button type="button" className="ghost" onClick={() => void forgetWifi()}>
                  Forget Wi-Fi (use built-in)
                </button>
              </div>
              {wifiMsg ? <p className="link-msg">{wifiMsg}</p> : null}
              <p className="fine">The password goes to the panel over Bluetooth and is stored only on the panel.</p>
                </div>
              </details>
              <details className="group">
                <summary>Panel</summary>
                <div className="group-body">
              <p className="fine">
                {saved.pair ? `Saved panel: ${saved.pair.name}.` : "No panel saved yet."}{" "}
                {linkStatus === "on" ? "Connected." : linkStatus === "connecting" ? "Connecting…" : "Not connected."}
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
                <button type="button" className="solid" onClick={() => void (saved.pair && linkStatus !== "on" ? reconnectFromTap(true) : pairNew())}>
                  {linkStatus === "connecting" ? "Connecting…" : saved.pair && linkStatus !== "on" ? "Connect saved" : saved.pair ? "Choose another" : "Pair panel"}
                </button>
                {saved.pair ? (
                  <button type="button" className="ghost" onClick={forgetPanel}>
                    Forget
                  </button>
                ) : null}
              </div>
              {saved.pair && linkStatus !== "on" ? (
                <div className="status-line">
                  <button type="button" className="ghost" onClick={() => void reconnectFromTap(true)}>
                    Connect saved
                  </button>
                </div>
              ) : null}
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

          {linkMsg ? <p className="link-msg">{linkMsg}</p> : null}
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
  trailers,
  tractor,
  onId,
  onOk,
  onClose,
}: {
  start: string;
  trailers: Record<string, Spec>;
  tractor: Spec;
  /** The number being typed, so an unknown one is looked up on the shared list. */
  onId: (id: string) => void;
  /** Resolves to "" when the panel confirmed it, else to what went wrong. */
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
    setMsg("Sending\u2026 waiting for the panel.");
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
