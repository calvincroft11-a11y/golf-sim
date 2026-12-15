/**
 * Fake camera measurements for a plausible shot with the chosen club, so the
 * whole pipeline (combine → physics → 3D → history) can be tried without
 * hitting a ball. Builds the same raw data the two cameras would send.
 */
import { clubById, faceWeight } from "./physics/clubs";
import { toMps } from "./physics/units";
import type { DtlMeasurement, FaceOnMeasurement, Hand } from "./types";

const DEG = Math.PI / 180;
const rnd = (a: number, b: number) => a + Math.random() * (b - a);

export function fakeMeasurements(clubId: string, hand: Hand, opts: { faceDeg?: number; pathDeg?: number } = {}) {
  const club = clubById(clubId);
  const ball = toMps(club.refBallMph) * rnd(0.82, 1.02);
  const clubSpeed = (ball / (club.refBallMph / club.refClubMph)) * rnd(0.97, 1.03);
  const launch = club.refLaunchDeg + rnd(-2.5, 2.5);
  const path = opts.pathDeg ?? rnd(-4, 4);
  const face = opts.faceDeg ?? path + rnd(-3, 3);
  const k = faceWeight(club);
  const direction = k * face + (1 - k) * path;

  // The face-on camera only sees the forward and vertical parts of the ball's velocity.
  const vFwd = ball * Math.cos(launch * DEG) * Math.cos(direction * DEG);
  const vUp = ball * Math.sin(launch * DEG);
  const fo: FaceOnMeasurement = {
    role: "faceon",
    ballSpeedPlanar: Math.hypot(vFwd, vUp),
    launchDeg: Math.atan2(vUp, vFwd) / DEG,
    clubSpeed,
    impactFromClub: true,
    ballDetections: 2,
    fps: 60,
    tempo: (() => {
      const backswing = rnd(0.7, 0.95);
      return { backswing, downswing: backswing / rnd(2.6, 3.4) };
    })(),
  };

  const z0 = 2.5, fpx = 1000;
  const insideSign = hand === "right" ? -1 : 1;
  const dtl: DtlMeasurement = {
    role: "dtl",
    ball: [0.012, 0.029].map((dt) => {
      const d = vFwd * dt;
      return { dt, offPx: (d * Math.tan(direction * DEG) * fpx) / (z0 + d) };
    }),
    club: [0.012, 0.028].map((tau) => {
      const x = clubSpeed * tau;
      const sag = ((x * x) / (2 * 1.6)) * Math.cos(55 * DEG);
      const lat = -x * Math.tan(path * DEG) + insideSign * sag;
      return { tau, offPx: (lat * fpx) / (z0 - x) };
    }),
    z0,
    fpx,
    fps: 60,
  };
  return { fo, dtl, truth: { ball, clubSpeed, launch, path, face, direction } };
}
