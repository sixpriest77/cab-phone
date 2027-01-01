import { useState } from "react";
import { TimeField, pad } from "@/components/cab/keypad";
import {
  type Break,
  type CardShift,
  type Drove,
  HOUR,
  type Line,
  type LineKind,
  type Log,
  MIN,
  type SentHeight,
  type Shift,
  type Act,
  type ActKind,
  type UnitUse,
  actsOf,
  byCard,
  cardFor,
  clock,
  dayDriveMax,
  driving,
  dropShift,
  endShift,
  followUnit,
  miles,
  nearClock,
  newLine,
  nextClock,
  pairBreaks,
  problem,
  putLine,
  putShift,
  putUnit,
  readDrive,
  restAfter,
  ruling,
  sendsIn,
  showReg,
  span,
  tidyReg,
  tidyUses,
  typedOnly,
  unitOf,
  worked,
} from "@/lib/cab/shift-log";
import { DriveInput, DriveKind, Fact, Sure, wholeShift } from "@/components/cab/time-parts";

type Change = (change: (log: Log) => Log) => void;
/** What a line on the page can be. "sent": a height that went out with Send. */
type Kind = LineKind | "break" | "unit" | "start" | "end" | "plan" | "sent";
/** The line being written: its kind and which one it is. */
type Edit = { kind: Kind; key: string };

const LABEL: Record<Kind, string> = { drive: "Drive", work: "Work", break: "Break", wait: "Waiting", trailer: "Trailer", note: "Note", unit: "Unit", start: "Start", end: "End", plan: "Planned end", sent: "Trailer" };
const minutes = (ms: number) => `${Math.floor(ms / MIN)} min`;
/** Written by hand and read by the card, the same moment can differ by a few minutes. */
const NEAR = 5 * MIN;

/** One page of the log: a shift, line by line, with the driver card beside it. */
export function ShiftPage({ log, change, now, s, writing, onWrite }: { log: Log; change: Change; now: number; s: Shift; writing: boolean; onWrite: (on: boolean) => void }) {
  const [edit, setEdit] = useState<Edit | null>(null);
  const [note, setNote] = useState(s.note);
  const card = cardFor(log, s, now);
  /** The card's times count; the typed ones stand faint beside them. */
  const over = ruling(log, s) !== null;
  const e = byCard(log, s);
  const drive = driving(e, now);
  const typedDrive = driving(s, now).total;
  const rest = restAfter(log, e);
  const close = () => {
    setEdit(null);
    onWrite(false);
  };
  const keep = (next: Shift): string => {
    // A stretch of availability that a break now covers would be left out twice.
    const poa = s.poa?.filter(([a, b]) => !next.breaks.some((x) => x.from < b && (x.to ?? Infinity) > a));
    const fixed = { ...next, poa };
    const wrong = problem(log, fixed, now);
    if (wrong) return wrong;
    change((l) => followUnit(putShift(l, fixed), fixed));
    close();
    return "";
  };
  const drove = (t: number) => {
    const part = drive.parts.find((x) => x.at === t);
    return part && drive.total !== null ? `drove ${span(part.ms)}` : "";
  };

  /* what the card says about each line */
  const pairs = pairBreaks(s, card);
  const acts = card ? actsOf(card) : [];
  const lines = pairActs(s, acts);
  /** The card's truck beside a unit line. */
  const beside = (u: UnitUse) => card?.units?.filter((x) => x.at <= u.at + NEAR).pop() ?? card?.units?.[0];
  const shown = (s.units ?? []).map(beside);
  const cell = (mine: number, theirs: number | undefined, ok = false) => (theirs === undefined ? undefined : { text: clock(theirs), off: !ok && Math.abs(mine - theirs) > NEAR });

  type Row = { t: number; edit?: Edit; text: string; words?: string; quiet?: string; card?: { text: string; off: boolean }; only?: boolean; act?: ActKind; long?: number; /** The time is the card's. */ read?: boolean; /** The typed time, where it is another one. */ typed?: string };
  const first: Row = { t: s.start, edit: { kind: "start", key: "" }, text: "Start", words: s.startText, card: cell(s.start, card?.start) };
  const rows: Row[] = [
    first,
    ...(s.units ?? []).map((u): Row => {
      const theirs = beside(u)?.reg;
      return { t: u.at, edit: { kind: "unit", key: String(u.at) }, text: `Unit ${showReg(u.reg)}`, words: u.text, card: theirs ? { text: theirs === u.reg ? "\u2713" : showReg(theirs), off: theirs !== u.reg } : undefined };
    }),
    ...(card?.units ?? [])
      .filter((u) => !shown.includes(u) && u.at < (s.end ?? now) && (!s.units || unitAt(s.units, u.at + NEAR) !== u.reg))
      .map((u): Row => ({ t: Math.max(u.at, s.start), text: `Unit ${showReg(u.reg)}`, words: "card", card: { text: clock(u.at), off: !!s.units }, only: true })),
    ...(s.lines ?? []).map((l): Row => {
      const a = lines.get(l);
      return { t: l.at, edit: { kind: l.what, key: l.id }, text: LABEL[l.what], words: l.text, quiet: a && span(a.to - a.from), card: a && cell(l.at, a.from) };
    }),
    ...acts
      .filter((a) => ![...lines.values()].includes(a) && !card?.breaks.some((b) => b.from === a.from) && a.from < (s.end ?? now))
      .map((a): Row => ({ t: Math.max(a.from, s.start), text: NAMES[a.kind], act: a.kind, long: a.to - a.from, card: { text: clock(a.from), off: false }, only: true })),
    ...s.breaks.map((b, i): Row => {
      const len = (b.to ?? Math.max(now, b.from)) - b.from;
      const c = pairs.get(b);
      const both = c && cell(b.from, c.from);
      const lenOff = !!c && b.to !== null && Math.abs((c.to as number) - c.from - len) > NEAR;
      return {
        t: b.from,
        edit: { kind: "break", key: String(i) },
        text: b.to === null ? "Break, running" : `Break ${minutes(len)}`,
        words: b.text,
        quiet: b.to !== null && len < 15 * MIN ? "under 15" : drove(b.from),
        card: both ? { text: lenOff ? `${both.text} ${minutes((c.to as number) - c.from)}` : both.text, off: both.off || lenOff } : card && b.to !== null && len >= 15 * MIN ? { text: "none", off: true } : undefined,
      };
    }),
    ...(card?.breaks ?? [])
      .filter((c) => ![...pairs.values()].includes(c) && c.from < (s.end ?? now))
      .map((c): Row => ({ t: c.from, text: "Break", words: "only on the card", act: 0, long: (c.to as number) - c.from, card: { text: clock(c.from), off: true }, only: true })),
    ...sendsIn(log, s, now, card).map((x): Row => ({ t: x.at, edit: { kind: "sent", key: String(x.at) }, ...sentText(x), quiet: "sent" })),
  ].sort((a, b) => a.t - b.t || Number(b.edit?.kind === "start") - Number(a.edit?.kind === "start"));
  /** The same page with the card in front: its lines, and the typed time only where it says something else. */
  const other = (mine: number, theirs: number) => (clock(mine) === clock(theirs) ? undefined : clock(mine));
  const cardRows = (c: CardShift): Row[] => {
    const alone = typedOnly(s, c);
    const known = new Map([...pairs].map(([mine, theirs]) => [theirs, mine]));
    const written = new Map([...lines].map(([l, a]) => [a, l]));
    const shownActs: Act[] = acts.length ? acts : c.breaks.map((b) => ({ from: b.from, to: b.to as number, kind: 0 as const }));
    const read = c.end as number;
    return [
      { t: c.start, text: "Start", words: s.startText, read: true, typed: other(s.start, c.start) },
      ...rows.filter((r) => r.edit && ["unit", "note", "trailer", "sent"].includes(r.edit.kind)),
      ...(c.units ?? []).filter((u) => !shown.includes(u) && (!s.units || unitAt(s.units, u.at + NEAR) !== u.reg)).map((u): Row => ({ t: u.at, text: `Unit ${showReg(u.reg)}`, words: "card", read: true })),
      ...shownActs.map((a): Row => {
        const theirs = a.kind === 0 ? c.breaks.find((b) => b.from === a.from) : undefined;
        const b = theirs && known.get(theirs);
        const l = written.get(a);
        const len = b && Math.floor(((b.to as number) - b.from) / MIN);
        const typed = b ? [other(b.from, a.from), len !== Math.floor((a.to - a.from) / MIN) ? `${len} min` : ""].filter(Boolean).join(" ") : l && other(l.at, a.from);
        return { t: a.from, text: NAMES[a.kind], words: b?.text ?? l?.text, act: a.kind, long: a.to - a.from, read: true, typed: typed || undefined };
      }),
      // Not on the card: kept, and marked as long as the card was in.
      ...(s.lines ?? [])
        .filter((l) => l.what in ACT_OF && !lines.has(l))
        .map((l): Row => ({ t: l.at, edit: { kind: l.what, key: l.id }, text: LABEL[l.what], words: l.text, card: l.at < read ? { text: "not on card", off: true } : undefined })),
      ...alone.map((b): Row => ({ t: b.from, edit: { kind: "break", key: String(s.breaks.indexOf(b)) }, text: `Break ${minutes((b.to as number) - b.from)}`, words: b.text, card: b.from < read ? { text: "not on card", off: true } : undefined })),
    ].sort((a, b) => a.t - b.t || Number(b.text === "Start") - Number(a.text === "Start"));
  };
  if (over && card) {
    const own = e.end !== card.end;
    const end: Row = { t: e.end as number, text: "End", words: s.endText, ...(own ? { edit: { kind: "end", key: "" } } : { read: true, typed: other(s.end as number, card.end as number) }) };
    rows.splice(0, rows.length, ...cardRows(card), end);
  } else if (s.end !== null)
    rows.push({
      t: s.end,
      edit: { kind: "end", key: "" },
      text: "End",
      words: s.endText,
      quiet: drove(s.end),
      card: cell(s.end, card?.end as number | undefined, !!card?.waits && s.end >= (card.end as number)),
    });
  else rows.push({ t: s.plan ?? NaN, edit: { kind: "plan", key: "" }, text: "Planned end" });

  const cardDrove = card?.drove?.ms;
  return (
    <>
      {s.end !== null ? (
        <div className="facts">
          <Fact label="Worked" value={span(worked(e, now))} />
          <Fact label="Driven" value={drive.total === null ? "--" : `${span(drive.total)}${drive.gap ? "+" : ""}`} hot={dayDriveMax(log, e, now).hot} />
          {card?.km !== undefined ? <Fact label="Miles, card" value={milesText(card)} /> : <Fact label="Length" value={span((e.end as number) - e.start)} />}
        </div>
      ) : null}
      {card ? <ActSums c={card} /> : null}
      {card ? (
        <div className="line heads">
          <span className={over ? "card" : ""}>{over ? "Card" : "My log"}</span>
          <i className={over ? "" : "card"}>{over ? "Typed" : "Card"}</i>
        </div>
      ) : null}
      <div className="lines">
        {rows.map((r) =>
          edit && r.edit && edit.kind === r.edit.kind && edit.key === r.edit.key ? (
            <LineForm key="edit" log={log} change={change} now={now} s={s} edit={edit} keep={keep} onClose={close} />
          ) : (
            <button key={r.edit ? `${r.edit.kind}${r.edit.key}` : `card${r.text}${r.t}`} type="button" className={`line${r.act === undefined ? "" : " act"}${r.read ? " from-card" : ""}`} disabled={!r.edit} onClick={() => (onWrite(false), setEdit(r.edit ?? null))}>
              <b>{r.only ? "" : Number.isNaN(r.t) ? "--:--" : clock(r.t)}</b>
              {r.act === undefined ? null : <Sign kind={r.act} />}
              <span>
                {r.text}
                {r.words ? <small translate={OWN_WORDS.has(r.words) ? undefined : "no"}>{r.words}</small> : null}
              </span>
              {r.quiet ? <i>{r.quiet}</i> : null}
              {r.act === undefined ? null : <i className={`long act-${r.act}`}>{span(r.long ?? 0)}</i>}
              {r.card ? <i className={r.card.off ? "card amiss" : "card"}>{r.card.text}</i> : r.typed ? <i className="typed">{r.typed}</i> : r.edit ? <em aria-hidden="true">{"\u270e"}</em> : null}
            </button>
          ),
        )}
        {over && typedDrive !== null && drive.total !== null ? (
          <div className="line from-card">
            <span>Driven</span>
            <b>{span(drive.total)}</b>
            <i className="typed">{span(typedDrive)}</i>
          </div>
        ) : null}
        {!over && card && cardDrove !== undefined ? (
          <div className="line">
            <span>Driven</span>
            <b>{drive.total === null ? "--" : span(drive.total)}</b>
            <i className={drive.total !== null && s.end !== null && !drive.gap && Math.abs(drive.total - cardDrove) > NEAR ? "card amiss" : "card"}>{span(cardDrove)}</i>
          </div>
        ) : null}
        {writing ? <LineForm key="new" log={log} change={change} now={now} s={s} edit={null} keep={keep} onClose={close} /> : null}
      </div>
      {card?.waits && s.end !== null ? <p className="fine">{over ? "The end is yours until the next card file has the real one." : "The card's end can still change: the rest is typed into the tacho at the next start."}</p> : null}
      {rest !== null && rest < 99 * HOUR ? <p className={rest < 9 * HOUR ? "link-msg warn" : "fine"}>Rest after: {span(rest)}</p> : null}
      {e.poa?.length ? <p className="fine">Availability {span(e.poa.reduce((sum, [a, b]) => sum + b - a, 0))}, not counted as work.</p> : null}
      {s.note || s.end !== null ? (
        <textarea
          {...pad("text")}
          className="note"
          rows={2}
          maxLength={300}
          placeholder="Note for the shift"
          aria-label="Note"
          value={note}
          onChange={(e) => {
            const text = e.target.value;
            setNote(text);
            change((l) => ({ ...l, shifts: l.shifts.map((x) => (x.id === s.id ? { ...x, note: text } : x)) }));
          }}
        />
      ) : null}
      {s.end !== null && !writing ? (
        <div className="time-buttons small">
          <button type="button" className="solid" onClick={() => (setEdit(null), onWrite(true))}>
            Write a line
          </button>
          {over || s.mine ? (
            <button type="button" className="ghost" onClick={() => (close(), change((l) => putShift(l, { ...s, mine: over ? true : undefined })))}>
              {over ? "Use my times" : "Use the card's times"}
            </button>
          ) : null}
          <Sure label="Delete shift" ask="Tap again: delete" className="ghost" onYes={() => change((l) => dropShift(l, s.id))} />
        </div>
      ) : null}
    </>
  );
}

const milesText = (c: CardShift) => `${c.about ? "~" : ""}${miles(c.km ?? 0)}`;

function unitAt(uses: UnitUse[], t: number): string | null {
  let reg = uses[0]?.reg ?? null;
  for (const u of uses) if (u.at <= t) reg = u.reg;
  return reg;
}

const sentText = (x: SentHeight) => ({ text: x.trailer ? `Trailer ${x.trailer}` : "No trailer", words: `${x.feet}'${x.inches}"` });
/** Ours among the words beside a line; the rest is what the driver wrote, never translated. */
const OWN_WORDS = new Set<string | undefined>(["card", "only on the card"]);
const NAMES = ["Break", "Availability", "Other work", "Drive", "Not recorded"];
/** The signs the tacho uses. */
const SIGNS = [
  "M3 4v12M3 13h14v3M17 13v-2.500q0-2-2-2H8V13M4.300 9.500a1.300 1.300 0 1 0 2.600 0a1.300 1.300 0 1 0-2.600 0",
  "M3 3h14v14H3zM3 17 17 3",
  "M4 16 14 6M11.500 3.500l5 5M16 16 6 6M8.500 3.500l-5 5",
  "M2.500 10a7.500 7.500 0 1 0 15 0a7.500 7.500 0 1 0-15 0M8.400 10a1.600 1.600 0 1 0 3.200 0a1.600 1.600 0 1 0-3.200 0M2.800 9h5.600M11.600 9h5.600M10 11.600v5.600",
  "M7 7.500a3 3 0 1 1 4.500 2.600q-1.500 1-1.500 2.400M10 15.500v.500",
];

function Sign({ kind }: { kind: ActKind }) {
  return (
    <svg className={`sign act-${kind}`} viewBox="0 0 20 20" aria-hidden="true">
      <path d={SIGNS[kind]} />
    </svg>
  );
}

/** How much of each the card has in this shift. */
function ActSums({ c }: { c: CardShift }) {
  const acts = actsOf(c);
  if (!acts.length) return null;
  return (
    <div className="facts acts">
      {([3, 2, 1, 0] as const).map((kind) => (
        <div key={kind} className="time-card" aria-label={NAMES[kind]}>
          <Sign kind={kind} />
          <b className={`act-${kind}`}>{span(acts.reduce((n, a) => n + (a.kind === kind ? a.to - a.from : 0), 0))}</b>
        </div>
      ))}
    </div>
  );
}

const ACT_OF: { [k in LineKind]?: ActKind } = { drive: 3, work: 2, wait: 1 };

/** Each drive, work or waiting line with the card's line of the same kind that starts nearest, half an hour away at most. */
function pairActs(s: Shift, acts: Act[]): Map<Line, Act> {
  const out = new Map<Line, Act>();
  const all = (s.lines ?? []).flatMap((l) => acts.filter((a) => a.kind === ACT_OF[l.what]).map((a) => ({ l, a, far: Math.abs(l.at - a.from) }))).sort((x, y) => x.far - y.far);
  for (const { l, a, far } of all) if (far <= HOUR / 2 && !out.has(l) && ![...out.values()].includes(a)) out.set(l, a);
  return out;
}

/** A shift that is only on the card. */
export function CardPage({ log, c, onWrite }: { log: Log; c: CardShift; onWrite: () => void }) {
  const acts = actsOf(c);
  const rows: { t: number; text: string; words?: string; sent?: boolean; act?: ActKind; long?: number }[] = [
    { t: c.start, text: "Start" },
    ...(c.units ?? []).map((u) => ({ t: u.at, text: `Unit ${showReg(u.reg)}` })),
    ...(acts.length ? acts : c.breaks.map((b) => ({ from: b.from, to: b.to as number, kind: 0 as const }))).map((a) => ({ t: a.from, text: NAMES[a.kind], act: a.kind, long: a.to - a.from })),
    { t: c.end as number, text: "End" },
    ...sendsIn(log, c, 0, c).map((x) => ({ t: x.at, ...sentText(x), sent: true })),
  ].sort((a, b) => a.t - b.t);
  return (
    <>
      <div className="facts">
        <Fact label="Worked" value={span(worked(c, 0))} />
        <Fact label="Driven" value={span(c.drove?.ms ?? 0)} />
        {c.km !== undefined ? <Fact label="Miles" value={milesText(c)} /> : <Fact label="Length" value={span((c.end as number) - c.start)} />}
      </div>
      <ActSums c={c} />
      <div className="lines">
        {rows.map((r, i) => (
          <div key={i} className={r.sent ? "line" : r.act === undefined ? "line from-card" : "line from-card act"}>
            <b>{clock(r.t)}</b>
            {r.act === undefined ? null : <Sign kind={r.act} />}
            <span>
              {r.text}
              {r.words ? <small translate={OWN_WORDS.has(r.words) ? undefined : "no"}>{r.words}</small> : null}
            </span>
            {r.sent ? <i>sent</i> : null}
            {r.act === undefined ? null : <i className={`long act-${r.act}`}>{span(r.long ?? 0)}</i>}
          </div>
        ))}
      </div>
      <p className="fine">From the driver card, read only. Nothing written by hand.{c.waits ? " The end can still change with the next file." : ""}</p>
      {acts.length ? null : <p className="fine">Open the card file again to see every line.</p>}
      {c.note ? <p className="fine">Note: <span translate="no">{c.note}</span></p> : null}
      <div className="time-buttons small">
        <button type="button" className="ghost" onClick={onWrite}>
          Write my own
        </button>
      </div>
    </>
  );
}

/* ---------- writing a line ---------- */

const NEW: Kind[] = ["drive", "work", "break", "wait", "trailer", "note", "unit"];

function shiftClock(hhmm: string, by: number): string {
  const m = /^(\d{2}):(\d{2})/.exec(hhmm);
  if (!m) return hhmm;
  const t = (Number(m[1]) * 60 + Number(m[2]) + by + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

/** The form opens where the line is, which can be below the edge of the screen. */
const intoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: "center" });

/** Writes a new line (`edit` null) or changes one. */
function LineForm({ log, change, now, s, edit, keep, onClose }: { log: Log; change: Change; now: number; s: Shift; edit: Edit | null; keep: (next: Shift) => string; onClose: () => void }) {
  const line = s.lines?.find((l) => l.id === edit?.key);
  const brk = edit?.kind === "break" ? s.breaks[Number(edit.key)] : undefined;
  const use = edit?.kind === "unit" ? s.units?.find((u) => String(u.at) === edit.key) : undefined;
  const sent = edit?.kind === "sent" ? log.sends.find((x) => String(x.at) === edit.key) : undefined;
  const old = edit?.kind === "start" ? s.start : edit?.kind === "end" ? s.end : edit?.kind === "plan" ? s.plan : (line?.at ?? brk?.from ?? use?.at ?? sent?.at ?? null);
  const reading: Drove | undefined = edit?.kind === "end" ? s.drove : brk?.drove;

  const [kind, setKind] = useState<Kind | null>(edit?.kind ?? null);
  const [time, setTime] = useState(old !== null ? clock(old) : edit || s.end !== null ? "" : clock(now));
  const [until, setUntil] = useState(brk?.to ? clock(brk.to) : "");
  const [text, setText] = useState(line?.text ?? brk?.text ?? use?.text ?? (edit?.kind === "start" ? s.startText : edit?.kind === "end" ? s.endText : "") ?? "");
  const [reg, setReg] = useState(use ? showReg(use.reg) : "");
  const [drove, setDrove] = useState(reading ? span(reading.ms) : "");
  const [whole, setWhole] = useState(reading ? reading.whole : wholeShift());
  const [msg, setMsg] = useState("");
  const typing = <T,>(set: (v: T) => void) => (v: T) => (setMsg(""), set(v));

  const readsTacho = kind === "break" || (kind === "end" && s.end !== null) || (kind === "end" && !edit);
  const swaps = line && ["drive", "work", "wait"].includes(line.what);

  function save(): string {
    if (!kind) return "Choose what it is.";
    // Unchanged text keeps its exact moment. A start can move both ways, everything else lies after it.
    const at = old !== null && clock(old) === time ? old : kind === "start" ? nearClock(s.start, time) : sent ? nearClock(sent.at, time) : nextClock(kind === "end" || kind === "plan" ? s.start + MIN : s.start, time);
    if (at === null) return "Set the time.";
    const words = text.trim();
    const ms = readsTacho && drove ? readDrive(drove) : undefined;
    if (ms === null) return "Type the driving like 3:50.";
    const read = ms === undefined ? undefined : { ms, whole };
    if (s.end === null && at > now + MIN && kind !== "plan") return "That is in the future.";
    switch (kind) {
      case "start": {
        const units = s.units?.map((u) => (u.at === s.start || u.at < at ? { ...u, at } : u));
        return keep({ ...s, start: at, startText: words || undefined, units: units && tidyUses(units) });
      }
      case "plan":
        return keep({ ...s, plan: at });
      case "end": {
        const next = s.end === null ? endShift({ ...s, breaks: s.breaks.filter((b) => b.from < at) }, at) : { ...s, end: at };
        return keep({ ...next, drove: read ?? (s.end === null ? s.drove : undefined), endText: words || undefined });
      }
      case "break": {
        // Left empty, it runs until the next drive, work or waiting line, or is still running.
        const after = s.lines?.find((l) => l.at > at && ["drive", "work", "wait"].includes(l.what))?.at ?? null;
        const to = until ? (brk?.to && clock(brk.to) === until ? brk.to : nextClock(at + MIN, until)) : after;
        if (to === null && (s.end !== null || s.breaks.some((b) => b !== brk && b.from > at))) return "Set when the break ended.";
        const next: Break = { from: at, to, ...(read ? { drove: read } : {}), ...(words ? { text: words } : {}) };
        // A line that began where the break ended moves with it.
        const lines = brk?.to && to !== null ? s.lines?.map((l) => (l.at === brk.to ? { ...l, at: to } : l)) : s.lines;
        return keep({ ...s, lines, breaks: [...s.breaks.filter((b) => b !== brk), next] });
      }
      case "unit": {
        const id = tidyReg(reg);
        if (!id) return "Type the registration.";
        const units = tidyUses([...(s.units ?? []).filter((u) => u !== use && u.at !== at), { at: use?.at === s.start || !s.units?.length ? s.start : at, reg: id, ...(words ? { text: words } : {}) }]);
        const wrong = keep({ ...s, units });
        if (!wrong) change((l) => (unitOf(l, id) ? l : putUnit(l, { reg: id, checked: null, due: null, temp: false })));
        return wrong;
      }
      case "sent":
        change((l) => ({ ...l, sends: l.sends.map((x) => (x === sent || x.at === sent?.at ? { ...x, at } : x)).sort((a, b) => a.at - b.at) }));
        onClose();
        return "";
      default:
        if ((kind === "note" || kind === "trailer") && !words) return kind === "note" ? "Write the note." : "Write the trailer number.";
        return keep(putLine(s, line ? { ...line, at, what: kind, text: words } : newLine(at, kind, words)));
    }
  }

  const remove: (() => void) | undefined = line
    ? () => keep({ ...s, lines: s.lines?.filter((l) => l !== line) })
    : brk
      ? () => keep({ ...s, breaks: s.breaks.filter((b) => b !== brk) })
      : use
        ? () => keep({ ...s, units: tidyUses((s.units ?? []).filter((u) => u !== use)) })
        : sent
          ? () => (change((l) => ({ ...l, sends: l.sends.filter((x) => x.at !== sent.at) })), onClose())
          : edit?.kind === "plan" && s.plan
            ? () => keep({ ...s, plan: null })
            : undefined;

  const kinds = edit ? (swaps ? (["drive", "work", "wait"] as Kind[]) : []) : [...NEW, ...(s.end === null ? (["end"] as Kind[]) : [])];
  return (
    <div className="edit-times line-form" ref={intoView}>
      <div className="line-time">
        <button type="button" className="ghost" aria-label="5 minutes earlier" disabled={!time} onClick={() => typing(setTime)(shiftClock(time, -5))}>
          {"\u22125"}
        </button>
        <TimeField label="Time" value={time} onChange={typing(setTime)} />
        <button type="button" className="ghost" aria-label="5 minutes later" disabled={!time} onClick={() => typing(setTime)(shiftClock(time, 5))}>
          +5
        </button>
      </div>
      {kinds.length ? (
        <div className="line-kinds">
          {kinds.map((k) => (
            <button key={k} type="button" className={k === kind ? "chip on" : "chip"} onClick={() => typing(setKind)(k)}>
              {k === "end" ? "End shift" : LABEL[k]}
            </button>
          ))}
        </div>
      ) : (
        <p className="line-what">{edit ? LABEL[edit.kind] : ""}</p>
      )}
      {kind === "break" ? (
        <label className="line-until">
          <span className="fine">Until (empty: still running)</span>
          <TimeField label="Break until" value={until} onChange={typing(setUntil)} />
        </label>
      ) : null}
      {kind === "unit" ? <input {...pad("text")} className="reg-input" aria-label="Registration" placeholder="Registration" autoCapitalize="characters" autoComplete="off" value={reg} onChange={(e) => typing(setReg)(e.target.value.toUpperCase())} /> : null}
      {readsTacho ? (
        <div className="drive-edit">
          <label>
            <span className="fine">Driving on the tacho</span>
            <DriveInput value={drove} onChange={typing(setDrove)} />
          </label>
          {drove ? <DriveKind whole={whole} onChange={setWhole} /> : null}
        </div>
      ) : null}
      {kind && kind !== "plan" && kind !== "sent" ? (
        <input
          key={kind === "trailer" ? "trailer" : "words"}
          {...pad(kind === "trailer" ? "num" : "text")}
          className="words"
          aria-label="Words"
          maxLength={200}
          autoComplete="off"
          placeholder={kind === "trailer" ? "Trailer number" : kind === "note" ? "Note" : "Add a few words"}
          value={text}
          onChange={(e) => typing(setText)(e.target.value)}
        />
      ) : null}
      {msg ? <p className="link-msg warn">{msg}</p> : null}
      <div className="time-inputs">
        <button type="button" className="ghost" onClick={onClose}>
          Cancel
        </button>
        {remove ? (
          <button type="button" className="ghost" onClick={remove}>
            Delete
          </button>
        ) : null}
        <button type="button" className="solid" onClick={() => setMsg(save())}>
          Save
        </button>
      </div>
    </div>
  );
}
