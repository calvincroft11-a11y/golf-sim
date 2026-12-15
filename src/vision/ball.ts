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
    .filter((b) => b.r >= rMin && b.r <= rMax && b.fill > 0.5 && b.aspect < 1.7);
}

/** Calibration: find the ball the user tapped, with no prior on its size. */
export function findBallAt(f: GrayFrame, tap: Pt, maxR = 60): BallFix | null {
  const win = windowOf(f, tap.x, tap.y, maxR * 1.5);
  const vals = new Uint8Array(win.w * win.h);
  for (let y = 0; y < win.h; y++) vals.set(f.data.subarray((win.y0 + y) * f.w + win.x0, (win.y0 + y) * f.w + win.x0 + win.w), y * win.w);
  const thr = Math.max(otsu(vals), 60);
  const cands = roundBlobs(f, tap.x, tap.y, maxR * 1.5, thr, 2.5, maxR)
    .map((b) => ({ ...b, d: Math.hypot(b.x - tap.x, b.y - tap.y) }))
    .filter((b) => b.d < Math.max(30, b.r * 3))
    .sort((a, b) => a.d - b.d);
  const b = cands[0];
  if (!b) return null;
  const ballB = ringMean(f, b.x, b.y, 0, b.r * 0.7);
  const bgB = ringMean(f, b.x, b.y, b.r * 1.8, b.r * 3);
  if (ballB - bgB < 15) return null; // not enough contrast to track reliably
  return { x: b.x, y: b.y, r: b.r, ballB, bgB };
}

/** Find a ball of known size/brightness near an expected position. */
export function findBallNear(f: GrayFrame, near: Pt, ref: BallFix, searchR: number): BallFix | null {
  const thr = (ref.ballB + ref.bgB) / 2;
  const cands = roundBlobs(f, near.x, near.y, searchR, thr, ref.r * 0.6, ref.r * 1.6)
    .map((b) => ({ ...b, d: Math.hypot(b.x - near.x, b.y - near.y) }))
    .sort((a, b) => a.d - b.d);
  const b = cands[0];
  return b ? { x: b.x, y: b.y, r: b.r, ballB: ref.ballB, bgB: ref.bgB } : null;
}

/** Share of the ball's inner disc that still looks like ball. */
export function ballPresence(f: GrayFrame, ball: BallFix): number {
  const thr = (ball.ballB + ball.bgB) / 2;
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
