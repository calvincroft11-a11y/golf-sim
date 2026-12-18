/**
 * Simple swing-arc geometry: the club head moves on a circle of radius
 * ARC_RADIUS_M in a plane tilted PLANE_DEG up from the ground. Used to correct
 * the down-the-line path reading and to turn attack angle into low point.
 */
import { DEG } from "./units";

export const ARC_RADIUS_M = 1.6;
export const PLANE_DEG = 55;

/** Height of the club head above its lowest point at distance u (m) along the target line, when the bottom is at lowPoint. */
export function arcHeight(u: number, lowPoint: number): number {
  const d = Math.min(ARC_RADIUS_M, Math.abs(u - lowPoint));
  return Math.sin(PLANE_DEG * DEG) * (ARC_RADIUS_M - Math.sqrt(ARC_RADIUS_M ** 2 - d * d));
}

/** Attack angle (deg, + = hitting up) at the ball (u = 0) for a given low point. */
export function attackFromLowPoint(lowPoint: number): number {
  const d = Math.min(ARC_RADIUS_M * 0.99, Math.abs(lowPoint));
  return Math.atan((Math.sin(PLANE_DEG * DEG) * -Math.sign(lowPoint) * d) / Math.sqrt(ARC_RADIUS_M ** 2 - d * d)) / DEG;
}

/**
 * Where the bottom of the swing arc is, in metres along the target line from
 * the ball (+ = ahead of the ball, toward the target). Hitting down (negative
 * attack) puts the low point ahead of the ball. Exact inverse of
 * attackFromLowPoint on the tilted circle.
 */
export function lowPointFromAttack(attackDeg: number): number {
  const t = Math.tan(attackDeg * DEG);
  return (-ARC_RADIUS_M * t) / Math.hypot(Math.sin(PLANE_DEG * DEG), t);
}

/**
 * Attack angle from two sightings of the club head before impact, seen from
 * face-on: u = metres along the target line (0 where the face meets the ball,
 * negative behind it), h = height (m, any zero). At 60 fps the sightings are
 * ~0.6 m apart, where the arc bends a lot, so the straight line between them
 * is several degrees steeper than the path at the ball: find the low point
 * that puts both on the arc instead. Null when no arc fits.
 */
export function attackFromClubTrack(a: { u: number; h: number }, b: { u: number; h: number }): number | null {
  if (!(b.u > a.u) || a.u < -ARC_RADIUS_M) return null;
  const slope = (b.h - a.h) / (b.u - a.u);
  const slopeFor = (lp: number) => (arcHeight(b.u, lp) - arcHeight(a.u, lp)) / (b.u - a.u);
  // the chord gets steeper (more downward) as the low point moves toward the target
  let lo = -0.6, hi = 0.6;
  if (slope > slopeFor(lo) || slope < slopeFor(hi)) return null;
  for (let i = 0; i < 50; i++) {
    const mid = (lo + hi) / 2;
    if (slopeFor(mid) > slope) lo = mid;
    else hi = mid;
  }
  return attackFromLowPoint((lo + hi) / 2);
}

/**
 * Rough distance of the strike from the face's sweet spot, in mm, from how
 * far smash factor falls short of what a centred strike with this club gives.
 * A rule of thumb from launch-monitor testing: about 1% ball speed is lost
 * for every 2 mm off centre. Says nothing about toe vs heel or high vs low.
 */
export const BALL_SPEED_LOSS_PER_MM = 0.005;
export function strikeOffsetMm(smash: number, refSmash: number): number {
  const loss = Math.max(0, 1 - smash / refSmash);
  return Math.min(30, loss / BALL_SPEED_LOSS_PER_MM);
}
