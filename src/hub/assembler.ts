/**
 * Pairs the face-on and down-the-line halves of a shot. The two halves come
 * from different devices at different times (the phone's over the internet),
 * so the assembler waits a little for the second one. When both cameras
 * stamped their impact time on the shared server clock, halves only pair if
 * those times agree; otherwise it falls back to arrival order.
 */
import type { DtlMeasurement, FaceOnMeasurement, Measurement } from "../types";

/** Two halves of one shot: impact times this close (ms) on the server clock. */
export const MATCH_MS = 600;
/** A face-on miss explains a lone down-the-line half for this long (ms). */
export const MISS_WINDOW_MS = 4000;
/** A down-the-line half that went unpaired can still join a late face-on half for this long (ms). */
export const ORPHAN_MS = 10_000;

export interface AssemblerDeps {
  now(): number; // ms, any monotonic clock
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(id: unknown): void;
  /** Is a calibrated down-the-line camera running, so it's worth waiting for its half? */
  dtlActive(): boolean;
  onShot(fo: FaceOnMeasurement, dtl: DtlMeasurement | null): void;
  /** A down-the-line half (or a face-on miss) with no face-on measurement. `miss` is the face-on camera's reason, if it gave one. */
  onNoFaceOn(miss: string | null): void;
}

const at = (m: { impactAt?: number | null }) => (typeof m.impactAt === "number" ? m.impactAt : null);

/** Both stamped and too far apart to be one shot. */
function apart(a: { impactAt?: number | null }, b: { impactAt?: number | null }): boolean {
  const ta = at(a), tb = at(b);
  return ta !== null && tb !== null && Math.abs(ta - tb) > MATCH_MS;
}
/** Both stamped and close enough to be one shot. */
function together(a: { impactAt?: number | null }, b: { impactAt?: number | null }): boolean {
  const ta = at(a), tb = at(b);
  return ta !== null && tb !== null && Math.abs(ta - tb) <= MATCH_MS;
}

export class ShotAssembler {
  private pending: { faceon?: FaceOnMeasurement; dtl?: DtlMeasurement } = {};
  private timer: unknown = null;
  private miss: { why: string; at: number; impactAt: number | null } | null = null;
  /** Last down-the-line half that went unpaired, in case its face-on half turns up late. */
  private orphan: { m: DtlMeasurement; at: number } | null = null;
  /** Last face-on half shown, so its own late down-the-line half isn't reported as a lone one. */
  private lastFaceOn: { impactAt: number | null; at: number } | null = null;

  constructor(private d: AssemblerDeps) {}

  /** The face-on camera saw the ball leave but couldn't measure it. */
  faceOnMissed(why: string, impactAt: number | null = null) {
    this.miss = { why, at: this.d.now(), impactAt };
    // the down-the-line half is already waiting: no point holding it any longer
    if (this.pending.dtl && !this.pending.faceon) this.finalize();
    else if (!this.pending.faceon) {
      // wait a moment for the down-the-line half; finalize() reports the miss either way
      this.restartTimer(this.d.dtlActive() ? 1500 : 0);
    }
  }

  add(m: Measurement) {
    const now = this.d.now();
    if (m.role === "faceon") {
      if (this.pending.faceon) this.finalize(); // an earlier shot still waiting on its other half
      const dtl = this.pending.dtl;
      if (dtl && apart(m, dtl)) {
        if (at(dtl)! < at(m)!) {
          // the waiting half belongs to an earlier, unmeasured shot
          this.pending = {};
          this.reportNoFaceOn(dtl);
        } else {
          // this face-on half is late, from before the waiting one: show it alone
          this.d.onShot(m, null);
          this.lastFaceOn = { impactAt: at(m), at: now };
          return;
        }
      }
      this.pending.faceon = m;
      if (!this.pending.dtl && this.orphan && now - this.orphan.at < ORPHAN_MS && together(m, this.orphan.m)) {
        this.pending.dtl = this.orphan.m;
        this.orphan = null;
      }
    } else {
      // the late other half of a shot that's already been shown
      if (!this.pending.faceon && this.lastFaceOn && now - this.lastFaceOn.at < ORPHAN_MS && together(m, this.lastFaceOn)) return;
      const fo = this.pending.faceon;
      if (fo && apart(m, fo)) {
        if (at(fo)! < at(m)!) {
          // this down-the-line half is from a newer shot: the waiting face-on goes alone
          this.finalize();
        } else {
          return; // stale, from before the waiting face-on half
        }
      }
      this.pending.dtl = m;
    }
    this.clearTimer();
    const recentMiss = !!this.miss && now - this.miss.at < 1500;
    if (this.pending.faceon && (this.pending.dtl || !this.d.dtlActive())) this.finalize();
    else if (!this.pending.faceon && recentMiss) this.finalize();
    // The phone analyses its own frames and sends the result over the internet,
    // so give the face-on half plenty of time to turn up.
    else this.restartTimer(this.pending.faceon ? 1200 : 3000);
  }

  finalize() {
    this.clearTimer();
    const { faceon, dtl } = this.pending;
    this.pending = {};
    if (!faceon) {
      if (dtl || this.miss) this.reportNoFaceOn(dtl ?? null);
      return;
    }
    this.lastFaceOn = { impactAt: at(faceon), at: this.d.now() };
    this.d.onShot(faceon, dtl ?? null);
  }

  private reportNoFaceOn(dtl: DtlMeasurement | null) {
    const now = this.d.now();
    if (dtl) this.orphan = { m: dtl, at: now };
    const miss = this.miss;
    this.miss = null;
    const relevant = !!miss && now - miss.at < MISS_WINDOW_MS && !(dtl && apart(dtl, miss));
    this.d.onNoFaceOn(relevant ? miss!.why : null);
  }

  private restartTimer(ms: number) {
    this.clearTimer();
    this.timer = this.d.setTimer(() => this.finalize(), ms);
  }

  private clearTimer() {
    if (this.timer !== null) this.d.clearTimer(this.timer);
    this.timer = null;
  }
}
