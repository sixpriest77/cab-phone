/**
 * One message at a time to the panel. The panel answers every message with its state (a notify), after it has
 * redrawn; while it draws it drops what does not fit in its buffer. So the next message waits for that answer,
 * and a height counts as sent only when the panel reports the same height back.
 */
export type Echo = { feet: number; inches: number; trailer: string };

type Job = { kind: string; body: string; accept?: (e: Echo) => boolean; done: (ok: boolean) => void; fail: (err: unknown) => void };

const CHUNK = 20;
/** A redraw takes 2 to 4 s and one more can be in front of it. */
const ECHO_MS = 10_000;
/** After an answer that is not the expected one (a button press, an earlier message), wait this much longer. */
const MISMATCH_MS = 6_000;
/** The panel empties its buffer when more than 3800 bytes arrive without a complete message. */
const FLUSH_BYTES = 3820;

export class PanelLink {
  private jobs: Job[] = [];
  private running = false;
  private closed = false;
  private onEcho: ((e: Echo | null) => void) | null = null;

  constructor(private write: (chunk: Uint8Array<ArrayBuffer>) => Promise<void>) {}

  /** Queue a message. A newer message of the same kind replaces one still waiting (that one resolves false). A height goes first. */
  send(kind: string, body: string, accept?: (e: Echo) => boolean): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    return new Promise<boolean>((done, fail) => {
      const job: Job = { kind, body, accept, done, fail };
      const at = this.jobs.findIndex((j) => j.kind === kind);
      if (at >= 0) this.jobs.splice(at, 1)[0].done(false);
      if (accept) this.jobs.unshift(job);
      else this.jobs.push(job);
      void this.run();
    });
  }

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
    const tries = job.accept ? 2 : 1;
    for (let i = 0; i < tries && !this.closed; i++) {
      await this.put(job.body);
      const got = await this.answer(job.accept);
      if (got === "ok") return true;
      if (got === "none" && !this.closed) await this.put(" ".repeat(FLUSH_BYTES));
    }
    // An ordinary message was written; only a height needs the panel's word for it.
    return !job.accept && !this.closed;
  }

  private async put(text: string) {
    const bytes = new TextEncoder().encode(text);
    for (let i = 0; i < bytes.length && !this.closed; i += CHUNK) await this.write(bytes.slice(i, i + CHUNK));
  }

  private answer(accept?: (e: Echo) => boolean): Promise<"ok" | "other" | "none"> {
    if (this.closed) return Promise.resolve("none");
    return new Promise((resolve) => {
      let heard = false;
      const end = (r: "ok" | "other" | "none") => {
        clearTimeout(timer);
        this.onEcho = null;
        resolve(r);
      };
      const late = () => end(heard ? "other" : "none");
      let timer = setTimeout(late, ECHO_MS);
      this.onEcho = (e) => {
        if (!e) return end("none");
        if (!accept || accept(e)) return end("ok");
        if (heard) return;
        heard = true;
        clearTimeout(timer);
        timer = setTimeout(late, MISMATCH_MS);
      };
    });
  }
}
