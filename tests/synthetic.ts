/**
 * Renders synthetic camera frames of a swing: a static ball at address, a
 * dark club head sweeping in, and a motion-blurred ball leaving. Used to check
 * that the detector recovers known speeds and angles.
 */
import type { GrayFrame } from "../src/vision/gray";

export interface SceneOpts {
  w: number;
  h: number;
  fps: number;
  ball: { x: number; y: number; r: number };
  /** ball velocity in image px/s */
  ballVel: { x: number; y: number };
  /** club velocity in image px/s (head moves along this) */
  clubVel: { x: number; y: number };
  clubSize: { w: number; h: number };
  impactFrame: number; // fractional frame index of impact
  frames: number;
  exposure: number; // s
  bg?: number;
  ballB?: number;
  noise?: number;
  /** club head centre offset from the ball at impact (px), so it sits behind it */
  clubContact?: { x: number; y: number };
  /** club head offset (px) from where it meets the ball, `dt` s from impact; overrides clubVel's straight line */
  clubPath?: (dt: number) => { x: number; y: number };
}

function prng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

export function renderScene(o: SceneOpts): GrayFrame[] {
  const rand = prng(42);
  const bg = o.bg ?? 70, ballB = o.ballB ?? 230, noise = o.noise ?? 4;
  const tImp = o.impactFrame / o.fps;
  const out: GrayFrame[] = [];
  const contact = o.clubContact ?? { x: -(o.ball.r + o.clubSize.w / 2), y: o.ball.r - o.clubSize.h / 2 };
  const clubSpeed = Math.hypot(o.clubVel.x, o.clubVel.y);
  for (let k = 0; k < o.frames; k++) {
    const t = k / o.fps;
    const data = new Uint8Array(o.w * o.h);
    for (let i = 0; i < data.length; i++) data[i] = bg + Math.round((rand() - 0.5) * 2 * noise);
    // club head (dark), visible for ~0.15 s around impact
    if (Math.abs(t - tImp) < 0.15 && clubSpeed > 0) {
      const off = o.clubPath ? o.clubPath(t - tImp) : { x: o.clubVel.x * (t - tImp), y: o.clubVel.y * (t - tImp) };
      const cx = o.ball.x + contact.x + off.x;
      const cy = o.ball.y + contact.y + off.y;
      for (let y = Math.floor(cy - o.clubSize.h / 2); y < cy + o.clubSize.h / 2; y++)
        for (let x = Math.floor(cx - o.clubSize.w / 2); x < cx + o.clubSize.w / 2; x++)
          if (x >= 0 && y >= 0 && x < o.w && y < o.h) data[y * o.w + x] = 20;
    }
    // ball: static before impact, motion-blurred streak after
    const SUB = 24;
    const cover = new Float32Array(o.w * o.h);
    for (let s = 0; s < SUB; s++) {
      const ts = t + (o.exposure * s) / SUB;
      const dt = Math.max(0, ts - tImp);
      const bx = o.ball.x + o.ballVel.x * dt, by = o.ball.y + o.ballVel.y * dt;
      const R = o.ball.r;
      for (let y = Math.floor(by - R); y <= by + R; y++)
        for (let x = Math.floor(bx - R); x <= bx + R; x++)
          if (x >= 0 && y >= 0 && x < o.w && y < o.h && (x - bx) ** 2 + (y - by) ** 2 <= R * R) cover[y * o.w + x] += 1 / SUB;
    }
    for (let i = 0; i < data.length; i++) if (cover[i] > 0) data[i] = Math.round(data[i] + (ballB - data[i]) * Math.min(1, cover[i]));
    out.push({ w: o.w, h: o.h, data, t });
  }
  return out;
}
