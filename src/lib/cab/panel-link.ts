/**
 * One message at a time to the panel. The panel answers every message with its state (a notify) after it has
 * redrawn, so data (roads, weather, place) waits a little for that answer before the next message.
 * What the driver just tapped does not wait behind data: a height goes first and at once, then the page.
 * Of several pages tapped during a redraw only the last one is sent.
 * If the panel reports another height than the one sent, it is sent once more, quietly.
 */
export type Echo = { feet: number; inches: number; trailer: string };

type Job = {
  kind: string;
  body: string;
  /** Set for a height: does this report match it? */
  accept?: (e: Echo) => boolean;
  /** The height went out already; only ask whether the panel shows it. */
  check?: boolean;
  done: (ok: boolean) => void;
  fail: (err: unknown) => void;
};

/** The message that carries the page. */
export const PAGE_KIND = "state";
const CHECK_KIND = "height-check";
const rank = (j: Job) => (j.accept && !j.check ? 0 : j.kind === PAGE_KIND ? 1 : 2);

const CHUNK = 20;
/** A redraw takes 2 to 4 s; the answer comes after it. */
const ECHO_MS = 6_000;
/** Some phones never hear the panel. Then there is nothing to wait for: a short look after the first message,
 *  and only a gap between the others (the panel keeps up to 8 KB while it draws, 3.9+). */
const FIRST_MS = 1_500;
const GAP_MS = 300;
/** A page tapped during the redraw of the page before it waits this long at most. */
const PAGE_MS = 3_000;
/** Then ask what the panel shows (no redraw), before sending the height again. */
const ASK_MS = 4_000;
export const PING = '{"cmd":"ping"}';
/** A panel before 3.9 empties its buffer when more than 3800 bytes arrive without a complete message. */
const FLUSH_BYTES = 3820;

type Answer = "ok" | "other" | "none" | "skipped";

export class PanelLink {
  private jobs: Job[] = [];
  private running = false;
  private closed = false;
  /** The panel queues messages while it draws (3.9+). Older ones drop them, so there a height waits for the answer before it. */
  queues = true;
  private onEcho: ((e: Echo | null) => void) | null = null;

  constructor(private write: (chunk: Uint8Array<ArrayBuffer>) => Promise<void>) {}

  /** Resolves true when the message was written. A newer message of the same kind replaces one still waiting (that one resolves false). */
  send(kind: string, body: string, accept?: (e: Echo) => boolean): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    return new Promise<boolean>((done, fail) => {
      const job: Job = { kind, body, accept, done, fail };
      this.drop(kind);
      if (accept) this.drop(CHECK_KIND);
      this.add(job);
      const now = this.current;
      const waitsForPage = kind === PAGE_KIND && now?.kind === PAGE_KIND;
      if (this.queues && rank(job) < 2 && !waitsForPage) this.skip?.();
      void this.run();
    });
  }

  private drop(kind: string) {
    const at = this.jobs.findIndex((j) => j.kind === kind);
    if (at >= 0) this.jobs.splice(at, 1)[0].done(false);
  }

  private add(job: Job) {
    const at = this.jobs.findIndex((j) => rank(j) > rank(job));
    this.jobs.splice(at < 0 ? this.jobs.length : at, 0, job);
  }

  /** Something the driver tapped is waiting, and the panel can take it while it draws. */
  private urgent(than: Job) {
    const next = this.jobs[0];
    if (!next || !this.queues) return false;
    return rank(next) === 0 || (rank(next) === 1 && than.kind !== PAGE_KIND);
  }

  private current: Job | null = null;
  private skip: (() => void) | null = null;

  /** Do this link's answers reach the phone? Not known until the first one, and no longer after a missing one. */
  private heard = false;

  /** The last report since the message being written began: a quick answer can come before the write returns. */
  private early: Echo | null = null;

  /** The panel reported its state. */
  echo(e: Echo) {
    this.heard = true;
    this.early = e;
    this.onEcho?.(e);
  }

  close() {
    this.closed = true;
    for (const j of this.jobs.splice(0)) j.done(false);
    this.onEcho?.(null);
  }

  private async run() {
    if (this.running) return;
    this.running = true;
    try {
      for (let job = this.jobs.shift(); job; job = this.jobs.shift()) {
        this.current = job;
        try {
          job.done(await this.deliver(job));
        } catch (err) {
          job.fail(err);
        }
      }
    } finally {
      this.current = null;
      this.running = false;
    }
  }

  private async deliver(job: Job): Promise<boolean> {
    const { accept } = job;
    if (!accept) {
      await this.put(job.body);
      if (this.urgent(job)) return !this.closed;
      const quiet = job.body === PING ? FIRST_MS : GAP_MS;
      const got = await this.answer(job.kind === PAGE_KIND && this.queues ? PAGE_MS : this.heard ? ECHO_MS : quiet);
      if (got === "none") {
        this.heard = false;
        await this.unstick();
      }
      return !this.closed;
    }
    if (!job.check) {
      await this.put(job.body);
      if (this.closed) return false;
      job.done(true);
      // Without answers the height cannot be checked; the driver compares the two pictures.
      if (!this.heard) {
        await this.answer(GAP_MS);
        return true;
      }
      const first = this.urgent(job) ? "skipped" : await this.answer(ECHO_MS, accept);
      if (first === "ok" || this.closed) return true;
      // A page goes out first; the height is checked after it. A newer height makes the check pointless.
      if (first === "skipped") {
        if (!this.jobs.some((j) => rank(j) === 0)) this.add({ ...job, kind: CHECK_KIND, check: true, done: () => {}, fail: () => {} });
        return true;
      }
    }
    await this.put(PING);
    const got = await this.answer(ASK_MS, accept);
    if (this.jobs.some((j) => rank(j) === 0)) return true; // a newer height is waiting
    if (got === "skipped") {
      this.add({ ...job, kind: CHECK_KIND, check: true, done: () => {}, fail: () => {} });
      return true;
    }
    if (got === "none") {
      this.heard = false;
      await this.unstick();
    }
    // Only when the panel says it shows something else: a missing answer is no reason to redraw.
    if (got === "other") await this.put(job.body);
    return true;
  }

  /** No answer at all: half a message may be stuck in an older panel's buffer. */
  private async unstick() {
    if (!this.queues) await this.put(" ".repeat(FLUSH_BYTES));
  }

  private async put(text: string) {
    this.early = null;
    const bytes = new TextEncoder().encode(text);
    for (let i = 0; i < bytes.length && !this.closed; i += CHUNK) await this.write(bytes.slice(i, i + CHUNK));
  }

  /** Wait for the panel's report. With accept, reports that do not match are passed over ("other" if there was one). */
  private answer(ms: number, accept?: (e: Echo) => boolean): Promise<Answer> {
    if (this.closed) return Promise.resolve("none");
    if (this.early && (!accept || accept(this.early))) return Promise.resolve("ok");
    return new Promise((resolve) => {
      let heard = false;
      const end = (r: Answer) => {
        clearTimeout(timer);
        this.onEcho = null;
        this.skip = null;
        resolve(r);
      };
      const timer = setTimeout(() => end(heard ? "other" : "none"), ms);
      this.skip = () => end("skipped");
      this.onEcho = (e) => {
        if (!e) end("none");
        else if (!accept || accept(e)) end("ok");
        else heard = true;
      };
    });
  }
}
