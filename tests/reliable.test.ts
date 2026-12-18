import { describe, expect, it } from "vitest";
import { ShotAssembler, MATCH_MS } from "../src/hub/assembler";
import { backoffMs, ClockSync, Dedupe, Outbox } from "../src/reliable";
import type { DtlMeasurement, FaceOnMeasurement } from "../src/types";

describe("ClockSync", () => {
  it("trusts the sample with the shortest round trip", () => {
    const c = new ClockSync();
    expect(c.offset).toBeNull();
    c.add(1000, 1400, 6150); // slow, lopsided: midpoint 1200 → 4950
    c.add(2000, 2040, 7020); // fast: midpoint 2020 → 5000
    c.add(3000, 3300, 8100); // slow
    expect(c.offset).toBe(5000);
    expect(c.uncertainty).toBe(20);
  });
  it("ignores nonsense samples", () => {
    const c = new ClockSync();
    c.add(2000, 1000, 5000);
    c.add(1000, 1010, NaN);
    expect(c.offset).toBeNull();
  });
});

describe("Outbox", () => {
  it("resends until acknowledged", () => {
    const o = new Outbox(2000, 20_000);
    o.add({ rid: "a", type: "measurement" }, 0);
    expect(o.due(0)).toHaveLength(1);
    expect(o.due(1000)).toHaveLength(0);
    expect(o.due(2000)).toHaveLength(1);
    expect(o.due(2100, true)).toHaveLength(1); // reconnect: send now
    o.ack("a");
    expect(o.due(10_000)).toHaveLength(0);
  });
  it("gives up on messages too old to matter", () => {
    const o = new Outbox(2000, 20_000);
    o.add({ rid: "a" }, 0);
    expect(o.due(20_001)).toHaveLength(0);
    expect(o.size).toBe(0);
  });
});

describe("Dedupe and backoff", () => {
  it("acts on a resent message once", () => {
    const d = new Dedupe(60_000);
    expect(d.first("x", 0)).toBe(true);
    expect(d.first("x", 100)).toBe(false);
    expect(d.first("x", 70_000)).toBe(true); // long forgotten
  });
  it("backs off from ~1 s to at most ~15 s", () => {
    expect(backoffMs(0, () => 0.5)).toBe(1000);
    expect(backoffMs(3, () => 0.5)).toBe(8000);
    expect(backoffMs(10, () => 1)).toBe(18_750);
    expect(backoffMs(10, () => 0)).toBe(11_250);
  });
});

// --- shot assembly -------------------------------------------------------------
const fo = (impactAt: number | null, speed = 50): FaceOnMeasurement => ({
  role: "faceon", ballSpeedPlanar: speed, launchDeg: 15, clubSpeed: null, impactFromClub: false, ballDetections: 3, fps: 60, impactAt,
});
const dtl = (impactAt: number | null, tag = 0): DtlMeasurement => ({
  role: "dtl", ball: [{ dt: 0.02, offPx: tag }], club: [], z0: 2.5, fpx: 1000, fps: 60, impactAt,
});

function rig(dtlActive = true) {
  let now = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let next = 1;
  const shots: { fo: FaceOnMeasurement; dtl: DtlMeasurement | null }[] = [];
  const lone: (string | null)[] = [];
  const a = new ShotAssembler({
    now: () => now,
    setTimer: (fn, ms) => (timers.set(next, { at: now + ms, fn }), next++),
    clearTimer: (id) => timers.delete(id as number),
    dtlActive: () => dtlActive,
    onShot: (f, d) => shots.push({ fo: f, dtl: d }),
    onNoFaceOn: (m) => lone.push(m),
  });
  const advance = (ms: number) => {
    now += ms;
    for (const [id, t] of [...timers].sort((x, y) => x[1].at - y[1].at)) {
      if (t.at <= now && timers.has(id)) {
        timers.delete(id);
        t.fn();
      }
    }
  };
  return { a, shots, lone, advance };
}

describe("ShotAssembler", () => {
  it("pairs the two halves of one shot", () => {
    const { a, shots, lone } = rig();
    a.add(dtl(10_000));
    a.add(fo(10_050));
    expect(shots).toHaveLength(1);
    expect(shots[0].dtl).not.toBeNull();
    expect(lone).toHaveLength(0);
  });

  it("without impact times, falls back to arrival order", () => {
    const { a, shots } = rig();
    a.add(dtl(null));
    a.add(fo(null));
    expect(shots[0].dtl).not.toBeNull();
  });

  it("won't pair a stale down-the-line half with a later shot", () => {
    const { a, shots, lone } = rig();
    a.add(dtl(10_000)); // false trigger
    a.add(fo(10_000 + MATCH_MS + 900)); // a different, real shot
    expect(lone).toHaveLength(1); // the stale half is reported on its own
    expect(shots).toHaveLength(0); // the face-on half now waits for its own partner
  });

  it("a late face-on half still finds its down-the-line half after the wait ran out", () => {
    const { a, shots, lone, advance } = rig();
    a.add(dtl(10_000, 7));
    advance(3000); // gave up waiting: reported alone
    expect(lone).toHaveLength(1);
    a.add(fo(10_040));
    expect(shots).toHaveLength(1);
    expect(shots[0].dtl?.ball[0].offPx).toBe(7);
  });

  it("drops the late down-the-line half of a shot already shown, instead of reporting it", () => {
    const { a, shots, lone, advance } = rig();
    a.add(fo(10_000));
    advance(1200); // shown face-on only
    expect(shots).toHaveLength(1);
    a.add(dtl(10_030));
    advance(5000);
    expect(lone).toHaveLength(0);
  });

  it("a face-on half from before the waiting one goes out alone", () => {
    const { a, shots } = rig();
    a.add(dtl(20_000));
    a.add(fo(10_000)); // late from an earlier shot
    expect(shots).toHaveLength(1);
    expect(shots[0].dtl).toBeNull();
    a.add(fo(20_010));
    expect(shots).toHaveLength(2);
    expect(shots[1].dtl).not.toBeNull();
  });

  it("explains a lone down-the-line half with the face-on camera's miss", () => {
    const { a, lone } = rig();
    a.faceOnMissed("Ball left between frames.", 10_000);
    a.add(dtl(10_020));
    expect(lone).toEqual(["Ball left between frames."]);
  });

  it("with no down-the-line camera a face-on half is shown at once", () => {
    const { a, shots } = rig(false);
    a.add(fo(null));
    expect(shots).toHaveLength(1);
  });
});
