import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { TripHours } from "./route-editor";
import { useClosures } from "./use-closures";
import { type Hit, avoidPoints, isSerious, windowText } from "@/lib/cab/closures";
import { type TripTime, tripWindowOn } from "@/lib/cab/route";
import {
  type Choice,
  MAX_AVOID,
  MAX_CHOICES,
  MAX_ROUTES,
  type Place,
  type Plan,
  type RouteAnswer,
  type SavedRoute,
  backwards,
  feetText,
  inchesOf,
  loadRoutes,
  samePlan,
  storeRoutes,
  thin,
  tooLowFor,
  turnsBack,
} from "@/lib/cab/truck-map";

const MapView = lazy(() => import("./map-view"));

type Trailer = { feet: number; inches: number; trailer: string };
type Found = { name: string; address: string; lat: number; lon: number };

/** On this phone: the company has a London Lorry Control permit. */
const PERMIT = "cab-map-permit-v1";

const NONE: Hit[] = [];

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
              onClick={() => {
                const name = [f.name, f.address].filter(Boolean).join(", ");
                setText(name);
                setFound(null);
                onPlace({ name, lat: f.lat, lon: f.lon });
              }}
            >
              {f.name ? <strong>{f.name}</strong> : null}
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
const today = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const newId = () => Math.random().toString(36).slice(2, 10);
const miles = (m: number) => `${Math.round(m / 1609.344)} mi`;
function hours(s: number) {
  const min = Math.round(s / 60);
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")}`;
}

/** Full screen truck map: two addresses, a route for this trailer's height, and the regular routes saved on this phone. */
export function RouteMap({ now, team, trip, onTrip, onClose }: { now: Trailer | null; team: string; trip: TripTime; onTrip: (trip: TripTime) => void; onClose: () => void }) {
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
  const [lookVia, setLookVia] = useState(0);
  const [lookHit, setLookHit] = useState(0);
  const [date, setDate] = useState("");
  const [timing, setTiming] = useState(false);
  const [clock, setClock] = useState(() => Date.now());
  const [again, setAgain] = useState(0);
  const [naming, setNaming] = useState<string | null>(null);
  const [drop, setDrop] = useState("");
  const turn = useRef(0);

  const plan = plans.at(-1) ?? null;
  const route = routes.find((r) => r.id === open?.route);
  const choice = route?.choices.find((c) => c.id === open?.choice);
  const current = !!plan && !!drawn && samePlan(drawn.plan, plan);
  // A route saved before the reasons were known is drawn again, to get them.
  const usable = current && !!now && !tooLowFor(drawn.answer, now) && (!drawn.answer.bad.length || !!drawn.answer.why);
  const reasons = drawn?.answer.why ?? [];
  const red = reasons.filter((w) => !(permit && w.night));
  const night = [...new Set(reasons.filter((w) => w.night).map((w) => w.text))].join("; ");
  const allow = (on: boolean) => {
    setPermit(on);
    try {
      localStorage.setItem(PERMIT, on ? "1" : "0");
    } catch {
      // Only for this visit then.
    }
  };
  const saved = !!choice && !!plan && samePlan(choice.plan, plan);

  useEffect(() => {
    const t = setInterval(() => setClock(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  // The open route, and with it the other ways saved for the same run.
  const lines = useMemo(() => {
    const others = (route?.choices ?? []).filter((c) => c.id !== choice?.id).map((c) => ({ id: c.id, drawn: c.drawn }));
    return drawn && plan ? [{ id: "open", drawn: drawn.answer }, ...others] : [];
  }, [drawn, plan === null, route, choice?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const when = tripWindowOn(trip, date, clock);
  const closures = useClosures(team, lines, when, clock);
  const hits = usable ? (closures.hits.open ?? NONE) : NONE;
  const shut = hits.filter(isSerious);
  const minor = hits.length - shut.length;
  const closedOn = (id: string) => (closures.hits[id === choice?.id && saved ? "open" : id] ?? NONE).some(isSerious);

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
    call<RouteAnswer>("route", team, { points, feet, inches: inch, ...(plan.avoid?.length ? { avoid: plan.avoid } : {}) }, stop.signal)
      .then((r) => {
        if (mine !== turn.current) return;
        const answer = thin(r);
        setDrawn({ plan, answer });
        // The same saved way, now for this height.
        if (choice && route && samePlan(choice.plan, plan))
          keepRef.current(routes.map((x) => (x.id === route.id ? { ...x, choices: x.choices.map((c) => (c.id === choice.id ? { ...c, drawn: answer } : c)) } : x)));
      })
      .catch((e: Error) => mine === turn.current && !stop.signal.aborted && setError(e.message));
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plan, feet, inch, usable, team, again]);

  const show = (r: SavedRoute, c: Choice) => {
    setOpen({ route: r.id, choice: c.id });
    setPlans([c.plan]);
    setDrawn({ plan: c.plan, answer: c.drawn });
    setError("");
    setNaming(null);
    setDrop("");
    if (r.pick !== c.id) keep(routes.map((x) => (x.id === r.id ? { ...x, pick: c.id } : x)));
  };
  const start = (p: Plan) => {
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
  const goRound = () => {
    if (!plan || !drawn) return;
    const had = plan.avoid ?? [];
    change({ ...plan, avoid: [...had, ...avoidPoints(drawn.answer, shut, MAX_AVOID - had.length)] });
  };
  const back = () => {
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
        <button type="button" aria-label="Close map" onClick={onClose}>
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
                      <strong>{r.name}</strong>
                      <span>
                        {miles(c.drawn.metres)}
                        {r.choices.length > 1 ? `, route ${r.choices.indexOf(c) + 1} of ${r.choices.length}` : ""}
                      </span>
                    </button>
                    <button type="button" className={drop === r.id ? "ghost small danger" : "ghost small"} onClick={() => (drop === r.id ? (keep(routes.filter((x) => x.id !== r.id)), setDrop("")) : setDrop(r.id))}>
                      {drop === r.id ? "Sure?" : "Delete"}
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}
          {missing ? null : (
            <>
              <AddressField label="From" hint="Start address or postcode" team={team} place={from} onPlace={setFrom} />
              <AddressField label="To" hint="Delivery address or postcode" team={team} place={to} onPlace={setTo} />
              <TripHours trip={trip} onChange={onTrip} />
              {trip.on ? (
                <label className="map-day">
                  Day <input type="date" value={date || today(when.startMs)} min={today(clock)} onChange={(e) => setDate(e.target.value)} />
                </label>
              ) : null}
              <button type="button" className="solid map-go" disabled={!from || !to} onClick={() => from && to && start({ from, to, vias: [] })}>
                Draw route
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="map-body">
          <Suspense fallback={<div className="map-box" />}>
            <MapView plan={plan} drawn={drawn?.answer ?? null} old={!usable} height={height} team={team} hits={hits} lookHit={lookHit} look={look} lookVia={lookVia} onPlan={change} onTrouble={setTrouble} permit={permit} />
          </Suspense>
          <div className="map-foot">
            {error ? (
              <div className="map-note bad">
                {error}{" "}
                <button type="button" className="ghost small" onClick={() => setAgain((n) => n + 1)}>
                  Try again
                </button>
              </div>
            ) : !usable ? (
              <p className="map-note">Drawing for {feetText(height)}…</p>
            ) : red.length ? (
              <div className="map-note bad">
                Red part: {[...new Set(red.map((w) => w.text || "a truck limit there"))].join("; ")}. Check the signs, or pull the route away.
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
              </div>
            ) : turnsBack(drawn.answer) ? (
              <p className="map-note bad">The route turns round at a white point. Move the point, or tap it to take it away.</p>
            ) : (
              <div className="map-note ok">
                {miles(drawn.answer.metres)}, about {hours(drawn.answer.seconds)}. Drawn for {feetText(inchesOf(drawn.answer))}.
                {inchesOf(drawn.answer) > height ? (
                  <button type="button" className="ghost small" onClick={() => setDrawn(null)}>
                    Draw for {feetText(height)}
                  </button>
                ) : null}
                {night ? (
                  <div className="map-quiet">
                    Amber part: London night limit ({night}). Your permit must cover it.
                    <button type="button" onClick={() => allow(false)}>
                      No permit
                    </button>
                  </div>
                ) : null}
              </div>
            )}
            {usable && !error ? (
              <div className={shut.length || closures.state === "failed" || closures.state === "limit" ? "map-note bad" : "map-note"}>
                {shut.length ? `${shut.length} ${shut.every((h) => h.kind === "CLOSED") ? (shut.length > 1 ? "closures" : "closure") : "closed or accident"} on your route. ` : ""}
                {closures.state === "checking"
                  ? "Checking closures… "
                  : closures.state === "failed"
                    ? "Closures NOT checked: no answer. "
                    : closures.state === "limit"
                      ? "Closures NOT checked: this month's free allowance is used up. Use Check roads. "
                      : shut.length
                        ? ""
                        : "No known closure on your route. "}
                {minor ? `${minor} ${minor > 1 ? "places" : "place"} with works or delay (amber). ` : ""}
                {closures.state === "ok" && closures.liveFailed ? "Fresh accidents not checked. " : ""}
                <button type="button" className="map-when" onClick={() => setTiming((v) => !v)}>
                  For {windowText(when)}
                </button>
                {shut.length || closures.state === "failed" ? (
                  <div className="map-keys">
                    {shut.length ? (
                      <>
                        <button type="button" className="ghost small" onClick={() => setLookHit((n) => n + 1)}>
                          Show
                        </button>
                        <button type="button" className="ghost small" disabled={(plan.avoid?.length ?? 0) >= MAX_AVOID} onClick={goRound}>
                          Go round it
                        </button>
                      </>
                    ) : null}
                    {closures.state === "failed" ? (
                      <button type="button" className="ghost small" onClick={closures.again}>
                        Try again
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
            {timing ? (
              <div>
              <TripHours trip={trip} onChange={onTrip} />
              {trip.on ? (
                <label className="map-day">
                  Day <input type="date" value={date || today(when.startMs)} min={today(clock)} onChange={(e) => setDate(e.target.value)} />
                </label>
              ) : null}
              </div>
            ) : null}
            {plan.avoid?.length ? (
              <div className="map-keys">
                <span>Drawn round a closure</span>
                <button type="button" className="ghost small" onClick={() => change({ ...plan, avoid: undefined })}>
                  Remove
                </button>
              </div>
            ) : null}
            {trouble ? <p className="map-note bad">{trouble}</p> : null}

            {plan.vias.length ? (
              <div className="map-keys">
                <span>{plan.vias.length === 1 ? "1 pulled point" : `${plan.vias.length} pulled points`}</span>
                <button type="button" className="ghost small" onClick={() => setLookVia((n) => n + 1)}>
                  Show
                </button>
                <button type="button" className="ghost small" onClick={() => change({ ...plan, vias: [] })}>
                  {plan.vias.length === 1 ? "Remove" : "Remove all"}
                </button>
              </div>
            ) : null}

            {route && route.choices.length > 1 ? (
              <div className="chips">
                {route.choices.map((c, i) => (
                  <button key={c.id} type="button" className={c.id === choice?.id ? "chip on" : "chip"} onClick={() => show(route, c)}>
                    Route {i + 1}
                    {closedOn(c.id) ? " \u2715" : ""}
                  </button>
                ))}
              </div>
            ) : null}

            {naming !== null ? (
              <div className="map-keys">
                <input aria-label="Name of this route" value={naming} maxLength={40} onChange={(e) => setNaming(e.target.value)} />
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
                    <span className="fine">Saved. Pull the route to make a spare.</span>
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
            <p className="map-warn">Signs are roads beside your route, unless a part is red. Not every bridge or closure is on this map. The road sign decides.</p>
          </div>
        </div>
      )}
    </div>
  );
}
