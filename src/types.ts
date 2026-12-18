import type { Vec3 } from "./physics/flight";
import type { Tempo } from "./vision/tempo";
import type { Conditions } from "./physics/air";

export type CameraRole = "faceon" | "dtl";
export type Hand = "right" | "left";
export type Source = "measured" | "estimated" | "assumed" | "simulated";

export interface Metric {
  value: number;
  source: Source;
}

/** Face-on camera: sees forward + vertical motion in the plane of the target line. */
export interface FaceOnMeasurement {
  role: "faceon";
  ballSpeedPlanar: number; // m/s, in the camera's image plane
  launchDeg: number; // vertical
  clubSpeed: number | null; // m/s, from club-head tracking, null if not seen
  impactFromClub: boolean; // impact time interpolated from the club (better) vs frame midpoint
  ballDetections: number;
  fps: number;
  /** from the club sole's last two sightings before impact; null when it wasn't seen in both */
  attackDeg?: number | null;
  tempo?: Tempo | null;
  /** When the club hit the ball, ms on the server's clock (both cameras share it); absent before clock sync. */
  impactAt?: number | null;
}

/**
 * Down-the-line camera: sees sideways motion relative to the target line.
 * Raw pixel offsets are sent so the hub can convert them to metres using the
 * face-on camera's speeds (the DTL view can't see depth on its own).
 */
export interface DtlMeasurement {
  role: "dtl";
  /** ball after impact: seconds since (estimated) impact, signed px right of target line */
  ball: { dt: number; offPx: number }[];
  /** club before impact: seconds before (estimated) impact, signed px right of target line */
  club: { tau: number; offPx: number }[];
  z0: number; // m, camera-to-ball distance (from apparent ball size)
  fpx: number; // focal length, px (full-resolution video pixels)
  fps: number;
  tempo?: Tempo | null;
  impactAt?: number | null; // as FaceOnMeasurement.impactAt
}

export type Measurement = FaceOnMeasurement | DtlMeasurement;

export interface Settings {
  club: string;
  hand: Hand;
  conditions?: Conditions; // default: sea level, 72.5 °F, normal ground
}

export interface ShotResult {
  id?: number; // database row, once saved
  uid?: string; // the hub's own id for the shot, so a retried save isn't stored twice
  at: string; // ISO time
  club: string;
  hand: Hand;
  ballSpeed: Metric; // m/s
  clubSpeed: Metric;
  smash: Metric;
  launchDeg: Metric;
  directionDeg: Metric; // + = right
  pathDeg: Metric; // + = right (in-to-out for a right-hander)
  faceDeg: Metric; // to target, + = right
  faceToPathDeg: Metric;
  faceLabel: "open" | "square" | "closed";
  attackDeg: Metric;
  spinRpm: Metric;
  spinAxisDeg: Metric; // + = curves right
  carry: Metric; // m
  total: Metric;
  apex: Metric;
  offline: Metric; // m at rest, + = right
  descentDeg: Metric;
  flightTime: number;
  // Added later: shots saved before these existed don't have them.
  carryOffline?: Metric; // m where the ball first lands, + = right
  curve?: Metric; // m, landing spot off the start line, + = right
  apexDist?: Metric; // m downrange of the apex
  shape?: { start: "push" | "straight" | "pull"; curve: "straight" | "draw" | "fade" | "hook" | "slice"; label: string; source: Source };
  dynamicLoftDeg?: Metric;
  spinLoftDeg?: Metric;
  lowPoint?: Metric; // m along the target line from the ball, + = ahead (toward target)
  strikeOffsetMm?: Metric; // distance from the sweet spot, direction unknown
  tempo?: { backswing: number; downswing: number; ratio: Metric };
  conditions?: Conditions; // what the flight was simulated in
  trajectory: Vec3[];
  landIndex: number;
  notes: string[];
}
