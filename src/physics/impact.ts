/**
 * Turns what the cameras measured into a full set of launch numbers.
 * Face angle comes from the D-plane relationship between start direction and
 * club path; spin is scaled from tour reference data by the measured launch
 * and speed. Both are estimates — they are labeled as such in the UI.
 */
import { Club, faceWeight, refSmash } from "./clubs";
import { DEG } from "./units";
import type { Hand, Metric, Source } from "../types";

const m = (value: number, source: Source): Metric => ({ value, source });

export interface ImpactInput {
  club: Club;
  hand: Hand;
  ballSpeed: Metric; // m/s
  launchDeg: Metric;
  directionDeg: Metric; // + right
  pathDeg: Metric; // + right
  clubSpeed: number | null; // measured m/s, if any
  attackDeg?: number | null; // from the face-on club track, if it was seen
}

export interface ImpactOutput {
  clubSpeed: Metric;
  smash: Metric;
  faceDeg: Metric;
  faceToPathDeg: Metric;
  faceLabel: "open" | "square" | "closed";
  attackDeg: Metric;
  dynamicLoftDeg: number;
  spinLoftDeg: number;
  spinRpm: Metric;
  spinAxisDeg: Metric;
  notes: string[];
}

/** Below this, the face reads as square. */
export const SQUARE_TOLERANCE_DEG = 1.5;

export function faceLabelFor(faceDeg: number, hand: Hand): "open" | "square" | "closed" {
  if (Math.abs(faceDeg) < SQUARE_TOLERANCE_DEG) return "square";
  // A right-hander's face pointing right of target is open; mirror for lefties.
  const right = faceDeg > 0;
  return right === (hand === "right") ? "open" : "closed";
}

export function estimateImpact(inp: ImpactInput): ImpactOutput {
  const { club } = inp;
  const notes: string[] = [];
  const ball = inp.ballSpeed.value;

  // --- club speed ---
  let clubSpeed: Metric;
  const smashRef = refSmash(club);
  if (inp.clubSpeed && ball / inp.clubSpeed > 1.0 && ball / inp.clubSpeed < 1.58) {
    clubSpeed = m(inp.clubSpeed, "measured");
  } else {
    if (inp.clubSpeed) notes.push("Club-head track didn't match the ball speed; club speed estimated from smash factor instead.");
    clubSpeed = m(ball / smashRef, "estimated");
  }
  const smash = m(ball / clubSpeed.value, clubSpeed.source === "measured" ? "measured" : "estimated");

  // --- face angle via D-plane: start ≈ k·face + (1-k)·path ---
  const k = faceWeight(club);
  const path = inp.pathDeg.value;
  const face = (inp.directionDeg.value - (1 - k) * path) / k;
  const faceSrc: Source = inp.directionDeg.source === "measured" ? "estimated" : "assumed";
  const ftp = face - path;

  // --- vertical: launch ≈ k·dynamicLoft + (1-k)·attack ---
  // From the club sole's last two sightings when the face-on camera caught
  // both; otherwise the club's typical value.
  const attackSeen = typeof inp.attackDeg === "number" && Number.isFinite(inp.attackDeg);
  const attack = attackSeen ? inp.attackDeg! : club.refAttackDeg;
  const dl = (inp.launchDeg.value - (1 - k) * attack) / k;
  const dlRef = (club.refLaunchDeg - (1 - k) * club.refAttackDeg) / k;
  const spinLoft = Math.max(2, dl - attack);
  const spinLoftRef = dlRef - club.refAttackDeg;
  const refClub = club.refClubMph * 0.44704;
  let spin = club.refSpinRpm * (Math.sin(spinLoft * DEG) / Math.sin(spinLoftRef * DEG)) * (clubSpeed.value / refClub);
  spin = Math.min(12000, Math.max(800, spin));

  // --- spin axis: normal of the D-plane (club velocity × face normal) ---
  const p = path * DEG, a = attack * DEG, f = face * DEG, d = dl * DEG;
  const c = [Math.cos(a) * Math.cos(p), Math.sin(a), Math.cos(a) * Math.sin(p)];
  const n = [Math.cos(d) * Math.cos(f), Math.sin(d), Math.cos(d) * Math.sin(f)];
  const w = [c[1] * n[2] - c[2] * n[1], c[2] * n[0] - c[0] * n[2], c[0] * n[1] - c[1] * n[0]];
  const axis = Math.atan2(-w[1], Math.hypot(w[0], w[2])) / DEG;

  return {
    clubSpeed,
    smash,
    faceDeg: m(face, faceSrc),
    faceToPathDeg: m(ftp, faceSrc),
    faceLabel: faceLabelFor(face, inp.hand),
    attackDeg: m(attack, attackSeen ? "estimated" : "assumed"),
    dynamicLoftDeg: dl,
    spinLoftDeg: spinLoft,
    spinRpm: m(spin, "estimated"),
    spinAxisDeg: m(axis, "estimated"),
    notes,
  };
}
