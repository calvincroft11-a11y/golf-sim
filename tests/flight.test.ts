import { describe, expect, it } from "vitest";
import { simulate, spinAxisVector, spinComponents } from "../src/physics/flight";
import { airDensity } from "../src/physics/air";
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

describe("playing conditions", () => {
  it("defaults to the density the flight model was fitted at", () => {
    expect(airDensity(0, 22.5)).toBeCloseTo(1.194, 3);
  });
  it("Denver carries a 7 iron several percent further; cold air shortens it", () => {
    const lc = { ballSpeed: 120 * 0.44704, launchDeg: 16.3, directionDeg: 0, spinRpm: 7097, spinAxisDeg: 0 };
    const base = simulate(lc).carry;
    const denver = simulate(lc, { airDensity: airDensity(1609, 22.5) }).carry;
    const cold = simulate(lc, { airDensity: airDensity(0, 0) }).carry;
    expect(denver / base).toBeGreaterThan(1.04);
    expect(denver / base).toBeLessThan(1.12);
    expect(cold).toBeLessThan(base);
  });
  it("firm ground rolls further than soft", () => {
    const lc = { ballSpeed: 70, launchDeg: 11, directionDeg: 0, spinRpm: 2700, spinAxisDeg: 0 };
    const soft = simulate(lc, { groundFirmness: 0.75 }), firm = simulate(lc, { groundFirmness: 1.3 });
    expect(firm.carry).toBeCloseTo(soft.carry, 6);
    expect(firm.total - firm.carry).toBeGreaterThan(soft.total - soft.carry);
  });
});
