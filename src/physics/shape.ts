/**
 * Shot shape: where the ball started (push / straight / pull) and how it
 * curved off that start line (draw / fade / hook / slice), named from the
 * golfer's point of view so left-handers get the mirror-image names.
 */
import { DEG } from "./units";
import type { Hand } from "../types";

export type StartLine = "push" | "straight" | "pull";
export type Curve = "straight" | "draw" | "fade" | "hook" | "slice";

export interface ShotShape {
  start: StartLine;
  curve: Curve;
  label: string; // e.g. "Push draw", "Straight", "Slice"
}

/** Start direction within this of the target counts as straight. */
export const START_STRAIGHT_DEG = 2;
/** Curve below this share of carry counts as straight; above the second it's a hook/slice. */
export const CURVE_STRAIGHT = 0.03;
export const CURVE_BIG = 0.08;

/**
 * How far the landing spot is from the start line, in metres, + = right of it.
 * Start line: from the tee at directionDeg (+ = right). Point: x toward target, z right.
 */
export function curveOffStartLine(landX: number, landZ: number, directionDeg: number): number {
  const d = directionDeg * DEG;
  return landZ * Math.cos(d) - landX * Math.sin(d);
}

export function classifyShot(directionDeg: number, curveM: number, carryM: number, hand: Hand): ShotShape {
  // + = toward the golfer's "push" side (right for a right-hander)
  const side = hand === "right" ? 1 : -1;
  const dir = directionDeg * side;
  const start: StartLine = Math.abs(dir) < START_STRAIGHT_DEG ? "straight" : dir > 0 ? "push" : "pull";

  const share = Math.abs(curveM) / Math.max(1, carryM);
  // curving toward the push side is a fade/slice
  const away = curveM * side > 0;
  const curve: Curve = share < CURVE_STRAIGHT ? "straight" : share < CURVE_BIG ? (away ? "fade" : "draw") : away ? "slice" : "hook";

  let label: string;
  if (start === "straight") label = curve === "straight" ? "Straight" : cap(curve);
  else label = curve === "straight" ? cap(start) : `${cap(start)} ${curve}`;
  return { start, curve, label };
}

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
