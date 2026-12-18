/**
 * The session's shot history: what's shown, what the server has, and the
 * shots still waiting to be saved. Unsaved shots are kept in local storage so
 * they survive a reload or an outage, and are retried until the server has
 * them; each carries a uid so a retry whose first attempt landed isn't stored
 * twice.
 */
import { newId } from "../reliable";
import type { ShotResult } from "../types";

export interface ShotStoreDeps {
  session: string;
  /** fetch with the hub's token */
  api(path: string, init?: RequestInit): Promise<Response>;
  storage: { get(key: string): string | null; set(key: string, value: string): void };
  /** the list or the unsaved count changed */
  onChange(): void;
}

const MAX_UNSAVED = 200;

/** Server times are SQLite UTC ("2026-12-18 09:30:00"); local ones are ISO. */
export const shotTime = (t: string) => Date.parse(/^\d{4}-\d\d-\d\d \d/.test(t) ? `${t.replace(" ", "T")}Z` : t) || 0;

export class ShotStore {
  shots: ShotResult[] = [];
  private unsaved: ShotResult[];
  private flushing: Promise<void> | null = null;

  constructor(private d: ShotStoreDeps) {
    try {
      this.unsaved = JSON.parse(d.storage.get(this.key) || "[]") as ShotResult[];
    } catch {
      this.unsaved = [];
    }
  }

  /** Shots not yet confirmed saved. */
  get pending(): number {
    return this.unsaved.length;
  }

  /** Server history plus anything still waiting to be saved, newest first. */
  async load(limit = 100) {
    try {
      const r = await this.d.api(`/api/shots?session=${this.d.session}&limit=${limit}`);
      if (r.ok) this.shots = (await r.json()) as ShotResult[];
    } catch {
      /* offline: show what we have */
    }
    const have = new Set(this.shots.map((s) => s.uid).filter(Boolean));
    this.shots = [...this.unsaved.filter((s) => !have.has(s.uid)), ...this.shots].sort((a, b) => shotTime(b.at) - shotTime(a.at));
    this.d.onChange();
    void this.flush();
  }

  /** Show a new shot at once and save it in the background. */
  add(s: ShotResult) {
    s.uid ??= newId();
    this.shots.unshift(s);
    this.unsaved.push(s);
    if (this.unsaved.length > MAX_UNSAVED) this.unsaved = this.unsaved.slice(-MAX_UNSAVED);
    this.persist();
    this.d.onChange();
    void this.flush();
  }

  async remove(s: ShotResult) {
    this.shots = this.shots.filter((x) => x !== s);
    if (s.uid && this.unsaved.some((x) => x.uid === s.uid)) {
      this.unsaved = this.unsaved.filter((x) => x.uid !== s.uid);
      this.persist();
    }
    this.d.onChange();
    if (s.id) await this.delete(s.id);
  }

  /** Save waiting shots, oldest first, stopping at the first failure. Safe to call any time. */
  flush(): Promise<void> {
    this.flushing ??= this.flushNow().finally(() => {
      this.flushing = null;
      this.d.onChange();
    });
    return this.flushing;
  }

  private async flushNow() {
    try {
      while (this.unsaved.length) {
        const s = this.unsaved[0];
        const r = await this.d.api("/api/shots", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ session: this.d.session, shot: s }),
        });
        if (!r.ok) return;
        const { id } = (await r.json()) as { id: number };
        this.unsaved = this.unsaved.filter((x) => x.uid !== s.uid);
        this.persist();
        const live = this.shots.find((x) => x.uid === s.uid);
        if (live) live.id = id;
        else await this.delete(id); // deleted while it was being saved
      }
    } catch {
      /* offline: try again later */
    }
  }

  private async delete(id: number) {
    await this.d.api(`/api/shots/${id}?session=${this.d.session}`, { method: "DELETE" }).catch(() => {});
  }

  private get key() {
    return `golfsim.unsaved.${this.d.session}`;
  }

  private persist() {
    try {
      this.d.storage.set(this.key, JSON.stringify(this.unsaved));
    } catch {
      /* storage full: they're still retried while this tab is open */
    }
  }
}
