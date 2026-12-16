import type { BallFix } from "./ball";
import type { Pt } from "./gray";
import type { CameraRole } from "../types";

export const BALL_DIAMETER_MM = 42.67;

/** Everything a camera needs to analyse shots. Positions are in full-resolution video pixels. */
export interface Calibration {
  role: CameraRole;
  videoW: number;
  videoH: number;
  ball: BallFix;
  target: Pt; // a point toward the target (face-on) / on the target line far away (DTL)
  roi: { x: number; y: number; w: number; h: number };
  scale: number; // video px per analysed (ROI) px
  mmPerPx: number; // at the ball, per video px
  fpx: number; // focal length, video px
  z0: number; // camera-to-ball distance, m
}

const MAX_ROI_W = 640;

export function buildCalibration(role: CameraRole, videoW: number, videoH: number, ball: BallFix, target: Pt, hfovDeg: number): Calibration {
  const mmPerPx = BALL_DIAMETER_MM / (2 * ball.r);
  const pxPerM = 1000 / mmPerPx;
  const fpx = videoW / 2 / Math.tan(((hfovDeg / 2) * Math.PI) / 180);
  const z0 = (fpx * (BALL_DIAMETER_MM / 2000)) / ball.r;
  let x0: number, x1: number, y0: number, y1: number;
  if (role === "faceon") {
    const towardRight = target.x >= ball.x;
    const ahead = 3.0 * pxPerM, behind = 1.3 * pxPerM;
    x0 = towardRight ? ball.x - behind : ball.x - ahead;
    x1 = towardRight ? ball.x + ahead : ball.x + behind;
    y0 = ball.y - 1.2 * pxPerM;
    y1 = ball.y + 0.25 * pxPerM;
  } else {
    x0 = ball.x - 0.9 * pxPerM;
    x1 = ball.x + 0.9 * pxPerM;
    y0 = Math.min(target.y, ball.y - 12 * ball.r) - 4 * ball.r;
    y1 = ball.y + 18 * ball.r;
  }
  x0 = Math.max(0, Math.floor(x0));
  y0 = Math.max(0, Math.floor(y0));
  x1 = Math.min(videoW, Math.ceil(x1));
  y1 = Math.min(videoH, Math.ceil(y1));
  const w = x1 - x0, h = y1 - y0;
  // Downscale big ROIs for speed, but keep the ball at least ~7 px across:
  // smaller than that and sensor noise swamps it.
  let scale = Math.max(1, Math.ceil(w / MAX_ROI_W));
  while (scale > 1 && ball.r / scale < 3.5) scale--;
  return { role, videoW, videoH, ball, target, roi: { x: x0, y: y0, w, h }, scale, mmPerPx, fpx, z0 };
}

/** Calibration geometry expressed in ROI (analysed-frame) pixels. */
export interface RoiGeometry {
  ball: BallFix;
  dir: Pt; // unit vector toward target (face-on) / along target line (DTL), image coords
  up: Pt; // face-on only: unit vector perpendicular to dir pointing up in the image
  scale: number;
  mmPerPx: number; // per ROI px
  w: number;
  h: number;
}

export function roiGeometry(c: Calibration): RoiGeometry {
  const s = c.scale;
  const ball: BallFix = { ...c.ball, x: (c.ball.x - c.roi.x) / s, y: (c.ball.y - c.roi.y) / s, r: c.ball.r / s };
  let dx = c.target.x - c.ball.x, dy = c.target.y - c.ball.y;
  const len = Math.hypot(dx, dy) || 1;
  dx /= len;
  dy /= len;
  let up = { x: dy, y: -dx };
  if (up.y > 0) up = { x: -up.x, y: -up.y };
  return { ball, dir: { x: dx, y: dy }, up, scale: s, mmPerPx: c.mmPerPx * s, w: Math.ceil(c.roi.w / s), h: Math.ceil(c.roi.h / s) };
}
