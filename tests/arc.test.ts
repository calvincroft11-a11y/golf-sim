import { describe, expect, it } from "vitest";
import { arcHeight, attackFromClubTrack, attackFromLowPoint, lowPointFromAttack } from "../src/physics/swing";

describe("swing arc", () => {
  for (const a of [-6, -4, -1, 0, 2, 4]) {
    it(`round-trips ${a}° through the low point, and recovers it from two club sightings 0.6 m apart`, () => {
      const lp = lowPointFromAttack(a);
      expect(attackFromLowPoint(lp)).toBeCloseTo(a, 6);
      const est = attackFromClubTrack({ u: -0.81, h: arcHeight(-0.81, lp) + 3 }, { u: -0.21, h: arcHeight(-0.21, lp) + 3 });
      expect(est).not.toBeNull();
      expect(est!).toBeCloseTo(a, 3);
    });
  }
  it("rejects sightings no arc fits", () => {
    expect(attackFromClubTrack({ u: -0.8, h: 0 }, { u: -0.2, h: 1 })).toBeNull(); // shooting straight up
    expect(attackFromClubTrack({ u: -0.2, h: 0 }, { u: -0.8, h: 0 })).toBeNull(); // backwards
  });
});
