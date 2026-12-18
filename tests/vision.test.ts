import { describe, expect, it } from "vitest";
import { ShotDetector } from "../src/vision/detector";
import { BALL_DIAMETER_MM, type Calibration } from "../src/vision/calibrate";
import { findBallAt } from "../src/vision/ball";
import type { DtlMeasurement, FaceOnMeasurement, Measurement } from "../src/types";
import { renderScene, type SceneOpts } from "./synthetic";
import { combineShot, dtlDirection } from "../src/physics/combine";
import { arcHeight, lowPointFromAttack } from "../src/physics/swing";

const DEG = Math.PI / 180;

function calibFor(role: "faceon" | "dtl", o: SceneOpts, frame0: ReturnType<typeof renderScene>[0], target: { x: number; y: number }): Calibration {
  const ball = findBallAt(frame0, { x: o.ball.x + 1, y: o.ball.y - 1 })!;
  expect(ball).not.toBeNull();
  const mmPerPx = BALL_DIAMETER_MM / (2 * ball.r);
  const fpx = o.w / 2 / Math.tan(33 * DEG);
  return { role, videoW: o.w, videoH: o.h, ball, target, roi: { x: 0, y: 0, w: o.w, h: o.h }, scale: 1, mmPerPx, fpx, z0: (fpx * BALL_DIAMETER_MM) / 2000 / ball.r };
}

function run(cal: Calibration, frames: ReturnType<typeof renderScene>): Measurement[] {
  const shots: Measurement[] = [];
  const det = new ShotDetector(cal, (m) => shots.push(m));
  for (const f of frames) det.push(f);
  return shots;
}

describe("face-on detector on synthetic video", () => {
  const r = 6;
  const mmPerPx = BALL_DIAMETER_MM / (2 * r);
  const pxPerM = 1000 / mmPerPx;
  const base = (ballMps: number, launch: number, clubMps: number, fps = 60): SceneOpts => ({
    w: 1000,
    h: 260,
    fps,
    ball: { x: 380, y: 220, r },
    ballVel: { x: ballMps * pxPerM * Math.cos(launch * DEG), y: -ballMps * pxPerM * Math.sin(launch * DEG) },
    clubVel: { x: clubMps * pxPerM, y: 0 },
    clubSize: { w: 16, h: 12 },
    impactFrame: 40.35,
    frames: 52,
    exposure: 1 / 500,
  });

  for (const [ball, launch, club] of [
    [50, 15, 36],
    [70, 11, 47],
    [38, 24, 32],
  ]) {
    it(`recovers ${ball} m/s at ${launch}° (club ${club} m/s)`, () => {
      const o = base(ball, launch, club);
      const frames = renderScene(o);
      const cal = calibFor("faceon", o, frames[0], { x: 900, y: 220 });
      const shots = run(cal, frames);
      expect(shots).toHaveLength(1);
      const m = shots[0] as FaceOnMeasurement;
      expect(Math.abs(m.ballSpeedPlanar - ball) / ball).toBeLessThan(0.06);
      expect(Math.abs(m.launchDeg - launch)).toBeLessThan(2);
      expect(m.clubSpeed).not.toBeNull();
      expect(Math.abs(m.clubSpeed! - club) / club).toBeLessThan(0.12);
    });
  }

  for (const attack of [-5, -2, 2]) {
    it(`reads a ${attack}° attack angle from a club coming in on the swing arc`, () => {
      const club = 36;
      const lp = lowPointFromAttack(attack);
      const o: SceneOpts = {
        ...base(50, 15, club),
        clubPath: (dt) => {
          const u = club * dt;
          return { x: u * pxPerM, y: -(arcHeight(u, lp) - arcHeight(0, lp)) * pxPerM };
        },
      };
      const frames = renderScene(o);
      const shots = run(calibFor("faceon", o, frames[0], { x: 900, y: 220 }), frames);
      expect(shots).toHaveLength(1);
      const m = shots[0] as FaceOnMeasurement;
      expect(m.attackDeg).not.toBeNull();
      expect(Math.abs(m.attackDeg! - attack)).toBeLessThan(1.5);
    });
  }

  it("works at 30 fps (laptop webcam) using the club to time impact", () => {
    const o = base(45, 18, 34, 30);
    o.impactFrame = 20.4;
    o.frames = 28;
    const frames = renderScene(o);
    const shots = run(calibFor("faceon", o, frames[0], { x: 900, y: 220 }), frames);
    expect(shots).toHaveLength(1);
    const m = shots[0] as FaceOnMeasurement;
    expect(Math.abs(m.ballSpeedPlanar - 45) / 45).toBeLessThan(0.12);
    expect(Math.abs(m.launchDeg - 18)).toBeLessThan(3);
  });

  it("ignores a waggle that briefly covers the ball", () => {
    const o = base(0, 0, 0);
    const frames = renderScene({ ...o, ballVel: { x: 0, y: 0 } });
    // paint something dark over the ball for two frames
    for (const k of [30, 31]) {
      const f = frames[k];
      for (let y = 210; y < 232; y++) for (let x = 370; x < 392; x++) f.data[y * f.w + x] = 25;
    }
    expect(run(calibFor("faceon", o, frames[0], { x: 900, y: 220 }), frames)).toHaveLength(0);
  });
});

describe("real-world camera conditions", () => {
  const r = 6;
  const pxPerM = 1000 / (BALL_DIAMETER_MM / (2 * r));
  const scene = (ballMps: number, exposure: number, w = 1000): SceneOpts => ({
    w,
    h: 260,
    fps: 60,
    ball: { x: 380, y: 220, r },
    ballVel: { x: ballMps * pxPerM * Math.cos(15 * DEG), y: -ballMps * pxPerM * Math.sin(15 * DEG) },
    clubVel: { x: 36 * pxPerM, y: 0 },
    clubSize: { w: 16, h: 12 },
    impactFrame: 40.35,
    frames: 52,
    exposure,
    noise: 5,
  });

  for (const exposure of [1 / 120, 1 / 60]) {
    it(`tracks a ball smeared by a 1/${1 / exposure} s indoor shutter`, () => {
      const o = scene(50, exposure);
      const frames = renderScene(o);
      const shots = run(calibFor("faceon", o, frames[0], { x: 900, y: 220 }), frames);
      expect(shots).toHaveLength(1);
      const m = shots[0] as FaceOnMeasurement;
      expect(Math.abs(m.ballSpeedPlanar - 50) / 50).toBeLessThan(0.06);
      expect(Math.abs(m.launchDeg - 15)).toBeLessThan(2);
    });
  }

  it("still finds the ball after auto-exposure darkens the picture", () => {
    const o = scene(50, 1 / 500);
    const frames = renderScene(o);
    const cal = calibFor("faceon", o, frames[0], { x: 900, y: 220 });
    for (const f of frames) for (let i = 0; i < f.data.length; i++) f.data[i] = Math.round(f.data[i] * 0.55);
    const shots = run(cal, frames);
    expect(shots).toHaveLength(1);
    expect(Math.abs((shots[0] as FaceOnMeasurement).ballSpeedPlanar - 50) / 50).toBeLessThan(0.06);
  });

  it("says the camera is too close when the ball leaves the picture between frames", () => {
    const o = scene(70, 1 / 500, 470); // ~0.6 m of flight in view
    const frames = renderScene(o);
    const cal = calibFor("faceon", o, frames[0], { x: 460, y: 220 });
    const why: string[] = [];
    const det = new ShotDetector(cal, () => {}, (w) => why.push(w));
    for (const f of frames) det.push(f);
    expect(why).toHaveLength(1);
    expect(why[0]).toMatch(/Move the camera back/);
    expect(det.lastDebug?.frames.length).toBeGreaterThan(0);
  });
});

describe("down-the-line detector on synthetic video", () => {
  it("sees a ball starting right of the target line as right", () => {
    // Camera behind the ball: the ball goes up the image toward the target and drifts right.
    const o: SceneOpts = {
      w: 640,
      h: 480,
      fps: 60,
      ball: { x: 320, y: 400, r: 7 },
      ballVel: { x: 1500, y: -9000 },
      clubVel: { x: 0, y: -5000 },
      clubSize: { w: 16, h: 10 },
      clubContact: { x: 0, y: 14 },
      impactFrame: 40.5,
      frames: 50,
      exposure: 1 / 500,
    };
    const frames = renderScene(o);
    const cal = calibFor("dtl", o, frames[0], { x: 320, y: 60 });
    const shots = run(cal, frames);
    expect(shots).toHaveLength(1);
    const m = shots[0] as DtlMeasurement;
    expect(m.ball.length).toBeGreaterThan(0);
    expect(m.ball.every((b) => b.offPx > 0)).toBe(true);
    expect(dtlDirection(m, 45)!).toBeGreaterThan(1);
  });
});

describe("combineShot", () => {
  const fo: FaceOnMeasurement = { role: "faceon", ballSpeedPlanar: 74.6, launchDeg: 10.9, clubSpeed: 50.5, impactFromClub: true, ballDetections: 2, fps: 60 };
  it("face-on only: straight, square, tour-like driver carry", () => {
    const s = combineShot(fo, null, { club: "D", hand: "right" });
    expect(s.faceLabel).toBe("square");
    expect(s.directionDeg.source).toBe("assumed");
    expect(s.spinRpm.value).toBeGreaterThan(2300);
    expect(s.spinRpm.value).toBeLessThan(3100);
    expect(s.carry.value / 0.9144).toBeGreaterThan(255);
    expect(s.clubSpeed.source).toBe("measured");
  });

  it("right-hander starting right on a neutral path reads open and fades", () => {
    const dtl: DtlMeasurement = { role: "dtl", ball: [{ dt: 0.012, offPx: 9 }, { dt: 0.029, offPx: 20 }], club: [], z0: 2.5, fpx: 1000, fps: 60 };
    const s = combineShot(fo, dtl, { club: "D", hand: "right" });
    expect(s.directionDeg.source).toBe("measured");
    expect(s.directionDeg.value).toBeGreaterThan(2);
    expect(s.faceLabel).toBe("open");
    expect(s.spinAxisDeg.value).toBeGreaterThan(5);
    expect(s.offline.value).toBeGreaterThan(s.trajectory[0][2] + 15);
  });

  it("the same face is closed for a left-hander", () => {
    const dtl: DtlMeasurement = { role: "dtl", ball: [{ dt: 0.012, offPx: 9 }, { dt: 0.029, offPx: 20 }], club: [], z0: 2.5, fpx: 1000, fps: 60 };
    expect(combineShot(fo, dtl, { club: "D", hand: "left" }).faceLabel).toBe("closed");
  });
});

import { fakeMeasurements } from "../src/testshot";
describe("test-shot generator round-trips through combineShot", () => {
  it("recovers the face, path and direction it was built from", () => {
    for (const club of ["D", "7i", "PW"]) {
      const { fo, dtl, truth } = fakeMeasurements(club, "right", { faceDeg: 3, pathDeg: -2 });
      const s = combineShot(fo, dtl, { club, hand: "right" });
      expect(Math.abs(s.ballSpeed.value - truth.ball) / truth.ball).toBeLessThan(0.01);
      expect(Math.abs(s.directionDeg.value - truth.direction)).toBeLessThan(0.3);
      expect(Math.abs(s.pathDeg.value - truth.path)).toBeLessThan(0.5);
      expect(Math.abs(s.faceDeg.value - truth.face)).toBeLessThan(0.6);
      expect(s.faceLabel).toBe("open");
    }
  });
});
