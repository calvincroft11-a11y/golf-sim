import { findBlobs, otsu } from "./blobs";
import type { GrayFrame, Pt } from "./gray";

export interface BallFix {
  x: number;
  y: number;
  r: number; // radius, px
  ballB: number; // mean ball brightness
  bgB: number; // mean brightness of the ring around it
}

function windowOf(f: GrayFrame, cx: number, cy: number, half: number) {
  const x0 = Math.max(0, Math.round(cx - half)), y0 = Math.max(0, Math.round(cy - half));
  const x1 = Math.min(f.w, Math.round(cx + half)), y1 = Math.min(f.h, Math.round(cy + half));
  return { x0, y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

function ringMean(f: GrayFrame, x: number, y: number, r0: number, r1: number): number {
  let s = 0, n = 0;
  const R = Math.ceil(r1);
  for (let dy = -R; dy <= R; dy++) {
    const yy = Math.round(y) + dy;
    if (yy < 0 || yy >= f.h) continue;
    for (let dx = -R; dx <= R; dx++) {
      const xx = Math.round(x) + dx;
      if (xx < 0 || xx >= f.w) continue;
      const d = Math.hypot(dx, dy);
      if (d >= r0 && d <= r1) {
        s += f.data[yy * f.w + xx];
        n++;
      }
    }
  }
  return n ? s / n : 0;
}

/** Median brightness of a ring around (x, y): robust to a foot or club covering part of it. */
export function ringMedian(f: GrayFrame, x: number, y: number, r0: number, r1: number): number {
  const vals: number[] = [];
  const R = Math.ceil(r1);
  const step = R > 24 ? 2 : 1;
  for (let dy = -R; dy <= R; dy += step) {
    const yy = Math.round(y) + dy;
    if (yy < 0 || yy >= f.h) continue;
    for (let dx = -R; dx <= R; dx += step) {
      const xx = Math.round(x) + dx;
      if (xx < 0 || xx >= f.w) continue;
      const d = Math.hypot(dx, dy);
      if (d >= r0 && d <= r1) vals.push(f.data[yy * f.w + xx]);
    }
  }
  if (!vals.length) return 0;
  vals.sort((a, b) => a - b);
  return vals[vals.length >> 1];
}

/**
 * Threshold separating ball from mat in the current frame. Cameras keep
 * re-adjusting exposure (e.g. when the golfer steps in), so rather than reuse
 * the brightness seen at calibration, measure the mat around the ball now and
 * scale the calibrated contrast by the same exposure change.
 */
function liveThreshold(f: GrayFrame, at: Pt, ref: BallFix): number {
  const bgNow = ringMedian(f, at.x, at.y, ref.r * 2, ref.r * 3.5);
  const gain = Math.min(2.5, Math.max(0.4, (bgNow + 8) / (ref.bgB + 8)));
  return bgNow + 0.5 * (ref.ballB - ref.bgB) * gain;
}

/** Ball-like blobs (bright, roughly round, given size range) inside a window. */
function roundBlobs(f: GrayFrame, cx: number, cy: number, half: number, thr: number, rMin: number, rMax: number) {
  const win = windowOf(f, cx, cy, half);
  if (!win.w || !win.h) return [];
  const mask = new Uint8Array(win.w * win.h);
  for (let y = 0; y < win.h; y++) {
    const row = (win.y0 + y) * f.w + win.x0;
    for (let x = 0; x < win.w; x++) mask[y * win.w + x] = f.data[row + x] > thr ? 1 : 0;
  }
  return findBlobs(mask, win.w, win.h, Math.max(3, Math.floor(Math.PI * rMin * rMin * 0.6)))
    .map((b) => {
      const bw = b.maxX - b.minX + 1, bh = b.maxY - b.minY + 1;
      return { x: b.cx + win.x0, y: b.cy + win.y0, r: Math.sqrt(b.area / Math.PI), fill: b.area / (bw * bh), aspect: Math.max(bw, bh) / Math.min(bw, bh) };
    })
    // a top-lit ball's shaded underside can fall below the threshold, so allow down to about a half disc
    .filter((b) => b.r >= rMin && b.r <= rMax && b.fill > 0.45 && b.aspect < 2.1);
}

/** Calibration: find the ball the user tapped, with no prior on its size. */
export function findBallAt(f: GrayFrame, tap: Pt, maxR = 60): BallFix | null {
  const win = windowOf(f, tap.x, tap.y, maxR * 1.5);
  const vals = new Uint8Array(win.w * win.h);
  for (let y = 0; y < win.h; y++) vals.set(f.data.subarray((win.y0 + y) * f.w + win.x0, (win.y0 + y) * f.w + win.x0 + win.w), y * win.w);
  // Otsu over the whole window gets pulled around by shoes, mat lines and
  // glare, so also try thresholds between the local mat and the brightest
  // spot near the tap, and keep the roundest blob closest to the finger.
  const sorted = Array.from(vals).sort((a, b) => a - b);
  const bg = sorted[sorted.length >> 1];
  let peak = 0;
  const near = windowOf(f, tap.x, tap.y, Math.max(30, maxR * 0.6));
  for (let y = near.y0; y < near.y0 + near.h; y++) for (let x = near.x0; x < near.x0 + near.w; x++) peak = Math.max(peak, f.data[y * f.w + x]);
  const thrs = [Math.max(otsu(vals), 60), ...[0.35, 0.5, 0.65].map((k) => bg + k * (peak - bg))].filter((t) => t > bg + 10);
  const cands = thrs
    .flatMap((thr) => roundBlobs(f, tap.x, tap.y, maxR * 1.5, thr, 2.5, maxR))
    .map((b) => ({ ...b, d: Math.hypot(b.x - tap.x, b.y - tap.y) }))
    .filter((b) => b.d < Math.max(40, b.r * 3))
    .sort((a, b) => a.d / Math.max(1, a.r) + a.aspect - (b.d / Math.max(1, b.r) + b.aspect));
  const b = cands[0];
  if (!b) return null;
  const ballB = ringMean(f, b.x, b.y, 0, b.r * 0.7);
  const bgB = ringMean(f, b.x, b.y, b.r * 1.8, b.r * 3);
  if (ballB - bgB < 15) return null; // not enough contrast to track reliably
  return { x: b.x, y: b.y, r: b.r, ballB, bgB };
}

/** Find a ball of known size/brightness near an expected position. */
export function findBallNear(f: GrayFrame, near: Pt, ref: BallFix, searchR: number): BallFix | null {
  const thr = liveThreshold(f, near, ref);
  const cands = roundBlobs(f, near.x, near.y, searchR, thr, ref.r * 0.5, ref.r * 1.7)
    .map((b) => ({ ...b, d: Math.hypot(b.x - near.x, b.y - near.y) }))
    .sort((a, b) => a.d - b.d);
  const b = cands[0];
  return b ? { x: b.x, y: b.y, r: b.r, ballB: ref.ballB, bgB: ref.bgB } : null;
}

/** Share of the ball's inner disc that still looks like ball. */
export function ballPresence(f: GrayFrame, ball: BallFix): number {
  const thr = liveThreshold(f, ball, ball);
  const R = Math.max(1, ball.r * 0.7);
  let on = 0, n = 0;
  for (let dy = -Math.ceil(R); dy <= Math.ceil(R); dy++) {
    const yy = Math.round(ball.y + dy);
    if (yy < 0 || yy >= f.h) continue;
    for (let dx = -Math.ceil(R); dx <= Math.ceil(R); dx++) {
      const xx = Math.round(ball.x + dx);
      if (xx < 0 || xx >= f.w || dx * dx + dy * dy > R * R) continue;
      n++;
      if (f.data[yy * f.w + xx] > thr) on++;
    }
  }
  return n ? on / n : 0;
}
