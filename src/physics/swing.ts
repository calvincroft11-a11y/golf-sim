/**
 * Simple swing-arc geometry: the club head moves on a circle of radius
 * ARC_RADIUS_M in a plane tilted PLANE_DEG up from the ground. Used to correct
 * the down-the-line path reading and to turn attack angle into low point.
 */
import { DEG } from "./units";

export const ARC_RADIUS_M = 1.6;
export const PLANE_DEG = 55;

/**
 * Where the bottom of the swing arc is, in metres along the target line from
 * the ball (+ = ahead of the ball, toward the target). Hitting down (negative
 * attack) puts the low point ahead of the ball.
 *
 * On the tilted circle, the club's vertical slope at distance s before the
 * bottom is about sin(plane)·s/R, so attack = −atan(sin(plane)·d/R).
 */
export function lowPointFromAttack(attackDeg: number): number {
  return (-ARC_RADIUS_M * Math.tan(attackDeg * DEG)) / Math.sin(PLANE_DEG * DEG);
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
