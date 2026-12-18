/**
 * Golf ball flight: RK4 integration of gravity + drag + Magnus lift, then a
 * simple bounce-and-roll model.
 *
 * Frame: x = toward target, y = up, z = right of target (metres, seconds).
 */
import { DEG } from "./units";

export type Vec3 = [number, number, number];

export interface LaunchConditions {
  ballSpeed: number; // m/s
  launchDeg: number; // vertical launch angle
  directionDeg: number; // horizontal start direction, + = right
  spinRpm: number; // total spin
  spinAxisDeg: number; // + = axis tilted right = fade/slice curvature
}

export interface FlightResult {
  carry: number; // m, along the ground from tee to landing
  total: number; // m, after bounce and roll
  apex: number; // m
  apexDist: number; // m, ground distance from the tee to the point below the apex
  apexTime: number; // s
  offlineCarry: number; // m, + = right
  offlineTotal: number;
  flightTime: number; // s
  descentDeg: number;
  points: Vec3[]; // sampled trajectory (air + ground), ~every 20 ms
  landIndex: number; // index in points where the ball first lands
}

const MASS = 0.04593; // kg
const RADIUS = 0.021335; // m
const AREA = Math.PI * RADIUS * RADIUS;
const RHO = 1.194; // kg/m^3: dry air at sea level, 22.5 °C — what AERO was fitted at
const G = 9.81;
const SPIN_DECAY_S = 24; // spin e-folding time

/** Drag and lift coefficients as functions of spin factor S = r·ω/v. */
// Fitted so the TrackMan tour-average launch data reproduces published carries (see tests/flight.test.ts).
export const AERO = { cd0: 0.2, cdV: 0, cdS: 0.3, clA: 0.4, clP: 0.4 };
export function aeroCoefficients(speed: number, spinRadS: number): { cd: number; cl: number } {
  const s = speed > 0.1 ? (RADIUS * spinRadS) / speed : 0;
  // drag falls a little at higher speed (Reynolds number effect)
  const cd = AERO.cd0 + AERO.cdV * Math.max(-1, Math.min(1, (60 - speed) / 30)) + AERO.cdS * s;
  const cl = s > 0 ? AERO.clA * Math.pow(s, AERO.clP) : 0;
  return { cd, cl };
}

const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);

/**
 * Split total spin into backspin (about the horizontal axis, gives lift) and
 * sidespin (about the vertical axis, curves the ball; + = curves right).
 */
export function spinComponents(spinRpm: number, spinAxisDeg: number): { backspin: number; sidespin: number } {
  return { backspin: spinRpm * Math.cos(spinAxisDeg * DEG), sidespin: spinRpm * Math.sin(spinAxisDeg * DEG) };
}

/** Unit spin axis for backspin tilted by spinAxisDeg (+ = right-curving). */
export function spinAxisVector(directionDeg: number, spinAxisDeg: number): Vec3 {
  // Pure backspin for a ball heading +x is ω along +z. Rotate about the
  // direction of travel by the tilt, then about y by the start direction.
  const tilt = spinAxisDeg * DEG;
  const dir = directionDeg * DEG;
  // tilt: positive tilt must push the ball right (+z). Lift ∝ ω × v; with
  // v = +x, ω = (0, -sin t, cos t) gives force (0, cos t, sin t) → right. ✓
  const wx = 0, wy = -Math.sin(tilt), wz = Math.cos(tilt);
  // rotate about y by -dir? start direction + = right = +z, i.e. v = (cos d, 0, sin d)
  // rotation about y taking +x to (cos d, 0, sin d): x' = x cos d - z sin d, z' = x sin d + z cos d
  return [wx * Math.cos(dir) - wz * Math.sin(dir), wy, wx * Math.sin(dir) + wz * Math.cos(dir)];
}

export function simulate(lc: LaunchConditions, opts: { dt?: number; groundFirmness?: number; airDensity?: number } = {}): FlightResult {
  const dt = opts.dt ?? 0.002;
  const rho = opts.airDensity ?? RHO;
  const v0 = lc.ballSpeed;
  const la = lc.launchDeg * DEG;
  const dir = lc.directionDeg * DEG;
  let pos: Vec3 = [0, RADIUS, 0];
  let vel: Vec3 = [v0 * Math.cos(la) * Math.cos(dir), v0 * Math.sin(la), v0 * Math.cos(la) * Math.sin(dir)];
  const axis = spinAxisVector(lc.directionDeg, lc.spinAxisDeg);
  const omega0 = (lc.spinRpm * 2 * Math.PI) / 60;

  const accel = (v: Vec3, t: number): Vec3 => {
    const sp = norm(v);
    const w = omega0 * Math.exp(-t / SPIN_DECAY_S);
    const { cd, cl } = aeroCoefficients(sp, w);
    const k = (0.5 * rho * AREA * sp) / MASS;
    // lift direction: ω̂ × v̂, magnitude Cl
    const l = cross(axis, v);
    const ln = norm(l) || 1;
    return [
      -k * cd * v[0] + (k * cl * sp * l[0]) / ln,
      -G - k * cd * v[1] + (k * cl * sp * l[1]) / ln,
      -k * cd * v[2] + (k * cl * sp * l[2]) / ln,
    ];
  };

  const points: Vec3[] = [[0, 0, 0]];
  let t = 0;
  let apex = 0;
  let apexDist = 0;
  let apexTime = 0;
  let sampleT = 0;
  let prevPos = pos;
  let prevVel = vel;
  while (t < 20) {
    // RK4 on (pos, vel)
    const a1 = accel(vel, t);
    const v2: Vec3 = [vel[0] + (a1[0] * dt) / 2, vel[1] + (a1[1] * dt) / 2, vel[2] + (a1[2] * dt) / 2];
    const a2 = accel(v2, t + dt / 2);
    const v3: Vec3 = [vel[0] + (a2[0] * dt) / 2, vel[1] + (a2[1] * dt) / 2, vel[2] + (a2[2] * dt) / 2];
    const a3 = accel(v3, t + dt / 2);
    const v4: Vec3 = [vel[0] + a3[0] * dt, vel[1] + a3[1] * dt, vel[2] + a3[2] * dt];
    const a4 = accel(v4, t + dt);
    prevPos = pos;
    prevVel = vel;
    pos = [
      pos[0] + (dt / 6) * (vel[0] + 2 * v2[0] + 2 * v3[0] + v4[0]),
      pos[1] + (dt / 6) * (vel[1] + 2 * v2[1] + 2 * v3[1] + v4[1]),
      pos[2] + (dt / 6) * (vel[2] + 2 * v2[2] + 2 * v3[2] + v4[2]),
    ];
    vel = [
      vel[0] + (dt / 6) * (a1[0] + 2 * a2[0] + 2 * a3[0] + a4[0]),
      vel[1] + (dt / 6) * (a1[1] + 2 * a2[1] + 2 * a3[1] + a4[1]),
      vel[2] + (dt / 6) * (a1[2] + 2 * a2[2] + 2 * a3[2] + a4[2]),
    ];
    t += dt;
    if (pos[1] > apex) {
      apex = pos[1];
      apexDist = Math.hypot(pos[0], pos[2]);
      apexTime = t;
    }
    if (pos[1] < RADIUS && vel[1] < 0) break;
    if (t - sampleT >= 0.02) {
      points.push([pos[0], pos[1] - RADIUS, pos[2]]);
      sampleT = t;
    }
  }
  // interpolate landing
  const f = (prevPos[1] - RADIUS) / (prevPos[1] - pos[1] || 1);
  const land: Vec3 = [
    prevPos[0] + (pos[0] - prevPos[0]) * f,
    0,
    prevPos[2] + (pos[2] - prevPos[2]) * f,
  ];
  const vLand: Vec3 = [
    prevVel[0] + (vel[0] - prevVel[0]) * f,
    prevVel[1] + (vel[1] - prevVel[1]) * f,
    prevVel[2] + (vel[2] - prevVel[2]) * f,
  ];
  const flightTime = t - dt + dt * f;
  points.push(land);
  const landIndex = points.length - 1;
  const hSpeed = Math.hypot(vLand[0], vLand[2]);
  const descentDeg = Math.atan2(-vLand[1], hSpeed) / DEG;

  // --- bounce and roll (deliberately simple) ---
  const firm = opts.groundFirmness ?? 1;
  const spinAtLand = lc.spinRpm * Math.exp(-flightTime / SPIN_DECAY_S);
  const heading: Vec3 = hSpeed > 0 ? [vLand[0] / hSpeed, 0, vLand[2] / hSpeed] : [1, 0, 0];
  // steep landings and high spin kill horizontal speed
  const retain = Math.max(0, (0.72 - 0.55 * Math.sin(descentDeg * DEG) - spinAtLand / 40000) * firm);
  let hv = hSpeed * retain;
  let vy = -vLand[1] * 0.3 * firm;
  let p: Vec3 = [...land];
  // bounces
  for (let b = 0; b < 3 && vy > 0.8; b++) {
    const tb = (2 * vy) / G;
    const steps = Math.max(2, Math.round(tb / 0.04));
    for (let i = 1; i <= steps; i++) {
      const tt = (tb * i) / steps;
      points.push([p[0] + heading[0] * hv * tt, vy * tt - 0.5 * G * tt * tt, p[2] + heading[2] * hv * tt]);
    }
    p = [p[0] + heading[0] * hv * tb, 0, p[2] + heading[2] * hv * tb];
    hv *= 0.8;
    vy *= 0.35;
  }
  // roll: constant deceleration (rolling resistance on fairway)
  const decel = 1.1 / firm;
  const rollDist = (hv * hv) / (2 * decel);
  const rollSteps = Math.max(1, Math.round(rollDist / 0.5));
  for (let i = 1; i <= rollSteps; i++) {
    const d = (rollDist * i) / rollSteps;
    points.push([p[0] + heading[0] * d, 0, p[2] + heading[2] * d]);
  }
  const end = points[points.length - 1];

  return {
    carry: Math.hypot(land[0], land[2]),
    total: Math.hypot(end[0], end[2]),
    apex: Math.max(0, apex - RADIUS),
    apexDist,
    apexTime,
    offlineCarry: land[2],
    offlineTotal: end[2],
    flightTime,
    descentDeg,
    points,
    landIndex,
  };
}
