import { describe, expect, it } from "vitest";
import { combineShot } from "../src/physics/combine";
import { dispersionFor } from "../src/physics/dispersion";
import { simulate } from "../src/physics/flight";
import { classifyShot, curveOffStartLine } from "../src/physics/shape";
import { lowPointFromAttack, strikeOffsetMm } from "../src/physics/swing";
import { toMps } from "../src/physics/units";
import { fakeMeasurements } from "../src/testshot";
import { escapeHtml } from "../src/ui/format";
import type { ShotResult } from "../src/types";
import { analyseTempo, type MotionSample } from "../src/vision/tempo";

describe("shot shape", () => {
  const carry = 150;
  it("names the nine shapes for a right-hander", () => {
    expect(classifyShot(0, 0, carry, "right").label).toBe("Straight");
    expect(classifyShot(0, 8, carry, "right").label).toBe("Fade");
    expect(classifyShot(0, 20, carry, "right").label).toBe("Slice");
    expect(classifyShot(0, -8, carry, "right").label).toBe("Draw");
    expect(classifyShot(0, -20, carry, "right").label).toBe("Hook");
    expect(classifyShot(4, 0, carry, "right").label).toBe("Push");
    expect(classifyShot(-4, 0, carry, "right").label).toBe("Pull");
    expect(classifyShot(4, -8, carry, "right").label).toBe("Push draw");
    expect(classifyShot(-4, 20, carry, "right").label).toBe("Pull slice");
  });
  it("mirrors for a left-hander", () => {
    expect(classifyShot(-4, 0, carry, "left").label).toBe("Push");
    expect(classifyShot(0, -8, carry, "left").label).toBe("Fade");
    expect(classifyShot(0, 20, carry, "left").label).toBe("Hook");
  });
  it("measures curve from the start line, not the target line", () => {
    const dir = 5;
    // landing exactly on a 5° start line: no curve
    const x = 140, z = x * Math.tan((dir * Math.PI) / 180);
    expect(curveOffStartLine(x, z, dir)).toBeCloseTo(0, 6);
    expect(curveOffStartLine(x, z - 10, dir)).toBeLessThan(-9);
  });
});

describe("apex location", () => {
  it("is part-way down the carry and the apex time is inside the flight", () => {
    const r = simulate({ ballSpeed: toMps(120), launchDeg: 16.3, directionDeg: 0, spinRpm: 7097, spinAxisDeg: 0 });
    expect(r.apexDist).toBeGreaterThan(0.5 * r.carry);
    expect(r.apexDist).toBeLessThan(0.85 * r.carry);
    expect(r.apexTime).toBeGreaterThan(0);
    expect(r.apexTime).toBeLessThan(r.flightTime);
  });
});

describe("swing geometry", () => {
  it("hitting down puts the low point ahead of the ball", () => {
    const d = lowPointFromAttack(-4.3) / 0.0254;
    expect(d).toBeGreaterThan(3);
    expect(d).toBeLessThan(8);
    expect(lowPointFromAttack(3)).toBeLessThan(0);
    expect(lowPointFromAttack(0)).toBeCloseTo(0, 9);
  });
  it("strike offset grows as smash falls short", () => {
    expect(strikeOffsetMm(1.5, 1.48)).toBe(0);
    expect(strikeOffsetMm(1.4, 1.48)).toBeGreaterThan(8);
    expect(strikeOffsetMm(1.4, 1.48)).toBeLessThan(14);
  });
});

describe("dispersion", () => {
  const shot = (club: string, carry: number, off: number) => ({ club, carry: { value: carry }, carryOffline: { value: off }, offline: { value: off } }) as unknown as ShotResult;
  it("spread of landing spots per club", () => {
    const shots = [shot("7i", 150, -3), shot("7i", 160, 5), shot("7i", 155, 1), shot("D", 250, 20)];
    const d = dispersionFor(shots, "7i")!;
    expect(d.n).toBe(3);
    expect(d.carryMean).toBeCloseTo(155, 6);
    expect(d.width).toBeCloseTo(8, 6);
    expect(d.depth).toBeCloseTo(10, 6);
    expect(d.offlineSd).toBeCloseTo(4, 6);
    expect(dispersionFor(shots, "PW")).toBeNull();
  });
});

describe("tempo", () => {
  // motion: quiet, backswing hump, pause at the top, bigger downswing hump into impact
  function series(back: number, down: number, fps = 60): { samples: MotionSample[]; tImpact: number } {
    const tImpact = 3;
    const tTop = tImpact - down, tStart = tTop - back;
    const samples: MotionSample[] = [];
    let seed = 7;
    const noise = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296 - 0.5) * 0.4;
    for (let t = 0; t < 3.3; t += 1 / fps) {
      let e = 1;
      if (t > tStart && t < tTop) e += 6 * Math.sin((Math.PI * (t - tStart)) / back);
      else if (t >= tTop && t <= tImpact + 0.1) e += 14 * Math.sin((Math.PI * (t - tTop)) / (down * 2)) ** 2;
      samples.push({ t, e: e + noise() });
    }
    return { samples, tImpact };
  }
  for (const [back, down] of [
    [0.8, 0.27],
    [1.0, 0.3],
    [0.65, 0.25],
  ]) {
    it(`reads ${back}s back / ${down}s down`, () => {
      const { samples, tImpact } = series(back, down);
      const r = analyseTempo(samples, tImpact)!;
      expect(r).not.toBeNull();
      expect(Math.abs(r.backswing - back)).toBeLessThan(0.08);
      expect(Math.abs(r.downswing - down)).toBeLessThan(0.05);
    });
  }
  it("returns nothing when there's no swing in the picture", () => {
    const samples = Array.from({ length: 180 }, (_, i) => ({ t: i / 60, e: 1 + (i % 3) * 0.05 }));
    expect(analyseTempo(samples, 2.9)).toBeNull();
  });
});

describe("combineShot fills in every stat", () => {
  it("test shot has shape, curve, lofts, low point, impact location and tempo", () => {
    const { fo, dtl } = fakeMeasurements("7i", "right", { faceDeg: 3, pathDeg: -2 });
    const s = combineShot(fo, dtl, { club: "7i", hand: "right" });
    expect(s.shape!.label).toMatch(/fade|slice/i);
    expect(s.curve!.value).toBeGreaterThan(0);
    expect(s.carryOffline!.value).not.toBe(s.offline.value);
    expect(s.apexDist!.value).toBeGreaterThan(0);
    expect(s.dynamicLoftDeg!.value).toBeGreaterThan(s.launchDeg.value);
    expect(s.spinLoftDeg!.value).toBeCloseTo(s.dynamicLoftDeg!.value - s.attackDeg.value, 6);
    expect(s.lowPoint!.value).toBeGreaterThan(0);
    expect(s.strikeOffsetMm!.source).toBe("estimated");
    expect(s.tempo!.ratio.value).toBeGreaterThan(2.4);
    expect(s.tempo!.ratio.value).toBeLessThan(3.6);
  });
  it("without a down-the-line camera the shape is only assumed", () => {
    const { fo } = fakeMeasurements("D", "right");
    const s = combineShot(fo, null, { club: "D", hand: "right" });
    expect(s.shape!.source).toBe("assumed");
    expect(s.shape!.label).toBe("Straight");
  });
});

describe("escapeHtml", () => {
  it("neutralises markup and attribute quotes", () => {
    expect(escapeHtml(`<img src=x onerror="alert(1)">'&`)).toBe("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&#39;&amp;");
  });
});
