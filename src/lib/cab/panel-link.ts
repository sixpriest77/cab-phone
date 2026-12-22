/**
 * One message at a time to the panel. The panel answers every message with its state (a notify) after it has
 * redrawn, so the next message waits a little for that answer. A height waits for nothing: it goes out at once.
 * If the panel then reports another height, it is sent once more, quietly.
 */
export type Echo = { feet: number; inches: number; trailer: string };

type Job = { kind: string; body: string; accept?: (e: Echo) => boolean; done: (ok: boolean) => void; fail: (err: unknown) => void };

const CHUNK = 20;
/** A redraw takes 2 to 4 s; the answer comes after it. */
const ECHO_MS = 6_000;
/** Then ask what the panel shows (no redraw), before sending the height again. */
const ASK_MS = 4_000;
export const PING = '{"cmd":"ping"}';
/** A panel before 3.9 empties its buffer when more than 3800 bytes arrive without a complete message. */
const FLUSH_BYTES = 3820;

export class PanelLink {
  private jobs: Job[] = [];
  private running = false;
  private closed = false;
  /** The panel queues messages while it draws (3.9+). Older ones drop them, so there a height waits for the answer before it. */
  queues = true;
  private onEcho: ((e: Echo | null) => void) | null = null;

  constructor(private write: (chunk: Uint8Array<ArrayBuffer>) => Promise<void>) {}

  /** Resolves true when the message was written. Queue a message. A newer message of the same kind replaces one still waiting (that one resolves false). A height goes first. */
  send(kind: string, body: string, accept?: (e: Echo) => boolean): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    return new Promise<boolean>((done, fail) => {
      const job: Job = { kind, body, accept, done, fail };
      const at = this.jobs.findIndex((j) => j.kind === kind);
      if (at >= 0) this.jobs.splice(at, 1)[0].done(false);
      if (accept) this.jobs.unshift(job);
      else this.jobs.push(job);
      if (accept && this.queues) this.skip?.();
      void this.run();
    });
  }

  private skip: (() => void) | null = null;

  /** The panel reported its state. */
  echo(e: Echo) {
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
        try {
          job.done(await this.deliver(job));
        } catch (err) {
          job.fail(err);
        }
      }
    } finally {
      this.running = false;
    }
  }

  private async deliver(job: Job): Promise<boolean> {
    const { accept } = job;
    if (!accept) {
      await this.put(job.body);
      // A height already waiting goes straight after this message on a panel that queues.
      if (this.queues && this.jobs[0]?.accept) return !this.closed;
      if ((await this.answer(ECHO_MS)) === "none") await this.unstick();
      return !this.closed;
    }
    await this.put(job.body);
    if (this.closed) return false;
    job.done(true);
    if ((await this.answer(ECHO_MS, accept)) === "ok" || this.jobs[0]?.accept) return true;
    await this.put(PING);
    const got = await this.answer(ASK_MS, accept);
    if (this.jobs[0]?.accept) return true; // a newer height is waiting
    if (got === "none") await this.unstick();
    // Only when the panel says it shows something else: a missing answer is no reason to redraw.
    if (got === "other") await this.put(job.body);
    return true;
  }

  /** No answer at all: half a message may be stuck in an older panel's buffer. */
  private async unstick() {
    if (!this.queues) await this.put(" ".repeat(FLUSH_BYTES));
  }

  private async put(text: string) {
    const bytes = new TextEncoder().encode(text);
    for (let i = 0; i < bytes.length && !this.closed; i += CHUNK) await this.write(bytes.slice(i, i + CHUNK));
  }

  /** Wait for the panel's report. With accept, reports that do not match are passed over ("other" if there was one). */
  private answer(ms: number, accept?: (e: Echo) => boolean): Promise<"ok" | "other" | "none"> {
    if (this.closed) return Promise.resolve("none");
    return new Promise((resolve) => {
      let heard = false;
      const end = (r: "ok" | "other" | "none") => {
        clearTimeout(timer);
        this.onEcho = null;
        this.skip = null;
        resolve(r);
      };
      const timer = setTimeout(() => end(heard ? "other" : "none"), ms);
      this.skip = () => end("ok");
      this.onEcho = (e) => {
        if (!e) end("none");
        else if (!accept || accept(e)) end("ok");
        else heard = true;
      };
    });
  }
}
