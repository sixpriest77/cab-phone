import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { pad } from "@/components/cab/keypad";
import {
  type Choice,
  MAX_CHOICES,
  MAX_ROUTES,
  MAX_SHUT,
  type Place,
  type Plan,
  type Pt,
  type RouteAnswer,
  type SavedRoute,
  backwards,
  feetText,
  held,
  heightFault,
  inchesOf,
  loadRoutes,
  samePlan,
  shutAt,
  storeRoutes,
  thin,
  turnsBack,
} from "@/lib/cab/truck-map";

import { type Hit, type TripWindow, daysOf, forTrip, inLondon, isSerious, onRoute, tripFrom } from "@/lib/cab/closures";
import type { Ways } from "@/lib/cab/ways";
import { KINDS, MARK_TEXT, type Mark, markDay, markText, marksOn } from "@/lib/cab/marks";
import type { Step } from "@/lib/cab/tap-way";
import { hitText, roadNames } from "@/lib/cab/watch";

import { DeleteButton, Notice } from "./notice";
import { type Missing, readAll } from "./use-closures";
import { useMarks } from "./use-marks";

const waysLib = () => import("@/lib/cab/ways");
const tapLib = () => import("@/lib/cab/tap-way");
const drawWay = () => import("@/lib/cab/draw-way");
const MapView = lazy(() => import("./map-view"));

type Trailer = { feet: number; inches: number; trailer: string };
type Found = { name: string; address: string; lat: number; lon: number };

const NONE: Pt[] = [];
const NO_WAYS: RouteAnswer[] = [];
const NO_TAPS: { at: Pt; kind: "" | "bad" | "busy" }[] = [];

/** On this phone: the company has a London Lorry Control permit. */
const PERMIT = "cab-map-permit-v1";

const TROUBLE: Record<string, string> = {
  "bad-code": "Wrong team code. Check it in Settings.",
  "not-set-up": "The map is not set up on the website yet.",
  limit: "Too many requests, or this month's free allowance is used up. Try again in a minute.",
  "no-route": "No truck route found for this height.",
  "bad-request": "This route cannot be drawn. Take a point away.",
};
const FAILED = "No answer. Check the signal and try again.";

async function call<T>(path: string, team: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/map/${path}`, {
      method: body ? "POST" : "GET",
      headers: { "X-Team-Code": team, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch {
    throw new Error(FAILED);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(TROUBLE[(data as { error?: string }).error ?? ""] ?? FAILED);
  return data as T;
}

function AddressField({ label, hint, team, place, onPlace }: { label: string; hint: string; team: string; place: Place | null; onPlace: (p: Place | null) => void }) {
  const [text, setText] = useState(place?.name ?? "");
  const [found, setFound] = useState<Found[] | null>(null);
  const [msg, setMsg] = useState("");
  const typed = !place && text.trim().length > 2;
  useEffect(() => {
    if (!typed) return;
    const stop = new AbortController();
    const wait = setTimeout(() => {
      call<{ places: Found[] }>(`search?q=${encodeURIComponent(text.trim())}`, team, undefined, stop.signal)
        .then((r) => {
          setFound(r.places);
          setMsg(r.places.length ? "" : "Nothing found.");
        })
        .catch((e: Error) => !stop.signal.aborted && setMsg(e.message));
    }, 700);
    return () => {
      clearTimeout(wait);
      stop.abort();
    };
  }, [text, typed, team]);
  return (
    <div className="field">
      <label htmlFor={`map-${label}`}>{label}</label>
      <input
        {...pad("text")}
        id={`map-${label}`}
        value={text}
        placeholder={hint}
        autoComplete="off"
        maxLength={100}
        onChange={(e) => {
          setText(e.target.value);
          setFound(null);
          setMsg("");
          onPlace(null);
        }}
      />
      {typed && found?.length ? (
        <div className="map-found">
          {found.map((f, i) => (
            <button
              key={i}
              type="button"
              translate="no"
              onClick={() => {
                const name = [f.name, f.address].filter(Boolean).join(", ");
                setText(name);
                setFound(null);
                onPlace({ name, lat: f.lat, lon: f.lon });
              }}
            >
              {f.name ? <strong translate="no">{f.name}</strong> : null}
              {f.address}
            </button>
          ))}
        </div>
      ) : null}
      {msg ? <p className="link-msg warn">{msg}</p> : null}
    </div>
  );
}

const town = (p: Place) => p.name.replace(/,?\s*[A-Z]{1,2}\d[A-Z\d]?( \d[A-Z]{2})?$/, "").split(",").pop()!.trim() || p.name;
const newId = () => Math.random().toString(36).slice(2, 10);
const miles = (m: number) => `${Math.round(m / 1609.344)} mi`;
function hours(s: number) {
  const min = Math.round(s / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`;
}

/** Full screen truck map: two addresses, a route for this trailer's height, and the regular routes saved on this phone. */
export function RouteMap({
  now,
  team,
  start: first,
  alt,
  leaveMs,
  onClose,
}: {
  now: Trailer | null;
  team: string;
  /** A saved route to open at once. */
  start?: string;
  /** Look for other ways for it at once. */
  alt?: boolean;
  /** When the driver leaves, for the closures on the other ways. Null: now. */
  leaveMs: number | null;
  /** With the saved route that was open. */
  onClose: (route?: string) => void;
}) {
  const [routes, setRoutes] = useState<SavedRoute[]>(loadRoutes);
  const [from, setFrom] = useState<Place | null>(null);
  const [to, setTo] = useState<Place | null>(null);
  /** The plans so far, newest last, for Undo. Empty: the address page. */
  const [plans, setPlans] = useState<Plan[]>([]);
  const [drawn, setDrawn] = useState<{ plan: Plan; answer: RouteAnswer } | null>(null);
  const [open, setOpen] = useState<{ route: string; choice: string } | null>(null);
  const [error, setError] = useState("");
  const [trouble, setTrouble] = useState("");
  const [permit, setPermit] = useState(() => localStorage.getItem(PERMIT) === "1");
  const [look, setLook] = useState(0);
  const [spot, setSpot] = useState<Pt | null>(null);
  /** The way being drawn by finger. Null: not drawing. */
  const [trace, setTrace] = useState<{ line: Pt[]; blur: number; ends: number[]; busy?: boolean } | null>(null);
  const { marks, put: putMark, state: marksState } = useMarks(team);
  /** A warning being put on the map: "tap" waits for the road. */
  const [marking, setMarking] = useState<{ at: Pt | null; mark: Mark | null; text: string } | null>(null);
  /** The warning that was tapped. */
  const [seen, setSeen] = useState("");
  const seenMark = marks.find((m) => m.id === seen);
  /** What was put right in a drawn way. */
  const [note, setNote] = useState<{ plan: Plan; text: string } | null>(null);
  /** A way made by tapping roads. The first step is the route as it was. Null: not tapping. */
  const [tap, setTap] = useState<{ steps: Step[]; bad: { at: Pt; text: string } | null; busy: Pt | null } | null>(null);
  /** The last drawn way, to see whether the route keeps to it. */
  const way = useRef<{ plan: Plan; path: Pt[] } | null>(null);
  const [again, setAgain] = useState(0);
  const [naming, setNaming] = useState<string | null>(null);
  const [drop, setDrop] = useState("");
  /** The ways found for a plan without points, and the one that is looked at. */
  const [ways, setWays] = useState<(Ways & { plan: Plan; feet: number; inches: number }) | null>(null);
  const [at, setAt] = useState(0);
  const [choosing, setChoosing] = useState<"" | "find" | "look" | "busy">("");
  const turn = useRef(0);
  /** Other ways for a saved route: what is known to be shut on each, and which are saved already (their number). */
  const [info, setInfo] = useState<{ night: number[]; hits: Hit[][]; missing: Missing; saved: number[] } | null>(null);
  const [wanted, setWanted] = useState(!!alt);

  const plan = plans.at(-1) ?? null;
  const route = routes.find((r) => r.id === open?.route);
  const choice = route?.choices.find((c) => c.id === open?.choice);
  const current = !!plan && !!drawn && samePlan(drawn.plan, plan);
  // A route saved before the reasons or the road names were known is drawn again, to get them.
  const usable = current && !!now && !heightFault(drawn.answer, now) && (!drawn.answer.bad.length || !!drawn.answer.why) && !!drawn.answer.roads;
  const reasons = drawn?.answer.why ?? [];
  const red = reasons.filter((w) => !(permit && w.night));
  const redText = `Red part: ${[...new Set(red.map((w) => [w.text || "a truck limit there", w.roads?.join(", ")].filter(Boolean).join(" on ")))].join("; ")}`;
  /** Another route or another limit is a new notice. */
  const redNote = drawn ? JSON.stringify([redText, drawn.plan.from.name, drawn.plan.to.name, drawn.answer.metres, drawn.answer.feet, drawn.answer.inches]) : "";
  const nights = (tap ? (tap.steps.length > 1 ? tap.steps[tap.steps.length - 1].answer.why : []) : reasons)?.filter((w) => w.night) ?? [];
  const night = [...new Set(nights.map((w) => w.text))].join("; ");
  const nightRoads = [...new Set(nights.flatMap((w) => w.roads ?? []))];
  const allow = (on: boolean) => {
    setPermit(on);
    try {
      localStorage.setItem(PERMIT, on ? "1" : "0");
    } catch {
      // Only for this visit then.
    }
  };
  const saved = !!choice && !!plan && samePlan(choice.plan, plan);

  const keep = (next: SavedRoute[]) => {
    setRoutes(next);
    if (!storeRoutes(next)) setTrouble("This phone has no room to keep the route.");
  };
  const keepRef = useRef(keep);
  keepRef.current = keep;

  // Draws the plan for the trailer on the panel, and draws it again when a higher trailer is sent.
  const feet = now?.feet;
  const inch = now?.inches;
  useEffect(() => {
    if (!plan || usable || feet === undefined || inch === undefined) return;
    const mine = ++turn.current;
    const stop = new AbortController();
    setError("");
    const points = [[plan.from.lat, plan.from.lon], ...plan.vias, [plan.to.lat, plan.to.lon]];
    const fresh = !plan.vias.length && !(choice && samePlan(choice.plan, plan));
    const look = (w: Ways, i: number) => {
      setAt(i);
      setDrawn({ plan, answer: w.list[i] });
      // One that the planner would not give by itself has to be taken too, to get its points.
      setChoosing(w.list.length > 1 || w.list[0] !== w.own ? "look" : "");
    };
    // Undo, or "Other routes": they are known already.
    if (fresh && ways && samePlan(ways.plan, plan) && ways.feet === feet && ways.inches === inch) return look(ways, Math.min(at, ways.list.length - 1));
    setChoosing("");
    const path = way.current && samePlan(way.current.plan, plan) ? way.current.path : null;
    // TomTom's answer is never trusted with the height: every sign on the way is looked up before it is shown.
    const one = async (raise: number) => {
      const r = await call<RouteAnswer>("route", team, { points, free: plan.free ?? [], feet, inches: inch, ...(raise ? { raise } : {}) }, stop.signal);
      return (await drawWay()).checkRoute(r, feet * 12 + inch, team, path);
    };
    const height = feet * 12 + inch;
    const several = async () => {
      if (!fresh) return false;
      const found = await (await waysLib()).findWays((kind, avoid, block) => call<{ ways: RouteAnswer[] }>("route", team, { points, feet, inches: inch, ways: kind, ...(avoid?.length ? { avoid } : {}), ...(block ? { block } : {}) }, stop.signal).then((r) => r.ways), height, team);
      if (mine !== turn.current) return true;
      if (!found.list.length) return false;
      setWays({ ...found, plan, feet, inches: inch });
      look(found, 0);
      return true;
    };
    several()
      .then((done) => (done ? null : one(0)))
      .then(async (first) => {
        if (!first) return;
        const checked = first.blocked && mine === turn.current ? await one(2) : first;
        if (mine !== turn.current) return;
        if (checked.blocked) {
          // Never shown as a route: back to the one before, or nothing.
          const low = (await drawWay()).lowText(checked.blocked.low, checked.blocked.road, feet * 12 + inch);
          if (plans.length > 1) {
            setPlans((all) => all.slice(0, -1));
            setTrouble(`${low} The route was not changed.`);
          } else setError(low);
          setSpot(checked.blocked.at);
          return;
        }
        if (checked.off) setTrouble("The route leaves the way you drew. Look at it, and draw that part again closer in.");
        const answer = thin(checked.answer);
        setDrawn({ plan, answer });
        // The same saved way, now for this height.
        if (choice && route && samePlan(choice.plan, plan))
          keepRef.current(routes.map((x) => (x.id === route.id ? { ...x, choices: x.choices.map((c) => (c.id === choice.id ? { ...c, drawn: answer } : c)) } : x)));
      })
      .catch((e: Error) => mine === turn.current && !stop.signal.aborted && setError(e.message));
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan, feet, inch, usable, team, again]);

  const lookAt = (i: number) => {
    if (choosing !== "look" || !ways || !plan) return;
    setAt(i);
    setDrawn({ plan, answer: ways.list[i] });
  };
  /** Takes the way that is looked at. One the planner would not give by itself gets points that hold it. */
  const take = async () => {
    if (!ways || !plan) return;
    const answer = ways.list[at];
    if (answer === ways.own) return setChoosing("");
    setChoosing("busy");
    setTrouble("");
    const mine = ++turn.current;
    const ends = (vias: Pt[]) => [[plan.from.lat, plan.from.lon], ...vias, [plan.to.lat, plan.to.lon]];
    try {
      const cuts = await (await waysLib()).holdWay(answer.line, (vias) => call<RouteAnswer>("route", team, { points: ends(vias), feet, inches: inch }).then((r) => r.line));
      if (mine !== turn.current) return;
      const vias = cuts.map((i) => answer.line[i]);
      const next: Plan = { ...plan, vias, holds: vias };
      change(next);
      setDrawn({ plan: next, answer: { ...answer, cuts } });
      setChoosing("");
    } catch (e) {
      if (mine !== turn.current) return;
      setChoosing("look");
      setTrouble((e as Error).message || FAILED);
    }
  };
  const others = () => {
    if (!ways || !plan) return;
    setTrouble("");
    if (samePlan(ways.plan, plan)) {
      setDrawn({ plan, answer: ways.list[at] });
      setChoosing("look");
    } else change(ways.plan);
  };

  /** Other ways for the saved route that is open, closure or not. The one in use is the first in the list. */
  const findOthers = async () => {
    if (!plan || !choice || !route || feet === undefined || inch === undefined) return;
    const mine = ++turn.current;
    const have = usable ? drawn.answer : null;
    setTrouble("");
    setError("");
    setInfo(null);
    setChoosing("find");
    try {
      const when: TripWindow = tripFrom(leaveMs, (have ?? choice.drawn).seconds, Date.now());
      const [lib, news] = await Promise.all([waysLib(), readAll(team, daysOf(when), true)]);
      const hitsOn = (line: Pt[]) => forTrip(onRoute(line, news.items), when, Date.now());
      const avoid = have ? shutAt(have.line, hitsOn(have.line).filter(isSerious)) : [];
      const points = [[plan.from.lat, plan.from.lon], [plan.to.lat, plan.to.lon]];
      const found = await lib.findWays(
        (kind, also = [], block) => call<{ ways: RouteAnswer[] }>("route", team, { points, feet, inches: inch, ways: kind, ...(block ? { block } : {}), avoid: [...avoid.slice(0, also.length ? MAX_SHUT - also.length : MAX_SHUT), ...also] }).then((r) => r.ways),
        height,
        team,
        { have, avoid, shut: (line) => hitsOn(line).some(isSerious), permit },
      );
      if (mine !== turn.current) return;
      const list = have ? [have, ...found.list] : found.list;
      if (!found.list.length) {
        setChoosing("");
        return setTrouble(`No other way found that trucks may use at this height${avoid.length ? " and that goes round the closure" : ""}.${found.left.length ? ` Left out: ${found.left.slice(0, 4).join("; ")}.` : ""} ${found.asked} searches${found.silent ? `, ${found.silent} got no answer: try again in a minute` : ""}. You can still draw one with Draw my way.`);
      }
      setInfo({ night: list.map((w) => lib.nightMetres(w)), hits: list.map((w) => hitsOn(w.line)), missing: news.missing, saved: list.map((w) => route.choices.findIndex((c) => lib.alike(c.drawn, w))) });
      setWays({ ...found, list, plan, feet, inches: inch });
      const i = have ? 1 : 0;
      setAt(i);
      setDrawn({ plan, answer: list[i] });
      setChoosing("look");
    } catch (e) {
      if (mine !== turn.current) return;
      setChoosing("");
      setTrouble((e as Error).message || FAILED);
    }
  };
  useEffect(() => {
    if (!wanted || !choice || (!usable && !error)) return;
    setWanted(false);
    void findOthers();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, choice, usable, error]);
  const leaveOthers = () => {
    if (!choice) return;
    turn.current++;
    setWays(null);
    setInfo(null);
    setChoosing("");
    setTrouble("");
    setDrawn({ plan: choice.plan, answer: choice.drawn });
  };
  /** Keeps one of the other ways with the route, as a spare or as the one to drive. */
  const keepWay = async (i: number, use: boolean) => {
    if (!ways || !info || !plan || !route) return;
    const is = info.saved[i];
    if (is >= 0) {
      keep(routes.map((r) => (r.id === route.id ? { ...r, pick: r.choices[is].id } : r)));
      return onClose(route.id);
    }
    const answer = ways.list[i];
    setChoosing("busy");
    setTrouble("");
    const mine = ++turn.current;
    try {
      const base: Plan = { from: plan.from, to: plan.to, vias: [] };
      const ends = (vias: Pt[]) => [[plan.from.lat, plan.from.lon], ...vias, [plan.to.lat, plan.to.lon]];
      const cuts = answer === ways.own ? null : await (await waysLib()).holdWay(answer.line, (vias) => call<RouteAnswer>("route", team, { points: ends(vias), feet, inches: inch }).then((r) => r.line));
      if (mine !== turn.current) return;
      const vias = (cuts ?? []).map((n) => answer.line[n]);
      const c: Choice = { id: newId(), plan: { ...base, vias, ...(vias.length ? { holds: vias } : {}) }, drawn: cuts ? { ...answer, cuts } : answer };
      keep(routes.map((r) => (r.id === route.id ? { ...r, pick: use ? c.id : r.pick, choices: [...r.choices, c] } : r)));
      if (use) return onClose(route.id);
      setInfo({ ...info, saved: info.saved.map((n, j) => (j === i ? route.choices.length : n)) });
      setChoosing("look");
    } catch (e) {
      if (mine !== turn.current) return;
      setChoosing("look");
      setTrouble((e as Error).message || FAILED);
    }
  };

  const show = (r: SavedRoute, c: Choice) => {
    turn.current++;
    setInfo(null);
    setWays(null);
    setChoosing("");
    setTrace(null);
    setTrouble("");
    setOpen({ route: r.id, choice: c.id });
    setPlans([c.plan]);
    setDrawn({ plan: c.plan, answer: c.drawn });
    setError("");
    setNaming(null);
    setDrop("");
    if (r.pick !== c.id) keep(routes.map((x) => (x.id === r.id ? { ...x, pick: c.id } : x)));
  };
  useEffect(() => {
    const r = routes.find((x) => x.id === first);
    if (r) show(r, r.choices.find((c) => c.id === r.pick) ?? r.choices[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const start = (p: Plan) => {
    setInfo(null);
    setWays(null);
    setAt(0);
    setChoosing("");
    setOpen(null);
    setDrawn(null);
    setNaming(null);
    setPlans([p]);
  };
  const change = (p: Plan) => {
    setNaming(null);
    setTrouble("");
    setPlans((all) => [...all.slice(-19), p]);
  };
  const draw = async () => {
    if (!trace?.line.length || !plan || !drawn || !usable) return;
    setTrace({ ...trace, busy: true });
    const ask = (vias: Pt[]) =>
      call<RouteAnswer>("route", team, { points: vias, free: vias.slice(1).map((_, i) => i), feet, inches: inch })
        .then((a) => a.line)
        .catch((e: Error) => {
          if (e.message === TROUBLE["no-route"]) return null;
          throw e;
        });
    const mine = ++turn.current;
    const r = await (await drawWay()).useWay(plan, drawn.answer, trace.line, trace.blur, height, team, ask).catch((e: Error) => ({ problem: e.message || FAILED, at: undefined }));
    // Cancelled, or another route was opened meanwhile.
    if (mine !== turn.current) return;
    if ("problem" in r) {
      // The line stays: one wrong stroke can be taken back.
      setTrace({ ...trace, busy: false });
      setTrouble(r.problem);
      if (r.at) setSpot(r.at);
      return;
    }
    setTrace(null);
    way.current = r;
    change(r.plan);
    if (r.left?.length) setNote({ plan: r.plan, text: `Left out, as your finger only touched it: ${r.left.join(", ")}.` });
  };
  const addTap = async (spot: Pt, px: number) => {
    if (!tap || tap.busy || !plan || feet === undefined || inch === undefined) return;
    const mine = ++turn.current;
    setTap({ ...tap, bad: null, busy: spot });
    const before = tap.steps.length > 1 ? tap.steps[tap.steps.length - 1].plan.vias : [];
    const ask = (vias: Pt[], raise: number) =>
      call<RouteAnswer>("route", team, { points: [[plan.from.lat, plan.from.lon], ...vias, [plan.to.lat, plan.to.lon]], feet, inches: inch, ...(raise ? { raise } : {}) }).catch((e: Error) => {
        if (e.message === TROUBLE["no-route"]) return null;
        throw e;
      });
    const r = await tapLib()
      .then((lib) => lib.tapWay(plan, before, spot, px, height, team, ask))
      .catch((e: Error) => ({ problem: e.message || FAILED, at: spot }));
    if (mine !== turn.current) return;
    setTap("problem" in r ? { ...tap, bad: { at: r.at, text: r.problem }, busy: null } : { steps: [...tap.steps, r], bad: null, busy: null });
  };
  const markHere = async (spot: Pt, px: number) => {
    if (!marking || (marking.at && !marking.mark)) return;
    const was = marking;
    setMarking({ ...was, at: spot, mark: null, text: "" });
    const road = await tapLib().then((lib) => lib.roadAt(spot, px, team)).catch(() => undefined);
    setMarking((now) => {
      if (!now || now.at !== spot) return now;
      if (!road) return { at: null, mark: null, text: road === null ? "There is no road here. Zoom in and tap on the road." : "The roads did not load. Check the signal and tap again." };
      return { at: road.at, mark: { ...(was.mark ?? { id: newId(), kind: "Tree" as const, text: "", t: 0, made: Date.now() }), at: road.at, road: road.road }, text: "" };
    });
  };
  const undoTap = () => {
    if (!tap) return;
    turn.current++;
    setTap(tap.bad || tap.busy ? { ...tap, bad: null, busy: null } : { ...tap, steps: tap.steps.slice(0, Math.max(1, tap.steps.length - 1)) });
  };
  const useTaps = () => {
    const last = tap?.steps[tap.steps.length - 1];
    if (!last || !tap || tap.steps.length < 2) return;
    turn.current++;
    setTap(null);
    change(last.plan);
    setDrawn(last);
  };
  const tapTop = tap?.steps[tap.steps.length - 1];
  const tapCount = tap ? tap.steps.length - 1 : 0;
  const tapPins = useMemo(() => {
    if (marking) return NO_TAPS;
    if (!tap) return NO_TAPS;
    const good = tap.steps.length > 1 ? tap.steps[tap.steps.length - 1].plan.vias : [];
    return [...good.map((at) => ({ at, kind: "" as const })), ...(tap.bad ? [{ at: tap.bad.at, kind: "bad" as const }] : tap.busy ? [{ at: tap.busy, kind: "busy" as const }] : [])];
  }, [tap, marking]);
  const shownMarks = useMemo(() => (marking?.mark ? [...marks.filter((m) => m.id !== marking.mark!.id), marking.mark] : marks), [marks, marking]);
  const shownLine = tapTop?.answer ?? drawn?.answer;
  const ahead = useMemo(() => (shownLine ? marksOn(shownLine.line, marks) : []), [shownLine, marks]);
  const tapRed = tapCount ? [...new Set((tapTop?.answer.why ?? []).filter((w) => !(permit && w.night)).map((w) => [w.text || "a truck limit", w.roads?.join(", ")].filter(Boolean).join(" on ")))].join("; ") : "";
  const back = () => {
    turn.current++;
    setTap(null);
    setInfo(null);
    setWays(null);
    setChoosing("");
    setTrace(null);
    setTrouble("");
    setPlans([]);
    setDrawn(null);
    setOpen(null);
    setError("");
    setDrop("");
  };

  const store = (how: "new" | "change" | "spare") => {
    if (!plan || !drawn || !usable) return;
    const c: Choice = { id: how === "change" && choice ? choice.id : newId(), plan, drawn: drawn.answer };
    if (how === "new") {
      const r: SavedRoute = { id: newId(), name: (naming ?? "").trim() || `${town(plan.from)} – ${town(plan.to)}`, choices: [c], pick: c.id };
      keep([...routes, r]);
      setOpen({ route: r.id, choice: c.id });
    } else if (route) {
      keep(routes.map((r) => (r.id !== route.id ? r : { ...r, pick: c.id, choices: how === "spare" ? [...r.choices, c] : r.choices.map((x) => (x.id === c.id ? c : x)) })));
      setOpen({ route: route.id, choice: c.id });
    }
    setNaming(null);
    setPlans([plan]);
  };

  const missing = !team ? "The map needs the team code. Type it in Settings." : !now ? "Send the trailer height first. The route depends on it." : "";
  const height = now ? inchesOf(now) : 0;

  return (
    <div className="route-map" role="dialog" aria-label="Truck map">
      <header className="map-head">
        <div>
          <span>{now?.trailer ? `TRAILER ${now.trailer}` : now ? "SOLO" : "NO HEIGHT SENT"}</span>
          <strong>{now ? feetText(height) : "--"}</strong>
        </div>
        <button type="button" aria-label="Close map" onClick={() => onClose(open?.route)}>
          {"\u2715"}
        </button>
      </header>

      {!plan || missing ? (
        <div className="map-form">
          {missing ? <p className="map-note bad">{missing}</p> : null}
          {!missing && routes.length ? (
            <div className="field">
              <label>My routes</label>
              {routes.map((r) => {
                const c = r.choices.find((x) => x.id === r.pick) ?? r.choices[0];
                return (
                  <div key={r.id} className="map-saved">
                    <button type="button" className="map-open" onClick={() => show(r, c)}>
                      <strong translate="no">{r.name}</strong>
                      <span>
                        {miles(c.drawn.metres)}
                        {r.choices.length > 1 ? `, route ${r.choices.indexOf(c) + 1} of ${r.choices.length}` : ""}
                      </span>
                    </button>
                    <DeleteButton className="ghost small" onDelete={() => keep(routes.filter((x) => x.id !== r.id))} />
                  </div>
                );
              })}
            </div>
          ) : null}
          {missing ? null : (
            <>
              <AddressField label="From" hint="Start address or postcode" team={team} place={from} onPlace={setFrom} />
              <AddressField label="To" hint="Delivery address or postcode" team={team} place={to} onPlace={setTo} />
              <button type="button" className="solid map-go" disabled={!from || !to} onClick={() => from && to && start({ from, to, vias: [] })}>
                Draw route
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="map-body">
          <Suspense fallback={<div className="map-box" />}>
            <MapView plan={plan} drawn={tapTop?.answer ?? drawn?.answer ?? null} old={!usable} height={height} team={team} look={look} spot={spot} drawing={!!trace && !trace.busy} trace={trace?.line ?? NONE} onTrace={(line, blur) => setTrace((t) => t && { line, blur: Math.max(t.blur, blur), ends: [...t.ends, line.length] })} onPlan={change} onTrouble={setTrouble} permit={permit} ways={choosing && ways ? ways.list : NO_WAYS} at={at} onWay={lookAt} onTap={marking ? markHere : tap ? addTap : null} taps={tapPins} marks={shownMarks} onMark={setSeen} />
          </Suspense>
          {marking ? (
            <div className="map-foot">
              {!marking.mark ? (
                <p className={marking.text ? "map-note bad" : "map-note"}>{marking.text || (marking.at ? "One moment\u2026" : "Tap the road where the danger is. Zoom in first, so that it is the right place.")}</p>
              ) : (
                <>
                  <p className="map-note">Warning on {marking.mark.road || "this road"}. What is there? Tap the map to move it.</p>
                  <div className="chips">
                    {KINDS.map((k) => (
                      <button key={k} type="button" className={marking.mark!.kind === k ? "chip on" : "chip"} onClick={() => setMarking({ ...marking, mark: { ...marking.mark!, kind: k } })}>
                        {k}
                      </button>
                    ))}
                  </div>
                  <div className="map-keys">
                    <input {...pad("text")} aria-label="A few words" placeholder="A few words, such as: left side" value={marking.mark.text} maxLength={MARK_TEXT} onChange={(e) => setMarking({ ...marking, mark: { ...marking.mark!, text: e.target.value } })} />
                  </div>
                </>
              )}
              <div className="map-keys">
                <button type="button" className="ghost" onClick={() => setMarking(null)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="solid"
                  disabled={!marking.mark}
                  onClick={() => {
                    putMark({ ...marking.mark!, text: marking.mark!.text.trim() });
                    setSeen(marking.mark!.id);
                    setMarking(null);
                  }}
                >
                  Save warning
                </button>
              </div>
              <p className="map-key">Every driver with the team code will see it. It never changes a route by itself.</p>
            </div>
          ) : null}
          <div className="map-foot" hidden={!!marking}>
            {seenMark ? (
              <div className="map-mark">
                <strong>{markText(ahead.find((m) => m.id === seen) ?? seenMark, shownLine?.roads)}</strong> {markDay(seenMark)}
                {!seenMark.t && marksState !== "sending" ? " Only on this phone yet: it goes to the others with a signal." : ""}
                <div className="map-keys">
                  <button type="button" className="ghost small" onClick={() => setSeen("")}>
                    Close
                  </button>
                  <button type="button" className="ghost small" onClick={() => (setSpot([...seenMark.at]), setMarking({ at: seenMark.at, mark: seenMark, text: "" }))}>
                    Edit
                  </button>
                  <DeleteButton key={seenMark.id} className="ghost small" onDelete={() => (putMark({ ...seenMark, gone: true }), setSeen(""))} />
                </div>
              </div>
            ) : null}
            {ahead.length && !choosing && !(ahead.length === 1 && ahead[0].id === seen) ? (
              <div className="map-mark">
                <strong>{ahead.length === 1 ? "Warning on this route" : `${ahead.length} warnings on this route`}</strong>
                {ahead.filter((m) => m.id !== seen).map((m) => (
                  <button key={m.id} type="button" onClick={() => (setSeen(m.id), setSpot([...m.at]))}>
                    {markText(m, shownLine?.roads)} <u>Show</u>
                  </button>
                ))}
              </div>
            ) : null}
            {marksState === "full" ? <p className="map-note bad">The shared list of warnings is full. Delete old ones.</p> : null}
            {tap ? (
              tap.bad ? (
                <div className="map-note bad">{tap.bad.text}</div>
              ) : tap.busy ? (
                <p className="map-note">Finding the way through point {tapCount + 1}…</p>
              ) : tapCount && tapTop ? (
                <div className={tapRed ? "map-note bad" : "map-note ok"}>
                  {miles(tapTop.answer.metres)}, about {hours(tapTop.answer.seconds)}. Every height on it is checked for {feetText(height)}.{tapRed ? ` Red part: ${tapRed}.` : ""}
                </div>
              ) : (
                <p className="map-note">Tap the roads you want, in order from A to B. One finger moves the map, two zoom.</p>
              )
            ) : error ? (
              <div className="map-note bad">
                {error}{" "}
                <button type="button" className="ghost small" onClick={() => setAgain((n) => n + 1)}>
                  Try again
                </button>
              </div>
            ) : !usable ? (
              <p className="map-note">Drawing for {feetText(height)}…</p>
            ) : red.length && info && choosing ? (
              <button type="button" className="notice-mark" onClick={() => setLook((n) => n + 1)}>
                <b>!</b>
                <span>{redText}</span>
                <i>Show</i>
              </button>
            ) : red.length ? (
              <Notice key={redNote} id={redNote} head={redText} className="map-note bad">
                {redText}. {red.every((w) => w.own) ? "You drew this part. Your permit or access must cover it." : "Check the signs, or draw another way."}
                <div className="map-keys">
                  <button type="button" className="ghost small" onClick={() => setLook((n) => n + 1)}>
                    Show
                  </button>
                  {red.some((w) => w.night) ? (
                    <button type="button" className="ghost small" onClick={() => allow(true)}>
                      We have a London night permit
                    </button>
                  ) : null}
                </div>
              </Notice>
            ) : turnsBack(drawn.answer) ? (
              <Notice key={`turn-${redNote}`} id={`turn-${redNote}`} head="The route turns round" className="map-note bad">{plan.free?.length ? "The route turns round on the way you drew. Press Undo and draw that part again, closer in." : "The route turns round at a white point. Move the point, or tap it to take it away."}</Notice>
            ) : (
              <div className="map-note ok">
                {miles(drawn.answer.metres)}, about {hours(drawn.answer.seconds)}. Drawn for {feetText(inchesOf(drawn.answer))}.
                {inchesOf(drawn.answer) > height ? (
                  <button type="button" className="ghost small" onClick={() => setDrawn(null)}>
                    Draw for {feetText(height)}
                  </button>
                ) : null}
                {ways?.list.length === 1 && samePlan(ways.plan, plan) ? <div className="map-quiet">{ways.limited ? "No way without a truck limit was found. This one has the least." : "Only one way found that trucks may use at this height."}</div> : null}
              </div>
            )}
            {night && permit && (tap ? tapCount : usable) ? (
              <p className="map-note map-quiet">
                Amber part: London night limit ({night}){nightRoads.length ? ` on ${nightRoads.slice(0, 4).join(", ")}${nightRoads.length > 4 ? ` and ${nightRoads.length - 4} more` : ""}` : ""}. Only with your permit.
                <button type="button" onClick={() => allow(false)}>
                  No permit
                </button>
              </p>
            ) : null}
            {note && !tap && !trace && !choosing && samePlan(note.plan, plan) ? <p className="map-note">{note.text}</p> : null}
            {trouble && !tap ? (
              <div className="map-note bad notice">
                <button type="button" className="notice-x" aria-label="Close this notice" onClick={() => setTrouble("")}>
                  {"\u2715"}
                </button>
                {trouble}
              </div>
            ) : null}

            {choosing && ways ? (
              <>
                {info ? (
                  <>
                    {ways.list.map((w, i) => {
                      const serious = info.hits[i].filter(isSerious);
                      const lanes = info.hits[i].find((h) => h.kind === "LANES");
                      const gap = info.missing.planned || info.missing.live || (info.missing.london && w.line.some(inLondon));
                      const is = info.saved[i];
                      return (
                        <div key={i} className={i === at ? "alt-way on" : "alt-way"}>
                          <button type="button" aria-pressed={i === at} disabled={choosing === "busy"} className="route-row way" onClick={() => lookAt(i)}>
                            <b>{i + 1}</b>
                            <span>
                              <strong>{roadNames(w.roads, w.metres).map((r) => r.split(" ")[0]).join(", ") || "Local roads"}</strong>
                              {miles(w.metres)}, about {hours(w.seconds)}
                              <em className={serious.length ? "shut" : gap || lanes ? "part" : "open"}>{serious.length ? `${hitText(serious[0], w, Date.now())}${serious.length > 1 ? ` and ${serious.length - 1} more` : ""}` : gap ? "Closures NOT checked" : lanes ? hitText(lanes, w, Date.now()) : "No known closure"}</em>
                              {info.night[i] > 0 ? <em className="part">London night limit, {info.night[i] < 1609 ? "under 1 mi" : miles(info.night[i])}: only with your permit</em> : null}
                              {marksOn(w.line, marks).slice(0, 2).map((m) => (
                                <em key={m.id} className="part">{markText(m, w.roads)}</em>
                              ))}
                            </span>
                          </button>
                          {is >= 0 ? (
                            <i>{route?.choices[is]?.id === choice?.id ? "IN USE" : `SAVED, ROUTE ${is + 1}`}</i>
                          ) : (
                            <button type="button" className="ghost small" disabled={choosing === "busy" || !route || route.choices.length >= MAX_CHOICES} onClick={() => void keepWay(i, false)}>
                              Save as spare
                            </button>
                          )}
                        </div>
                      );
                    })}
                    {route && route.choices.length >= MAX_CHOICES ? <p className="map-note">{MAX_CHOICES} ways are saved for this route. Delete one to save another.</p> : null}
                  </>
                ) : ways.list.map((w, i) => (
                  <button key={i} type="button" aria-pressed={i === at} disabled={choosing === "busy"} className={i === at ? "route-row way on" : "route-row way"} onClick={() => lookAt(i)}>
                    <b>{i + 1}</b>
                    <span>
                      <strong>{roadNames(w.roads, w.metres).map((r) => r.split(" ")[0]).join(", ") || "Local roads"}</strong>
                      {miles(w.metres)}, about {hours(w.seconds)}
                    </span>
                  </button>
                ))}
                <div className="map-keys">
                  <button type="button" className="ghost small" onClick={info ? leaveOthers : back}>
                    {info ? "Back" : "Routes"}
                  </button>
                  <button type="button" className="solid" disabled={choosing === "busy" || (!!info && info.saved[at] < 0 && !!route && route.choices.length >= MAX_CHOICES)} onClick={() => void (info ? keepWay(at, true) : take())}>
                    {choosing === "busy" ? "One moment\u2026" : `Use route ${at + 1}`}
                  </button>
                </div>
              </>
            ) : choosing === "find" ? (
              <div className="map-keys">
                <p className="map-note">Looking for other ways…</p>
                <button type="button" className="ghost small" onClick={leaveOthers}>
                  Cancel
                </button>
              </div>
            ) : tap ? (
              <>
                <div className="map-keys">
                  <button type="button" className="ghost" disabled={!tapCount && !tap.bad && !tap.busy} onClick={undoTap}>
                    {tapCount || tap.bad || tap.busy ? `Undo point ${tapCount + (tap.bad || tap.busy ? 1 : 0)}` : "Undo"}
                  </button>
                  <button type="button" className="solid" disabled={!tapCount || !!tap.busy || !!tap.bad} onClick={useTaps}>
                    Use my way
                  </button>
                </div>
                <div className="map-keys">
                  <button type="button" className="ghost small" onClick={() => (turn.current++, setTap(null))}>
                    Cancel
                  </button>
                  <button type="button" className="ghost small" onClick={() => (turn.current++, setTap(null), setTrouble(""), setTrace({ line: [], blur: 0, ends: [] }))}>
                    Draw with finger
                  </button>
                </div>
              </>
            ) : trace ? (
              <div className="map-keys">
                <button type="button" className="ghost small" onClick={() => (turn.current++, setTrouble(""), setTrace(null))}>
                  Cancel
                </button>
                {trace.line.length && !trace.busy ? (
                  <button type="button" className="ghost small" onClick={() => (setTrouble(""), setTrace({ ...trace, line: trace.line.slice(0, trace.ends.at(-2) ?? 0), ends: trace.ends.slice(0, -1) }))}>
                    Undo last line
                  </button>
                ) : null}
                <button type="button" className="solid" disabled={!trace.line.length || trace.busy} onClick={() => void draw()}>
                  {trace.busy ? "One moment…" : "Use my way"}
                </button>
              </div>
            ) : (
              <div className="map-keys">
                {saved && (usable || error) ? (
                  <button type="button" className="solid wide" onClick={() => void findOthers()}>
                    Other routes
                  </button>
                ) : ways && ways.list.length > 1 ? (
                  <button type="button" className="solid wide" onClick={others}>
                    Other routes
                  </button>
                ) : null}
                <button type="button" className="ghost small" disabled={!usable} onClick={() => drawn && (setTrouble(""), setTap({ steps: [drawn], bad: null, busy: null }))}>
                  Draw my way
                </button>
                <button type="button" className="ghost small" onClick={() => (setSeen(""), setMarking({ at: null, mark: null, text: "" }))}>
                  Add warning
                </button>
                {plan.vias.some((v) => !held(plan, v)) ? (
                  <button type="button" className="ghost small" onClick={() => change({ ...plan, vias: [], free: [], holds: [] })}>
                    Remove my changes
                  </button>
                ) : null}
              </div>
            )}

            {!choosing && !tap && !trace && route && route.choices.length > 1 ? (
              <div className="chips">
                {route.choices.map((c, i) => (
                  <button key={c.id} type="button" className={c.id === choice?.id ? "chip on" : "chip"} onClick={() => show(route, c)}>
                    Route {i + 1}
                  </button>
                ))}
              </div>
            ) : null}

            {trace || tap || choosing ? null : naming !== null ? (
              <div className="map-keys">
                <input {...pad("text")} aria-label="Name of this route" value={naming} maxLength={40} onChange={(e) => setNaming(e.target.value)} />
                <button type="button" className="solid" disabled={!usable} onClick={() => store("new")}>
                  Save
                </button>
              </div>
            ) : (
              <div className="map-keys">
                <button type="button" className="ghost small" onClick={back}>
                  Routes
                </button>
                {plans.length > 1 ? (
                  <button type="button" className="ghost small on" onClick={() => setPlans((all) => all.slice(0, -1))}>
                    Undo
                  </button>
                ) : (
                  <button type="button" className="ghost small" onClick={() => start(backwards(plan))}>
                    Way back
                  </button>
                )}
                {!choice ? (
                  <button type="button" className="solid" disabled={!usable || routes.length >= MAX_ROUTES} onClick={() => setNaming(`${town(plan.from)} – ${town(plan.to)}`)}>
                    Save
                  </button>
                ) : saved ? (
                  route && route.choices.length > 1 ? (
                    <button
                      type="button"
                      className={drop === choice.id ? "ghost small danger" : "ghost small"}
                      onClick={() => {
                        if (drop !== choice.id) return setDrop(choice.id);
                        const left = route.choices.filter((c) => c.id !== choice.id);
                        const next = { ...route, choices: left, pick: left[0].id };
                        keep(routes.map((r) => (r.id === route.id ? next : r)));
                        setOpen({ route: route.id, choice: left[0].id });
                        setPlans([left[0].plan]);
                        setDrawn({ plan: left[0].plan, answer: left[0].drawn });
                        setDrop("");
                      }}
                    >
                      {drop === choice.id ? "Sure?" : "Delete this one"}
                    </button>
                  ) : (
                    <span className="fine">Saved.</span>
                  )
                ) : (
                  <>
                    <button type="button" className="ghost small" disabled={!usable} onClick={() => store("change")}>
                      Save change
                    </button>
                    <button type="button" className="solid" disabled={!usable || !route || route.choices.length >= MAX_CHOICES} onClick={() => store("spare")}>
                      Save as spare
                    </button>
                  </>
                )}
              </div>
            )}
            <p className="map-key">
              <i className="always" /> No trucks, weight or width limit
              <i className="hours" /> Limit at set hours, such as London at night. Tap a road to read it.
            </p>
            <p className="map-warn">Small height signs are limits near your route. Tap one to see which road it is on. Not every bridge is on this map. The road sign decides. {info ? "Closures: National Highways and TfL only." : "Closures are not shown here."}</p>
          </div>
        </div>
      )}
    </div>
  );
}
