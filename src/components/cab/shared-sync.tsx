import { locale } from "@/i18n/lang";
import { useCallback, useEffect, useRef, useState } from "react";
import { pad } from "@/components/cab/keypad";
import { sharedId, type SharedChange, type SharedList } from "@/lib/cab/shared";

/**
 * Shared trailer list, kept on the website (Cloudflare) for every driver with the team code.
 * The phone keeps its own copy, so it works offline; changes wait in a queue until the next sync.
 * Every change to the local list (Send with a new trailer, Settings, Import) is uploaded by itself.
 */

type Spec = { feet: number; inches: number };
type Specs = Record<string, Spec>;

type Store = {
  code: string;
  name: string;
  /** What the server had at the last sync, plus our queued changes. Local edits are compared to this. */
  mirror: Specs | null;
  queue: SharedChange[];
  meta: SharedList;
  lastOk: number;
};

const KEY = "cab-shared-v1";
const EMPTY: Store = { code: "", name: "", mirror: null, queue: [], meta: {}, lastOk: 0 };
/** A row we know that the server lacks or has older: a lagging copy for up to a minute or so, after this long a lost write. */
const LOST_MS = 3 * 60 * 1000;
const EVERY_MS = 5 * 60 * 1000;

export type SyncState = "off" | "idle" | "syncing" | "ok" | "offline" | "bad-code" | "not-set-up" | "error";

function load(): Store {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return EMPTY;
    const p = JSON.parse(raw) as Partial<Store>;
    return {
      code: typeof p.code === "string" ? p.code : "",
      name: typeof p.name === "string" ? p.name : "",
      mirror: p.mirror && typeof p.mirror === "object" ? (p.mirror as Specs) : null,
      queue: Array.isArray(p.queue) ? p.queue : [],
      meta: p.meta && typeof p.meta === "object" ? (p.meta as SharedList) : {},
      lastOk: Number(p.lastOk) || 0,
    };
  } catch {
    return EMPTY;
  }
}

function same(a: Spec | undefined, b: Spec | undefined) {
  return !!a && !!b && a.feet === b.feet && a.inches === b.inches;
}

/** New and changed trailers. A missing one is never read as a delete: deletes come only from the Delete button (remove). */
function diff(local: Specs, base: Specs): SharedChange[] {
  const out: SharedChange[] = [];
  for (const [id, s] of Object.entries(local)) if (!same(s, base[id])) out.push({ id, feet: s.feet, inches: s.inches });
  return out;
}

function withQueue(base: Specs, queue: SharedChange[]): Specs {
  const out = { ...base };
  for (const c of queue) {
    if (c.del) delete out[c.id];
    else if (c.feet != null && c.inches != null) out[c.id] = { feet: c.feet, inches: c.inches };
  }
  return out;
}

/** Never go back to an older row than the one this phone already had. Lost rows are queued to be sent again. */
function newest(server: SharedList, had: SharedList, queue: SharedChange[]): { list: SharedList; lost: SharedChange[] } {
  const list = { ...server };
  const lost: SharedChange[] = [];
  for (const [id, row] of Object.entries(had)) {
    const at = server[id]?.at ?? 0;
    if (at >= row.at) continue;
    list[id] = row;
    if (Date.now() - row.at < LOST_MS || queue.some((c) => c.id === id)) continue;
    lost.push(row.del ? { id, del: true, base: at } : { id, feet: row.feet, inches: row.inches, base: at });
  }
  return { list, lost };
}

function liveRows(list: SharedList): Specs {
  const out: Specs = {};
  for (const [id, r] of Object.entries(list)) if (!r.del) out[id] = { feet: r.feet, inches: r.inches };
  return out;
}

export function useSharedTrailers(opts: {
  ready: boolean;
  trailers: Specs;
  draftId: string;
  setTrailers: (next: Specs) => void;
}) {
  const { ready, trailers, draftId, setTrailers } = opts;
  const store = useRef<Store>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [state, setState] = useState<SyncState>("off");
  const [view, setView] = useState({ code: "", name: "", queued: 0, lastOk: 0, meta: {} as SharedList });
  /** Trailers where another driver's newer height was kept instead of ours. */
  const [conflicts, setConflicts] = useState<string[]>([]);
  const busy = useRef(false);
  const again = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const setTrailersRef = useRef(setTrailers);
  setTrailersRef.current = setTrailers;
  const trailersRef = useRef(trailers);
  trailersRef.current = trailers;

  const save = useCallback(() => {
    const s = store.current;
    localStorage.setItem(KEY, JSON.stringify(s));
    setView({ code: s.code, name: s.name, queued: s.queue.length, lastOk: s.lastOk, meta: s.meta });
  }, []);

  useEffect(() => {
    store.current = load();
    setLoaded(true);
    setState(store.current.code ? "idle" : "off");
    save();
  }, [save]);

  const sync = useCallback(async () => {
    const s = store.current;
    const code = s.code;
    if (!code) return;
    if (busy.current) {
      again.current = true;
      return;
    }
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      setState("offline");
      return;
    }
    busy.current = true;
    setState("syncing");
    const sent = s.queue.slice();
    try {
      const res = await fetch("/api/trailers", {
        method: sent.length ? "POST" : "GET",
        headers: { "Content-Type": "application/json", "X-Team-Code": code },
        body: sent.length ? JSON.stringify({ name: s.name, changes: sent }) : undefined,
        signal: AbortSignal.timeout(15000),
      });
      if (res.status === 401) {
        setState("bad-code");
        return;
      }
      if (res.status === 503) {
        const e = (await res.json().catch(() => ({}))) as { error?: string };
        setState(e.error === "no-team-code" ? "not-set-up" : "error");
        return;
      }
      if (!res.ok) throw new Error(String(res.status));
      const answer = (await res.json()) as { list: SharedList; conflicts?: string[] };
      const cur = store.current;
      if (cur.code !== code) return; // left, or joined another list, while this ran
      const refused = answer.conflicts ?? [];
      // Changes made while this request ran stay queued for the next round, now based on what the server just stored.
      const sentIds = new Set(sent.map((c) => c.id));
      cur.queue = cur.queue
        .filter((c) => !sent.includes(c))
        .map((c) => (sentIds.has(c.id) && !refused.includes(c.id) ? { ...c, base: answer.list[c.id]?.at ?? 0 } : c));
      if (cur.queue.length) again.current = true;
      if (refused.length) setConflicts((l) => [...new Set([...l, ...refused])]);
      const { list, lost } = newest(answer.list, cur.meta, cur.queue);
      cur.queue.push(...lost); // goes up with the next regular sync
      const live = liveRows(list);
      if (!cur.mirror) {
        // First sync after joining: the shared list wins where both have a trailer;
        // trailers only this phone knows are uploaded.
        for (const [id, spec] of Object.entries(trailersRef.current)) {
          if (!live[id]) cur.queue.push({ id, feet: spec.feet, inches: spec.inches, base: 0 });
        }
        if (cur.queue.length) again.current = true;
      }
      const next = withQueue(live, cur.queue);
      cur.mirror = next;
      cur.meta = list;
      cur.lastOk = Date.now();
      save();
      setTrailersRef.current(next);
      setState("ok");
    } catch {
      setState(navigator.onLine === false ? "offline" : "error");
    } finally {
      busy.current = false;
      if (again.current) {
        again.current = false;
        void sync();
      }
    }
  }, [save]);

  const soon = useCallback(
    (ms: number) => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void sync(), ms);
    },
    [sync],
  );

  // Local list changed: queue the difference and upload shortly (taps on the height chips come in bursts).
  useEffect(() => {
    if (!ready || !loaded) return;
    const s = store.current;
    if (!s.code || !s.mirror) return; // not joined, or the first sync after joining has not run yet
    const changes = diff(trailers, s.mirror).map((c) => ({ ...c, base: s.meta[c.id]?.at ?? 0 }));
    if (!changes.length) return;
    const ids = new Set(changes.map((c) => c.id));
    s.queue = [...s.queue.filter((c) => !ids.has(c.id)), ...changes];
    s.mirror = { ...s.mirror, ...trailers };
    save();
    setConflicts((l) => l.filter((id) => !ids.has(id)));
    soon(1500);
  }, [trailers, ready, loaded, save, soon, view.code]);

  /** The Delete button: the only way a trailer leaves the shared list. */
  const remove = useCallback(
    (id: string) => {
      const s = store.current;
      if (!s.code) return;
      s.queue = [...s.queue.filter((c) => c.id !== id), { id, del: true, base: s.meta[id]?.at ?? 0 }];
      if (s.mirror) {
        s.mirror = { ...s.mirror };
        delete s.mirror[id];
      }
      save();
      soon(1500);
    },
    [save, soon],
  );

  /** Ask the server now for one trailer this phone does not know. Null when it is not there, or no answer in 3 s. */
  const lookup = useCallback(async (id: string): Promise<Spec | null> => {
    const s = store.current;
    if (!s.code) return null;
    try {
      const res = await fetch("/api/trailers", { headers: { "X-Team-Code": s.code }, signal: AbortSignal.timeout(3000) });
      if (!res.ok) return null;
      const row = ((await res.json()) as { list: SharedList }).list[id];
      if (!row || row.del || store.current !== s) return null;
      const spec = { feet: row.feet, inches: row.inches };
      s.meta = { ...s.meta, [id]: row };
      if (s.mirror) s.mirror = { ...s.mirror, [id]: spec };
      save();
      setTrailersRef.current({ ...trailersRef.current, [id]: spec });
      return spec;
    } catch {
      return null;
    }
  }, [save]);

  // A trailer ID typed on the Height page that this phone does not know: ask the shared list.
  useEffect(() => {
    if (!ready || !loaded || !store.current.code || !draftId || trailers[draftId]) return;
    soon(800);
  }, [draftId, ready, loaded, trailers, soon]);

  // On start, when the app comes back to the front, when the net returns, and every five minutes.
  useEffect(() => {
    if (!ready || !loaded) return;
    void sync();
    const onShow = () => {
      if (document.visibilityState === "visible") void sync();
    };
    const onOnline = () => void sync();
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("online", onOnline);
    const id = window.setInterval(() => void sync(), EVERY_MS);
    return () => {
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("online", onOnline);
      window.clearInterval(id);
    };
  }, [ready, loaded, sync, view.code]);

  const join = useCallback(
    (code: string, name: string) => {
      const s = store.current;
      const c = code.trim();
      const changed = c !== s.code;
      s.code = c;
      s.name = name.trim().slice(0, 24);
      // New code: the next sync merges this phone's list with the shared one (see sync).
      if (changed) {
        s.mirror = null;
        s.queue = [];
        s.meta = {};
        setConflicts([]);
      }
      save();
      setState(c ? "idle" : "off");
    },
    [save],
  );

  const leave = useCallback(() => {
    store.current = { ...EMPTY };
    save();
    setState("off");
  }, [save]);

  return { state, view, conflicts, join, leave, remove, lookup, syncNow: sync };
}

export type SharedSync = ReturnType<typeof useSharedTrailers>;

function ago(ms: number) {
  if (!ms) return "never";
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const d = new Date(ms);
  return `${d.toLocaleDateString(locale(), { day: "numeric", month: "short" })} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const STATE_TEXT: Record<SyncState, string> = {
  off: "Not shared. This list is on this phone only.",
  idle: "Shared list on.",
  syncing: "Syncing\u2026",
  ok: "Shared list up to date.",
  offline: "No internet. Changes wait on the phone and go up later.",
  "bad-code": "Wrong team code. Check it with the person who gave you the panel.",
  "not-set-up": "The team code is not set on the website yet.",
  error: "Could not reach the shared list. It will try again.",
};

/** Settings block, shown under "Trailer list". */
export function SharedPanel({ sync }: { sync: SharedSync }) {
  const { state, view, conflicts, join, leave, syncNow } = sync;
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const on = !!view.code;

  useEffect(() => {
    setCode(view.code);
    setName(view.name);
  }, [view.code, view.name]);

  const warn = state === "bad-code" || state === "not-set-up" || state === "error" || state === "offline";

  return (
    <div className="shared-box">
      <p className="fine">
        Shared list: same team code, same trailers.
      </p>
      <div className="field">
        <label htmlFor="team-code">Team code</label>
        <input
          {...pad("text")}
          id="team-code"
          value={code}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          maxLength={40}
          placeholder="Ask the panel owner"
          onChange={(e) => setCode(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="driver-name">Your name (shown next to your changes)</label>
        <input {...pad("text")} id="driver-name" value={name} maxLength={24} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="Name" onChange={(e) => setName(e.target.value)} />
      </div>
      <div className="status-line">
        <button type="button" className="solid" disabled={!code.trim()} onClick={() => join(code, name)}>
          {on ? "Save" : "Join shared list"}
        </button>
        {on ? (
          <>
            <button type="button" className="ghost" onClick={() => void syncNow()}>
              Sync now
            </button>
            <button type="button" className="ghost" onClick={leave}>
              Leave
            </button>
          </>
        ) : null}
      </div>
      <p className={warn ? "link-msg warn" : "link-msg"}>
        {STATE_TEXT[state]}
        {on ? ` Last sync: ${ago(view.lastOk)}.` : ""}
        {on && view.queued ? ` ${view.queued} change(s) waiting.` : ""}
      </p>
      {on && conflicts.length ? (
        <p className="link-msg warn">Another driver changed {conflicts.join(", ")} before you. Their height was kept, yours was not saved. Check it below.</p>
      ) : null}
    </div>
  );
}

/** "Changed by Anna, 3 min ago" under a trailer row. */
export function SharedMeta({ sync, id }: { sync: SharedSync; id: string }) {
  const row = sync.view.meta[sharedId(id)];
  if (!sync.view.code || !row || row.del) return null;
  return (
    <p className="fine shared-meta">
      Changed by {row.by}, {ago(row.at)}
    </p>
  );
}
