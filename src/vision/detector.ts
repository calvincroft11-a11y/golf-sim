/**
 * Per-camera shot detector. Feed it ROI frames; it waits for a ball to sit
 * still at address, notices when it disappears, then looks back through the
 * frame buffer to measure the club coming in and the ball going out.
 */
import { ballPresence, findBallNear, type BallFix } from "./ball";
import { findBlobs } from "./blobs";
import { roiGeometry, type Calibration, type RoiGeometry } from "./calibrate";
import { attackFromClubTrack } from "../physics/swing";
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

  constructor(readonly calib: Calibration, private onShot: (m: Measurement, debug: ShotDebug) => void, private onFalseAlarm?: (why: string, debug: ShotDebug) => void) {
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
        // a still ball's centre still wobbles a pixel or so with sensor noise and video compression
        if (found && this.lastFound && Math.hypot(found.x - this.lastFound.x, found.y - this.lastFound.y) < Math.max(1.5, 0.35 * g.ball.r)) {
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
    if ("miss" in res) {
      this.state = "searching";
      const first = Math.max(0, k0 - 4);
      const debug: ShotDebug = {
        tImpact: this.frames[k0].t,
        frames: this.frames.slice(first, Math.min(this.frames.length, k1 + 6)),
        first: first - k0,
        marks: [{ frame: k0 - first, x: addr.x, y: addr.y, kind: "address" }],
      };
      this.lastDebug = debug;
      this.onFalseAlarm?.(missMessage(res.miss, this.calib), debug);
      return;
    }
    this.lastDebug = res.debug;
    this.state = "cooldown";
    this.cooldownUntil = this.frames[this.frames.length - 1].t + COOLDOWN_S;
    this.onShot(res.m, res.debug);
  }
}

type Miss = "no-ball" | "bad-speed" | "too-early";

/** Metres of flight visible in the picture beyond the ball (face-on), or null for DTL. */
export function flightInView(c: Calibration): number | null {
  if (c.role !== "faceon") return null;
  const px = c.target.x >= c.ball.x ? c.roi.x + c.roi.w - c.ball.x : c.ball.x - c.roi.x;
  return (px * c.mmPerPx) / 1000;
}

function missMessage(miss: Miss, c: Calibration): string {
  const ahead = flightInView(c);
  if (miss === "no-ball" && ahead !== null && ahead < 1.5)
    return `Ball left its spot but was gone before the next frame: only ${(ahead / 0.3048).toFixed(1)} ft of its flight is in the picture. Move the camera back to 8–10 ft.`;
  if (miss === "no-ball")
    return "Ball left its spot but wasn't seen flying toward the target. Usually that's motion blur: add light on the hitting area so the camera can use a faster shutter.";
  if (miss === "bad-speed") return "Ball was seen leaving but its speed didn't make sense, so the shot was skipped.";
  return "Ball left its spot too soon after the camera got ready to look back at the swing.";
}

// ---------------------------------------------------------------------------

interface BallHit {
  frame: number;
  t: number;
  /** best estimate of the ball centre at the frame's timestamp */
  x: number;
  y: number;
  /** false when the streak runs back to the address (impact mid-exposure): position is only approximate */
  detached: boolean;
}

/** Box-filter a float image with half-size h using a summed-area table. */
function boxSmooth(src: Float32Array, w: number, h: number, half: number): Float32Array {
  const W = w + 1;
  const sat = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += src[y * w + x];
      sat[(y + 1) * W + x + 1] = sat[y * W + x + 1] + row;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - half), y1 = Math.min(h, y + half + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - half), x1 = Math.min(w, x + half + 1);
      const s = sat[y1 * W + x1] - sat[y0 * W + x1] - sat[y1 * W + x0] + sat[y0 * W + x0];
      out[y * w + x] = s / ((x1 - x0) * (y1 - y0));
    }
  }
  return out;
}

function median(vals: Float32Array | number[]): number {
  const a = Array.from(vals).sort((p, q) => p - q);
  return a.length ? a[a.length >> 1] : 0;
}

/**
 * Ball in frames after impact: pixels that got brighter versus the last frame
 * with the ball at address, inside a cone toward the target.
 *
 * Indoors, cameras pick slow shutters and a struck ball smears into a long,
 * faint streak, often only a few grey levels above the mat. So the brightening
 * is box-smoothed (averaging the noise away while keeping the streak) and
 * thresholded against the measured noise rather than the ball's contrast.
 *
 * A streak runs from where the ball was when the exposure opened to where it
 * was when it closed. Its trailing end therefore gives the ball's position at
 * the frame's timestamp whatever the shutter speed, where its centre would be
 * half an exposure late.
 */
function trackBallOut(frames: GrayFrame[], k0: number, k1: number, addr: BallFix, inCone: (dx: number, dy: number) => number | null): BallHit[] {
  const ref = frames[k0];
  const r = addr.r;
  const { w, h } = ref;
  const contrast = Math.max(20, addr.ballB - addr.bgB);
  const half = Math.max(1, Math.round(r * 0.5));
  const ballArea = Math.PI * r * r;
  // the cone only depends on geometry: work it out once
  const cone = new Float32Array(w * h).fill(NaN);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = inCone(x - addr.x, y - addr.y);
    if (a !== null) cone[y * w + x] = a;
  }
  const hits: BallHit[] = [];
  let lastAlong = r * 1.0;
  for (let k = k1; k < frames.length; k++) {
    const f = frames[k];
    const diff = new Float32Array(w * h);
    for (let i = 0; i < diff.length; i++) diff[i] = f.data[i] - ref.data[i];
    // lights flicker and exposure drifts: take out any overall shift
    const sample: number[] = [];
    for (let i = 0; i < diff.length; i += 7) sample.push(diff[i]);
    const shift = median(sample);
    for (let i = 0; i < diff.length; i++) diff[i] -= shift;
    const sm = boxSmooth(diff, w, h, half);
    // noise of the smoothed difference, from its median absolute deviation
    const dev: number[] = [];
    for (let i = 0; i < sm.length; i += 7) dev.push(Math.abs(sm[i]));
    const sigma = 1.4826 * median(dev);
    const thr = Math.min(Math.max(10, 0.2 * contrast), Math.max(2.5, 5 * sigma));
    const mask = new Uint8Array(w * h);
    for (let i = 0; i < mask.length; i++) if (sm[i] > thr && cone[i] > lastAlong) mask[i] = 1;
    const blobs = findBlobs(mask, w, h, Math.max(2, Math.floor(ballArea * 0.12)), true).filter((b) => b.area < ballArea * 60);
    if (!blobs.length) continue;
    // strongest brightening wins: the ball, not a patch of noise or a shiny shaft
    const mass = (b: (typeof blobs)[number]) => b.pixels!.reduce((s, i) => s + sm[i], 0);
    const best = blobs.reduce((a, b) => (mass(b) > mass(a) ? b : a));
    const along = inCone(best.cx - addr.x, best.cy - addr.y);
    if (along === null) continue;

    // Brightening profile along the line from the address through the blob.
    // A swept disc's profile reaches half its plateau exactly at the centre
    // positions where the sweep starts and ends.
    let ax = best.cx - addr.x, ay = best.cy - addr.y;
    const len = Math.hypot(ax, ay) || 1;
    ax /= len;
    ay /= len;
    const prof = new Map<number, number>();
    for (const i of best.pixels!) {
      const s = Math.round((i % w - addr.x) * ax + (((i / w) | 0) - addr.y) * ay);
      prof.set(s, (prof.get(s) ?? 0) + sm[i]);
    }
    const keys = [...prof.keys()].sort((p, q) => p - q);
    const vals = keys.map((s) => prof.get(s)!);
    const plateau = [...vals].sort((p, q) => q - p)[Math.floor(vals.length * 0.2)] ?? 0;
    const firstUp = vals.findIndex((v) => v >= plateau / 2);
    let lastUp = vals.length - 1;
    while (lastUp > 0 && vals[lastUp] < plateau / 2) lastUp--;
    const c1 = keys[Math.max(0, firstUp)], c2 = keys[lastUp];
    // A streak cut off by the cone near the address began during the exposure
    // (impact happened mid-frame), so its trailing end isn't a position at the
    // frame time: fall back to the centroid.
    const detached = c1 > r * 1.2 + half + 2;
    let pos: number;
    if (!detached) pos = len;
    else if (c2 - c1 >= 2 * r) pos = c1;
    else pos = c1 + 0.87 * r * Math.min(1, Math.max(0, (2 * r - (c2 - c1)) / (0.26 * r))); // short blur: nearly a sharp ball
    hits.push({ frame: k, t: f.t, x: addr.x + ax * pos, y: addr.y + ay * pos, detached });
    lastAlong = along + r * 0.5;
  }
  const clean = hits.filter((h) => h.detached);
  return clean.length ? clean : hits;
}

const dot = (a: Pt, x: number, y: number) => a.x * x + a.y * y;

export function analyseFaceOn(frames: GrayFrame[], k0: number, k1: number, addr: BallFix, g: RoiGeometry, fps: number): { m: FaceOnMeasurement; debug: ShotDebug } | { miss: Miss } {
  if (k0 < 1) return { miss: "too-early" };
  const r = addr.r;
  const toUV = (dx: number, dy: number) => ({ u: dot(g.dir, dx, dy), v: dot(g.up, dx, dy) });
  const cone = (dx: number, dy: number) => {
    const { u, v } = toUV(dx, dy);
    if (u < r * 1.2) return null;
    const ang = Math.atan2(v, u) * (180 / Math.PI);
    return ang > -15 && ang < 70 ? u : null;
  };
  const hits = trackBallOut(frames, k0, k1, addr, cone);
  if (!hits.length) return { miss: "no-ball" };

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

  const attackDeg = trackAttack(frames, k0, addr, g, toUV, motionThr);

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
  if (!(speed > 4 && speed < 100)) return { miss: "bad-speed" };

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
      attackDeg,
    },
    debug,
  };
}

/** Highest the club sole is looked for, m above the ball: covers one 60 fps frame back along the arc. */
const SOLE_BAND_M = 0.35;

/**
 * Attack angle from the club head's sole in the last frames before impact.
 * The club-speed track above only looks at ball height; one frame earlier at
 * 60 fps the head is still ~0.2 m up the arc, so this looks higher. It
 * follows the lowest moving pixels (the sole) and their leading edge, which
 * the shaft can't drag about the way it can the head's outline.
 */
function trackAttack(
  frames: GrayFrame[],
  k0: number,
  addr: BallFix,
  g: RoiGeometry,
  toUV: (dx: number, dy: number) => { u: number; v: number },
  motionThr: number,
): number | null {
  const r = addr.r;
  const pxPerM = 1000 / g.mmPerPx;
  const top = SOLE_BAND_M * pxPerM;
  const sole: { frame: number; t: number; u: number; v: number }[] = [];
  for (let j = Math.max(1, k0 - 3); j <= k0; j++) {
    const f = frames[j], p = frames[j - 1];
    const mask = new Uint8Array(f.w * f.h);
    for (let y = 0; y < f.h; y++) {
      for (let x = 0; x < f.w; x++) {
        const i = y * f.w + x;
        if (Math.abs(f.data[i] - p.data[i]) <= motionThr) continue;
        const { u, v } = toUV(x - addr.x, y - addr.y);
        if (v > -1.5 * r && v < top && u < 0.5 * r) mask[i] = 1;
      }
    }
    const blobs = findBlobs(mask, f.w, f.h, Math.max(4, Math.floor(Math.PI * r * r * 0.4)), true);
    if (!blobs.length) continue;
    const pts = blobs.flatMap((b) => b.pixels!.map((i) => toUV((i % f.w) - addr.x, ((i / f.w) | 0) - addr.y)));
    const vs = pts.map((q) => q.v).sort((a, b) => a - b);
    const vLow = vs[Math.floor(vs.length * 0.03)];
    const low = pts.filter((q) => q.v <= vLow + r).map((q) => q.u).sort((a, b) => a - b);
    sole.push({ frame: j, t: f.t, u: low[Math.floor(low.length * 0.97)], v: vLow });
  }
  for (let i = sole.length - 1; i > 0; i--) {
    const a = sole[i - 1], b = sole[i];
    if (b.frame - a.frame !== 1 || b.u <= a.u) continue;
    const mps = ((b.u - a.u) / (b.t - a.t) / pxPerM);
    if (!(mps > 8 && mps < 70)) continue;
    // arc coordinates: 0 where the face meets the back of the ball
    const m = (q: typeof a) => ({ u: (q.u + r) / pxPerM, h: q.v / pxPerM });
    const attack = attackFromClubTrack(m(a), m(b));
    return attack !== null && attack > -12 && attack < 10 ? attack : null;
  }
  return null;
}

export function analyseDtl(frames: GrayFrame[], k0: number, k1: number, addr: BallFix, g: RoiGeometry, c: Calibration, fps: number): { m: DtlMeasurement; debug: ShotDebug } | { miss: Miss } {
  if (k0 < 2) return { miss: "too-early" };
  const r = addr.r;
  // signed distance right of the target line (through the ball, along g.dir)
  const off = (dx: number, dy: number) => g.dir.x * dy - g.dir.y * dx;
  const cone = (dx: number, dy: number) => {
    const along = dot(g.dir, dx, dy);
    if (along < r * 1.2) return null;
    return Math.abs(off(dx, dy)) < along * Math.tan((35 * Math.PI) / 180) + 2 * r ? along : null;
  };
  const hits = trackBallOut(frames, k0, k1, addr, cone);
  if (!hits.length) return { miss: "no-ball" };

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
