/**
 * Club reference data. Speeds/launch/spin are the widely published TrackMan
 * PGA Tour averages; wedges past PW are approximate. These are used as
 * baselines for every *estimated* number (spin, club speed fallback, D-plane
 * weighting), scaled by what the cameras actually measure.
 */
export interface Club {
  id: string;
  name: string;
  loft: number; // static loft, degrees
  refClubMph: number;
  refAttackDeg: number; // negative = hitting down
  refBallMph: number;
  refLaunchDeg: number;
  refSpinRpm: number;
  refCarryYd: number;
}

export const CLUBS: Club[] = [
  { id: "D", name: "Driver", loft: 10.5, refClubMph: 113, refAttackDeg: -1.3, refBallMph: 167, refLaunchDeg: 10.9, refSpinRpm: 2686, refCarryYd: 275 },
  { id: "3W", name: "3 Wood", loft: 15, refClubMph: 107, refAttackDeg: -2.9, refBallMph: 158, refLaunchDeg: 9.2, refSpinRpm: 3655, refCarryYd: 243 },
  { id: "5W", name: "5 Wood", loft: 18, refClubMph: 103, refAttackDeg: -3.3, refBallMph: 152, refLaunchDeg: 9.4, refSpinRpm: 4350, refCarryYd: 230 },
  { id: "H", name: "Hybrid", loft: 21, refClubMph: 100, refAttackDeg: -3.5, refBallMph: 146, refLaunchDeg: 10.2, refSpinRpm: 4437, refCarryYd: 225 },
  { id: "3i", name: "3 Iron", loft: 21, refClubMph: 98, refAttackDeg: -3.1, refBallMph: 142, refLaunchDeg: 10.4, refSpinRpm: 4630, refCarryYd: 212 },
  { id: "4i", name: "4 Iron", loft: 24, refClubMph: 96, refAttackDeg: -3.4, refBallMph: 137, refLaunchDeg: 11.0, refSpinRpm: 4836, refCarryYd: 203 },
  { id: "5i", name: "5 Iron", loft: 27, refClubMph: 94, refAttackDeg: -3.7, refBallMph: 132, refLaunchDeg: 12.1, refSpinRpm: 5361, refCarryYd: 194 },
  { id: "6i", name: "6 Iron", loft: 30, refClubMph: 92, refAttackDeg: -4.1, refBallMph: 127, refLaunchDeg: 14.1, refSpinRpm: 6231, refCarryYd: 183 },
  { id: "7i", name: "7 Iron", loft: 34, refClubMph: 90, refAttackDeg: -4.3, refBallMph: 120, refLaunchDeg: 16.3, refSpinRpm: 7097, refCarryYd: 172 },
  { id: "8i", name: "8 Iron", loft: 38, refClubMph: 87, refAttackDeg: -4.5, refBallMph: 115, refLaunchDeg: 18.1, refSpinRpm: 7998, refCarryYd: 160 },
  { id: "9i", name: "9 Iron", loft: 42, refClubMph: 85, refAttackDeg: -4.7, refBallMph: 109, refLaunchDeg: 20.4, refSpinRpm: 8647, refCarryYd: 148 },
  { id: "PW", name: "Pitching Wedge", loft: 46, refClubMph: 83, refAttackDeg: -5.0, refBallMph: 102, refLaunchDeg: 24.2, refSpinRpm: 9304, refCarryYd: 136 },
  { id: "GW", name: "Gap Wedge", loft: 50, refClubMph: 80, refAttackDeg: -5.0, refBallMph: 93, refLaunchDeg: 27, refSpinRpm: 9700, refCarryYd: 120 },
  { id: "SW", name: "Sand Wedge", loft: 56, refClubMph: 77, refAttackDeg: -5.0, refBallMph: 84, refLaunchDeg: 31, refSpinRpm: 10000, refCarryYd: 100 },
];

export function clubById(id: string): Club {
  return CLUBS.find((c) => c.id === id) ?? CLUBS[0];
}

export const refSmash = (c: Club) => c.refBallMph / c.refClubMph;

/**
 * Share of start direction (or launch angle) set by the face rather than the
 * path. ~0.85 for a driver, falling to ~0.70 for wedges (more loft = more
 * glancing contact).
 */
export function faceWeight(c: Club): number {
  const t = Math.min(1, Math.max(0, (c.loft - 10) / (56 - 10)));
  return 0.86 - 0.16 * t;
}
