/**
 * Per-camera shot detector. Feed it ROI frames; it waits for a ball to sit
 * still at address, notices when it disappears, then looks back through the
 * frame buffer to measure the club coming in and the ball going out.
 */
import { ballPresence, findBallNear, type BallFix } from "./ball";
import { findBlobs } from "./blobs";
import { roiGeometry, type Calibration, type RoiGeometry } from "./calibrate";
import type { GrayFrame, Pt } from "./gray";
import type { DtlMeasurement, FaceOnMeasurement, Measurement } from "../types";

export type DetectorState = "searching" | "ready" | "cooldown";

export interface ShotDebug {
  frames: GrayFrame[];
  first: number; // buffer index of frames[0] relative to k0 (negative)
  marks: { frame: number; x: number; y: number; kind: "ball" | "club" | "address" }[];
  tImpact: number; // s, on the frames' clock
}

const BUFFER = 90;
const POST_FRAMES = 5; // frames to wait after the ball vanishes before analysing
const STABLE_FRAMES = 8;
const COOLDOWN_S = 1.2;

export class ShotDetector {
  readonly geo: RoiGeometry;
  state: DetectorState = "searching";
  address: BallFix | null = null;
  presence = 0;
  fps = 0;
  lastDebug: ShotDebug | null = null;
  private frames: GrayFrame[] = [];
  private stable = 0;
  private lastFound: BallFix | null = null;
  private goneAt = -1; // buffer index of first frame without the ball
  private cooldownUntil = 0;

  constructor(readonly calib: Calibration, private onShot: (m: Measurement, debug: ShotDebug) => void, private onFalseAlarm?: (why: string) => void) {
    this.geo = roiGeometry(calib);
  }

  push(f: GrayFrame) {
    this.frames.push(f);
    if (this.frames.length > BUFFER) {
      this.frames.shift();
      if (this.goneAt >= 0) this.goneAt--;
    }
    if (this.frames.length >= 10) {
      const a = this.frames[this.frames.length - 10], b = f;
      this.fps = 9 / Math.max(1e-6, b.t - a.t);
    }
    const g = this.geo;
    switch (this.state) {
      case "cooldown":
        if (f.t >= this.cooldownUntil) {
          this.state = "searching";
          this.stable = 0;
        }
        break;
      case "searching": {
        const near = this.lastFound ?? g.ball;
        const found = findBallNear(f, near, g.ball, this.lastFound ? g.ball.r * 2 : g.ball.r * 10);
        if (found && this.lastFound && Math.hypot(found.x - this.lastFound.x, found.y - this.lastFound.y) < Math.max(1, 0.35 * g.ball.r)) {
          this.stable++;
        } else {
          this.stable = found ? 1 : 0;
        }
        this.lastFound = found;
        if (this.stable >= STABLE_FRAMES && found) {
          this.address = found;
          this.state = "ready";
          this.goneAt = -1;
        }
        break;
      }
      case "ready": {
        const addr = this.address!;
        this.presence = ballPresence(f, addr);
        const idx = this.frames.length - 1;
        if (this.goneAt < 0) {
          if (this.presence < 0.35) this.goneAt = idx;
        } else if (this.presence > 0.6 && idx - this.goneAt <= 3) {
          this.goneAt = -1; // something passed in front of it (waggle, foot) — still there
        } else if (idx - this.goneAt >= POST_FRAMES) {
          this.analyse();
        }
        break;
      }
    }
  }

  private analyse() {
    const k1 = this.goneAt, k0 = k1 - 1;
    this.goneAt = -1;
    const addr = this.address!;
    const res = this.calib.role === "faceon" ? analyseFaceOn(this.frames, k0, k1, addr, this.geo, this.fps) : analyseDtl(this.frames, k0, k1, addr, this.geo, this.calib, this.fps);
    this.lastFound = null;
    this.stable = 0;
    if (!res) {
      this.state = "searching";
      this.onFalseAlarm?.("Ball left its spot but wasn't seen flying toward the target.");
      return;
    }
    this.lastDebug = res.debug;
    this.state = "cooldown";
    this.cooldownUntil = this.frames[this.frames.length - 1].t + COOLDOWN_S;
    this.onShot(res.m, res.debug);
  }
}

// ---------------------------------------------------------------------------

interface BallHit {
  frame: number;
  t: number;
  x: number;
  y: number;
}

/**
 * Ball (possibly a motion streak) in frames after impact: pixels that got
 * brighter versus the last frame with the ball at address, inside a cone
 * toward the target.
 */
function trackBallOut(frames: GrayFrame[], k0: number, k1: number, addr: BallFix, inCone: (dx: number, dy: number) => number | null): BallHit[] {
  const ref = frames[k0];
  const contrast = Math.max(20, addr.ballB - addr.bgB);
  const thr = Math.max(10, 0.2 * contrast);
  const ballArea = Math.PI * addr.r * addr.r;
  const hits: BallHit[] = [];
  let lastAlong = addr.r * 1.0;
  for (let k = k1; k < frames.length; k++) {
    const f = frames[k];
    const mask = new Uint8Array(f.w * f.h);
    for (let y = 0; y < f.h; y++) {
      for (let x = 0; x < f.w; x++) {
        const i = y * f.w + x;
        if (f.data[i] - ref.data[i] <= thr) continue;
        const along = inCone(x - addr.x, y - addr.y);
        if (along !== null && along > lastAlong) mask[i] = 1;
      }
    }
    const blobs = findBlobs(mask, f.w, f.h, Math.max(2, Math.floor(ballArea * 0.12))).filter((b) => b.area < ballArea * 40);
    if (!blobs.length) continue;
    const best = blobs.reduce((a, b) => (b.area > a.area ? b : a));
    const along = inCone(best.cx - addr.x, best.cy - addr.y);
    if (along === null) continue;
    hits.push({ frame: k, t: f.t, x: best.cx, y: best.cy });
    lastAlong = along + addr.r * 0.5;
  }
  return hits;
}

const dot = (a: Pt, x: number, y: number) => a.x * x + a.y * y;

export function analyseFaceOn(frames: GrayFrame[], k0: number, k1: number, addr: BallFix, g: RoiGeometry, fps: number): { m: FaceOnMeasurement; debug: ShotDebug } | null {
  if (k0 < 1) return null;
  const r = addr.r;
  const toUV = (dx: number, dy: number) => ({ u: dot(g.dir, dx, dy), v: dot(g.up, dx, dy) });
  const cone = (dx: number, dy: number) => {
    const { u, v } = toUV(dx, dy);
    if (u < r * 1.2) return null;
    const ang = Math.atan2(v, u) * (180 / Math.PI);
    return ang > -15 && ang < 70 ? u : null;
  };
  const hits = trackBallOut(frames, k0, k1, addr, cone);
  if (!hits.length) return null;

  // --- club head: leading edge of motion in a band at ball height, behind the ball ---
  const club: { t: number; lead: number; frame: number; x: number; y: number }[] = [];
  const motionThr = Math.max(18, 0.3 * (addr.ballB - addr.bgB));
  for (let j = Math.max(1, k0 - 4); j <= k0; j++) {
    const f = frames[j], p = frames[j - 1];
    const mask = new Uint8Array(f.w * f.h);
    for (let y = 0; y < f.h; y++) {
      for (let x = 0; x < f.w; x++) {
        const i = y * f.w + x;
        if (Math.abs(f.data[i] - p.data[i]) <= motionThr) continue;
        const { u, v } = toUV(x - addr.x, y - addr.y);
        if (v > -1.5 * r && v < 4 * r && u < 0.5 * r) mask[i] = 1;
      }
    }
    const blobs = findBlobs(mask, f.w, f.h, Math.max(4, Math.floor(Math.PI * r * r * 0.4)), true);
    if (!blobs.length) continue;
    let best: { lead: number; x: number; y: number } | null = null;
    for (const b of blobs) {
      const us = b.pixels!.map((i) => toUV((i % f.w) - addr.x, ((i / f.w) | 0) - addr.y).u).sort((a, b) => a - b);
      const lead = us[Math.floor(us.length * 0.97)];
      if (!best || lead > best.lead) best = { lead, x: addr.x + g.dir.x * lead, y: addr.y + g.dir.y * lead };
    }
    if (best) club.push({ t: f.t, frame: j, ...best });
  }

  let clubSpeedPx: number | null = null;
  for (let i = club.length - 1; i > 0 && clubSpeedPx === null; i--) {
    const a = club[i - 1], b = club[i];
    if (b.frame - a.frame !== 1 || b.lead <= a.lead) continue;
    const v = (b.lead - a.lead) / (b.t - a.t);
    const mps = (v * g.mmPerPx) / 1000;
    if (mps > 8 && mps < 70) clubSpeedPx = v;
  }

  const t0 = frames[k0].t, t1 = frames[k1].t;
  let tImpact = (t0 + t1) / 2;
  let impactFromClub = false;
  const lastClub = club[club.length - 1];
  if (clubSpeedPx && lastClub) {
    tImpact = Math.min(t1, Math.max(t0, lastClub.t + (-r - lastClub.lead) / clubSpeedPx));
    impactFromClub = true;
  }

  // --- ball velocity ---
  const pts = hits.map((h) => ({ t: h.t, ...toUV(h.x - addr.x, h.y - addr.y) }));
  let vu: number, vv: number;
  if (pts.length >= 2) {
    const mt = pts.reduce((s, p) => s + p.t, 0) / pts.length;
    const mu = pts.reduce((s, p) => s + p.u, 0) / pts.length;
    const mv = pts.reduce((s, p) => s + p.v, 0) / pts.length;
    let den = 0, nu = 0, nv = 0;
    for (const p of pts) {
      den += (p.t - mt) ** 2;
      nu += (p.t - mt) * (p.u - mu);
      nv += (p.t - mt) * (p.v - mv);
    }
    vu = nu / den;
    vv = nv / den;
  } else if (!impactFromClub && lastClub && lastClub.lead < -r) {
    // One ball frame and one club frame (typical at 30 fps). With the club
    // closing a gap L at v_ball / S while the ball covers D at v_ball:
    //   D = v_ball·(t_ball − t_club − L·S / v_ball)  →  v_ball = (D + L·S) / (t_ball − t_club)
    const S = 1.4; // generic smash factor; only scales the small gap term
    const D = Math.hypot(pts[0].u, pts[0].v);
    const L = -r - lastClub.lead;
    const vb = (D + L * S) / Math.max(1e-3, pts[0].t - lastClub.t);
    vu = (vb * pts[0].u) / D;
    vv = (vb * pts[0].v) / D;
    impactFromClub = true;
  } else {
    const dt = Math.max(1e-3, pts[0].t - tImpact);
    vu = pts[0].u / dt;
    vv = pts[0].v / dt;
  }
  const speed = (Math.hypot(vu, vv) * g.mmPerPx) / 1000;
  if (!(speed > 4 && speed < 100)) return null;

  const first = Math.max(0, k0 - 4);
  const debug: ShotDebug = {
    tImpact,
    frames: frames.slice(first, Math.min(frames.length, k1 + 4)),
    first: first - k0,
    marks: [
      { frame: k0 - first, x: addr.x, y: addr.y, kind: "address" },
      ...hits.map((h) => ({ frame: h.frame - first, x: h.x, y: h.y, kind: "ball" as const })),
      ...club.map((c) => ({ frame: c.frame - first, x: c.x, y: c.y, kind: "club" as const })),
    ],
  };
  return {
    m: {
      role: "faceon",
      ballSpeedPlanar: speed,
      launchDeg: (Math.atan2(vv, vu) * 180) / Math.PI,
      clubSpeed: clubSpeedPx ? (clubSpeedPx * g.mmPerPx) / 1000 : null,
      impactFromClub,
      ballDetections: hits.length,
      fps,
    },
    debug,
  };
}

export function analyseDtl(frames: GrayFrame[], k0: number, k1: number, addr: BallFix, g: RoiGeometry, c: Calibration, fps: number): { m: DtlMeasurement; debug: ShotDebug } | null {
  if (k0 < 2) return null;
  const r = addr.r;
  // signed distance right of the target line (through the ball, along g.dir)
  const off = (dx: number, dy: number) => g.dir.x * dy - g.dir.y * dx;
  const cone = (dx: number, dy: number) => {
    const along = dot(g.dir, dx, dy);
    if (along < r * 1.2) return null;
    return Math.abs(off(dx, dy)) < along * Math.tan((35 * Math.PI) / 180) + 2 * r ? along : null;
  };
  const hits = trackBallOut(frames, k0, k1, addr, cone);
  if (!hits.length) return null;

  const tImpact = (frames[k0].t + frames[k1].t) / 2;
  const motionThr = Math.max(18, 0.3 * (addr.ballB - addr.bgB));
  const club: { tau: number; offPx: number; frame: number; x: number; y: number }[] = [];
  for (let j = Math.max(1, k0 - 3); j <= k0; j++) {
    const p = frames[j - 1], f = frames[j], n = frames[j + 1];
    const ys: number[] = [], xs: number[] = [];
    const x0 = Math.max(0, Math.floor(addr.x - 14 * r)), x1 = Math.min(f.w, Math.ceil(addr.x + 14 * r));
    const y0 = Math.max(0, Math.floor(addr.y - 3 * r)), y1 = Math.min(f.h, Math.ceil(addr.y + 16 * r));
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = y * f.w + x;
        // three-frame difference isolates where the club is *in this frame*
        if (Math.abs(f.data[i] - p.data[i]) > motionThr && Math.abs(n.data[i] - f.data[i]) > motionThr) {
          xs.push(x);
          ys.push(y);
        }
      }
    }
    if (xs.length < Math.PI * r * r * 0.5) continue;
    // club head = lowest moving pixels (closest to the ground / camera)
    const order = ys.map((_, i) => i).sort((a, b) => ys[b] - ys[a]);
    const take = order.slice(0, Math.max(3, Math.floor(order.length * 0.15)));
    const cx = take.reduce((s, i) => s + xs[i], 0) / take.length;
    const cy = take.reduce((s, i) => s + ys[i], 0) / take.length;
    club.push({ tau: tImpact - f.t, offPx: off(cx - addr.x, cy - addr.y) * g.scale, frame: j, x: cx, y: cy });
  }

  const first = Math.max(0, k0 - 3);
  return {
    m: {
      role: "dtl",
      ball: hits.map((h) => ({ dt: h.t - tImpact, offPx: off(h.x - addr.x, h.y - addr.y) * g.scale })),
      club: club.map(({ tau, offPx }) => ({ tau, offPx })),
      z0: c.z0,
      fpx: c.fpx,
      fps,
    },
    debug: {
      tImpact,
      frames: frames.slice(first, Math.min(frames.length, k1 + 4)),
      first: first - k0,
      marks: [
        { frame: k0 - first, x: addr.x, y: addr.y, kind: "address" },
        ...hits.map((h) => ({ frame: h.frame - first, x: h.x, y: h.y, kind: "ball" as const })),
        ...club.map((cl) => ({ frame: cl.frame - first, x: cl.x, y: cl.y, kind: "club" as const })),
      ],
    },
  };
}
