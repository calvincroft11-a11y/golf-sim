/**
 * Merge the face-on and down-the-line measurements into one shot.
 */
import { clubById, refSmash } from "./clubs";
import { airDensity, DEFAULT_CONDITIONS, FIRMNESS } from "./air";
import { simulate } from "./flight";
import { estimateImpact } from "./impact";
import { classifyShot, curveOffStartLine } from "./shape";
import { ARC_RADIUS_M, lowPointFromAttack, PLANE_DEG, strikeOffsetMm } from "./swing";
import { DEG } from "./units";
import type { DtlMeasurement, FaceOnMeasurement, Metric, Settings, ShotResult, Source } from "../types";

const m = (value: number, source: Source): Metric => ({ value, source });

function fitSlope(points: { x: number; y: number }[]): number {
  if (points.length === 1) return points[0].y / points[0].x; // through the origin (ball's start)
  const mx = points.reduce((s, p) => s + p.x, 0) / points.length;
  const my = points.reduce((s, p) => s + p.y, 0) / points.length;
  let num = 0, den = 0;
  for (const p of points) {
    num += (p.x - mx) * (p.y - my);
    den += (p.x - mx) ** 2;
  }
  return den > 1e-9 ? num / den : my / mx;
}

/** Horizontal start direction (deg, + right) from the DTL ball track. */
export function dtlDirection(dtl: DtlMeasurement, forwardSpeed: number): number | null {
  const pts = dtl.ball
    .map((b) => {
      const d = forwardSpeed * b.dt; // metres travelled toward the target
      return { x: d, y: (b.offPx * (dtl.z0 + d)) / dtl.fpx };
    })
    .filter((p) => p.x > 0.05);
  if (!pts.length) return null;
  return Math.atan(fitSlope(pts)) / DEG;
}

/** Club path (deg, + right) from where the club head was just before impact. */
export function dtlPath(dtl: DtlMeasurement, clubSpeed: number, hand: "right" | "left"): number | null {
  const insideSign = hand === "right" ? -1 : 1; // golfer's side of the target line
  const angles: number[] = [];
  for (const c of dtl.club) {
    const x = clubSpeed * c.tau; // metres behind the ball
    if (x < 0.05 || x > 1.2) continue;
    const lat = (c.offPx * Math.max(0.3, dtl.z0 - x)) / dtl.fpx;
    // On a square path the head still approaches from slightly inside because
    // the swing is an arc; remove that sag before reading the path.
    const sag = ((x * x) / (2 * ARC_RADIUS_M)) * Math.cos(PLANE_DEG * DEG);
    const adjusted = lat - insideSign * sag;
    angles.push(Math.atan2(-adjusted, x) / DEG);
  }
  if (!angles.length) return null;
  angles.sort((a, b) => a - b);
  const median = angles[Math.floor(angles.length / 2)];
  return Math.max(-15, Math.min(15, median));
}

export function combineShot(fo: FaceOnMeasurement, dtl: DtlMeasurement | null, settings: Settings): ShotResult {
  const club = clubById(settings.club);
  const notes: string[] = [];
  const lp = fo.launchDeg * DEG;
  const vF = fo.ballSpeedPlanar * Math.cos(lp); // toward target
  const vV = fo.ballSpeedPlanar * Math.sin(lp); // up

  let direction: Metric = m(0, "assumed");
  if (dtl) {
    const h = dtlDirection(dtl, vF);
    if (h !== null && Math.abs(h) < 25) direction = m(h, "measured");
    else notes.push(h === null ? "Down-the-line camera didn't catch the ball — start direction assumed straight." : "Down-the-line reading was implausible — start direction assumed straight.");
  } else {
    notes.push("No down-the-line camera — start direction and path assumed straight, so face reads square.");
  }

  const tanH = Math.tan(direction.value * DEG);
  const vHoriz = vF * Math.sqrt(1 + tanH * tanH);
  const ballSpeed = Math.hypot(vHoriz, vV);
  const launch = Math.atan2(vV, vHoriz) / DEG;
  const speedSrc: Source = "measured";
  if (!fo.impactFromClub && fo.ballDetections < 2) notes.push("Ball seen in only one frame without a club track — ball speed is less certain.");

  const clubForPath = fo.clubSpeed ?? ballSpeed / (club.refBallMph / club.refClubMph);
  let path: Metric = m(0, "assumed");
  if (dtl) {
    const p = dtlPath(dtl, clubForPath, settings.hand);
    if (p !== null) path = m(p, "estimated");
    else notes.push("Club head not tracked through impact on the down-the-line camera — path assumed 0°.");
  }

  const imp = estimateImpact({
    club,
    hand: settings.hand,
    ballSpeed: m(ballSpeed, speedSrc),
    launchDeg: m(launch, "measured"),
    directionDeg: direction,
    pathDeg: path,
    clubSpeed: fo.clubSpeed,
    attackDeg: fo.attackDeg ?? null,
  });
  notes.push(...imp.notes);

  const cond = settings.conditions ?? DEFAULT_CONDITIONS;
  if (Math.abs(cond.altitudeM) > 30 || Math.abs(cond.tempC - DEFAULT_CONDITIONS.tempC) > 3 || cond.firmness !== "normal")
    notes.push(
      `Simulated at ${Math.round(cond.altitudeM / 0.3048).toLocaleString()} ft, ${Math.round(cond.tempC * 1.8 + 32)} °F, ${cond.firmness} ground.`,
    );
  const flight = simulate(
    {
      ballSpeed,
      launchDeg: launch,
      directionDeg: direction.value,
      spinRpm: imp.spinRpm.value,
      spinAxisDeg: imp.spinAxisDeg.value,
    },
    { airDensity: airDensity(cond.altitudeM, cond.tempC), groundFirmness: FIRMNESS[cond.firmness] ?? 1 },
  );

  const land = flight.points[flight.landIndex];
  const curve = curveOffStartLine(land[0], land[2], direction.value);
  const shape = classifyShot(direction.value, curve, flight.carry, settings.hand);
  // Shape follows start direction and face-to-path; with neither measured it's only the default.
  const shapeSrc: Source = direction.source === "measured" ? "simulated" : "assumed";

  const tempo = fo.tempo ?? dtl?.tempo ?? null;

  return {
    at: new Date().toISOString(),
    club: club.id,
    hand: settings.hand,
    ballSpeed: m(ballSpeed, speedSrc),
    clubSpeed: imp.clubSpeed,
    smash: imp.smash,
    launchDeg: m(launch, "measured"),
    directionDeg: direction,
    pathDeg: path,
    faceDeg: imp.faceDeg,
    faceToPathDeg: imp.faceToPathDeg,
    faceLabel: imp.faceLabel,
    attackDeg: imp.attackDeg,
    spinRpm: imp.spinRpm,
    spinAxisDeg: imp.spinAxisDeg,
    carry: m(flight.carry, "simulated"),
    total: m(flight.total, "simulated"),
    apex: m(flight.apex, "simulated"),
    offline: m(flight.offlineTotal, "simulated"),
    descentDeg: m(flight.descentDeg, "simulated"),
    flightTime: flight.flightTime,
    carryOffline: m(flight.offlineCarry, "simulated"),
    curve: m(curve, shapeSrc),
    apexDist: m(flight.apexDist, "simulated"),
    shape: { ...shape, source: shapeSrc },
    dynamicLoftDeg: m(imp.dynamicLoftDeg, "estimated"),
    spinLoftDeg: m(imp.spinLoftDeg, "estimated"),
    lowPoint: m(lowPointFromAttack(imp.attackDeg.value), imp.attackDeg.source),
    strikeOffsetMm:
      imp.smash.source === "measured" ? m(strikeOffsetMm(imp.smash.value, refSmash(club)), "estimated") : m(0, "assumed"),
    tempo: tempo ? { ...tempo, ratio: m(tempo.backswing / tempo.downswing, "measured") } : undefined,
    conditions: cond,
    trajectory: flight.points.map((p) => [round(p[0]), round(p[1]), round(p[2])]),
    landIndex: flight.landIndex,
    notes,
  };
}

const round = (x: number) => Math.round(x * 100) / 100;
