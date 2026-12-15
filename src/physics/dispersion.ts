/**
 * Shot-to-shot spread of landing spots for one club over a session.
 */
import type { ShotResult } from "../types";

export interface Dispersion {
  club: string;
  n: number;
  carryMean: number; // m
  carrySd: number; // m
  offlineMean: number; // m at landing, + = right
  offlineSd: number;
  width: number; // m, left-most to right-most landing
  depth: number; // m, shortest to longest carry
}

/** Where the ball first landed, + = right. Older saved shots only stored the resting spot. */
export function landingOffline(s: ShotResult): number {
  return s.carryOffline?.value ?? s.trajectory[s.landIndex]?.[2] ?? s.offline.value;
}

function meanSd(xs: number[]): [number, number] {
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const v = xs.length > 1 ? xs.reduce((a, x) => a + (x - mean) ** 2, 0) / (xs.length - 1) : 0;
  return [mean, Math.sqrt(v)];
}

export function dispersionFor(shots: ShotResult[], club: string): Dispersion | null {
  const own = shots.filter((s) => s.club === club);
  if (!own.length) return null;
  const carries = own.map((s) => s.carry.value);
  const offs = own.map(landingOffline);
  const [carryMean, carrySd] = meanSd(carries);
  const [offlineMean, offlineSd] = meanSd(offs);
  return {
    club,
    n: own.length,
    carryMean,
    carrySd,
    offlineMean,
    offlineSd,
    width: Math.max(...offs) - Math.min(...offs),
    depth: Math.max(...carries) - Math.min(...carries),
  };
}

/** One entry per club hit, in the order clubs were first seen (newest shot first). */
export function dispersionByClub(shots: ShotResult[]): Dispersion[] {
  const clubs = [...new Set(shots.map((s) => s.club))];
  return clubs.map((c) => dispersionFor(shots, c)!).filter(Boolean);
}
