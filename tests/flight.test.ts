import { describe, expect, it } from "vitest";
import { simulate, spinAxisVector, spinComponents } from "../src/physics/flight";
import { CLUBS } from "../src/physics/clubs";
import { toMps, yd } from "../src/physics/units";

describe("flight model vs TrackMan PGA Tour averages", () => {
  for (const c of CLUBS.filter((c) => !["GW", "SW"].includes(c.id))) {
    it(`${c.name}: carry within 5% of ${c.refCarryYd} yd`, () => {
      const r = simulate({ ballSpeed: toMps(c.refBallMph), launchDeg: c.refLaunchDeg, directionDeg: 0, spinRpm: c.refSpinRpm, spinAxisDeg: 0 });
      const carry = yd(r.carry);
      if (process.env.VERBOSE) console.log(c.id, carry.toFixed(1), "apex ft", (r.apex / 0.3048).toFixed(0), "descent", r.descentDeg.toFixed(0), "total", yd(r.total).toFixed(0));
      expect(Math.abs(carry - c.refCarryYd) / c.refCarryYd).toBeLessThan(0.05);
      expect(r.total).toBeGreaterThan(r.carry);
      expect(Math.abs(r.offlineCarry)).toBeLessThan(0.01);
    });
  }

  it("spin axis tilt right curves the ball right; start direction moves it right", () => {
    const base = { ballSpeed: toMps(150), launchDeg: 12, spinRpm: 3000 };
    expect(simulate({ ...base, directionDeg: 0, spinAxisDeg: 15 }).offlineCarry).toBeGreaterThan(10);
    expect(simulate({ ...base, directionDeg: 0, spinAxisDeg: -15 }).offlineCarry).toBeLessThan(-10);
    expect(simulate({ ...base, directionDeg: 4, spinAxisDeg: 0 }).offlineCarry).toBeGreaterThan(10);
  });
});

describe("spin components", () => {
  it("splits total spin into backspin and sidespin", () => {
    const { backspin, sidespin } = spinComponents(6000, 10);
    expect(backspin).toBeCloseTo(6000 * Math.cos((10 * Math.PI) / 180), 6);
    expect(sidespin).toBeCloseTo(6000 * Math.sin((10 * Math.PI) / 180), 6);
    expect(Math.hypot(backspin, sidespin)).toBeCloseTo(6000, 6);
  });
  it("zero axis is pure backspin; negative axis is left sidespin", () => {
    expect(spinComponents(3000, 0)).toEqual({ backspin: 3000, sidespin: 0 });
    expect(spinComponents(3000, -15).sidespin).toBeLessThan(0);
  });
  it("matches the axis the flight model spins the ball about", () => {
    // ball heading straight at the target: vertical part of the axis is the sidespin share
    const ax = spinAxisVector(0, 20);
    const { backspin, sidespin } = spinComponents(1, 20);
    expect(Math.abs(ax[1])).toBeCloseTo(Math.abs(sidespin), 6);
    expect(Math.abs(ax[2])).toBeCloseTo(Math.abs(backspin), 6);
  });
});
