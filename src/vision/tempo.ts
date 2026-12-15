/**
 * Swing tempo from how much the whole picture is moving.
 *
 * Each frame is shrunk to a thumbnail and compared with the previous one; the
 * mean change is the "motion" for that moment. A swing shows a hump as the
 * club goes back, a dip at the top where the club changes direction, then a
 * bigger, shorter hump coming down into the ball. Backswing = takeaway → top,
 * downswing = top → impact.
 */
import type { GrayFrame } from "./gray";

export interface MotionSample {
  t: number; // s, same clock as the shot detector's frames
  e: number; // mean absolute change per pixel
}

export interface Tempo {
  backswing: number; // s
  downswing: number; // s
}

const HISTORY_S = 4;

export class MotionMeter {
  samples: MotionSample[] = [];
  private prev: Uint8Array | null = null;

  push(f: GrayFrame) {
    if (this.prev && this.prev.length === f.data.length) {
      let s = 0;
      for (let i = 0; i < f.data.length; i++) s += Math.abs(f.data[i] - this.prev[i]);
      this.samples.push({ t: f.t, e: s / f.data.length });
    }
    this.prev = f.data.slice();
    const cut = f.t - HISTORY_S;
    while (this.samples.length && this.samples[0].t < cut) this.samples.shift();
  }

  reset() {
    this.samples = [];
    this.prev = null;
  }
}

/** Typical ranges; readings outside them are treated as a miss rather than shown. */
const BACK_RANGE: [number, number] = [0.35, 1.8];
const DOWN_RANGE: [number, number] = [0.15, 0.6];

export function analyseTempo(samples: MotionSample[], tImpact: number): Tempo | null {
  const pts = samples.filter((p) => p.t <= tImpact + 0.02);
  if (pts.length < 12) return null;
  // light smoothing: 3-sample moving average
  const e = pts.map((_, i) => {
    const a = pts[Math.max(0, i - 1)].e, b = pts[i].e, c = pts[Math.min(pts.length - 1, i + 1)].e;
    return (a + b + c) / 3;
  });
  const t = pts.map((p) => p.t);
  const sorted = [...e].sort((a, b) => a - b);
  const floor = sorted[Math.floor(sorted.length * 0.1)];

  const argExt = (t0: number, t1: number, better: (a: number, b: number) => boolean) => {
    let best = -1;
    for (let i = 0; i < t.length; i++) if (t[i] >= t0 && t[i] <= t1 && (best < 0 || better(e[i], e[best]))) best = i;
    return best;
  };

  const down = argExt(tImpact - 0.35, tImpact + 0.02, (a, b) => a > b);
  if (down < 0) return null;
  const top = argExt(tImpact - DOWN_RANGE[1], t[down] - 0.05, (a, b) => a < b);
  if (top < 0) return null;
  const hump = argExt(t[top] - BACK_RANGE[1], t[top] - 0.1, (a, b) => a > b);
  if (hump < 0) return null;

  const humpE = e[hump], topE = e[top];
  // the top has to be a real pause between two bursts of motion
  if (humpE - floor < 1e-6 || topE > floor + 0.75 * (humpE - floor) || topE > floor + 0.75 * (e[down] - floor)) return null;

  // takeaway: walking back from the backswing hump, where motion drops to near the resting level
  const thr = floor + 0.2 * (humpE - floor);
  let start = -1;
  for (let i = hump; i > 0; i--) {
    if (e[i - 1] <= thr) {
      start = i - 1;
      break;
    }
  }
  if (start < 0) return null;
  const tStart = t[start] + ((t[start + 1] - t[start]) * (thr - e[start])) / Math.max(1e-6, e[start + 1] - e[start]);

  const backswing = t[top] - tStart;
  const downswing = tImpact - t[top];
  if (backswing < BACK_RANGE[0] || backswing > BACK_RANGE[1] || downswing < DOWN_RANGE[0] || downswing > DOWN_RANGE[1]) return null;
  return { backswing, downswing };
}
