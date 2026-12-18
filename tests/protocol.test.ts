import { describe, expect, it } from "vitest";
import { parseHubMsg, parseMeasurement, parsePhoneMsg, parseRoomMsg } from "../src/protocol";
import { fakeMeasurements } from "../src/testshot";

const wire = <T>(x: T): unknown => JSON.parse(JSON.stringify(x));

describe("message checks", () => {
  it("passes real measurements through unchanged", () => {
    const { fo, dtl } = fakeMeasurements("7i", "right");
    const foT = { ...fo, impactAt: 1.7e12, attackDeg: -3.2, tempo: { backswing: 0.8, downswing: 0.27 } };
    expect(parseMeasurement(wire(foT))).toEqual(foT);
    expect(parseMeasurement(wire(dtl))).toMatchObject(wire(dtl) as object);
  });

  it("rejects wrong types, out-of-range numbers and unknown roles", () => {
    const { fo } = fakeMeasurements("D", "right");
    expect(parseMeasurement({ ...fo, ballSpeedPlanar: "50" })).toBeNull();
    expect(parseMeasurement({ ...fo, ballSpeedPlanar: 1e9 })).toBeNull();
    expect(parseMeasurement({ ...fo, launchDeg: NaN })).toBeNull();
    expect(parseMeasurement({ ...fo, role: "admin" })).toBeNull();
    expect(parseMeasurement({ ...fo, tempo: { backswing: "<img>" } })).toBeNull();
  });

  it("drops fields it doesn't know", () => {
    const { fo } = fakeMeasurements("7i", "right");
    const m = parseMeasurement({ ...fo, __proto__: { evil: 1 }, extra: "<script>" }) as any;
    expect(m.extra).toBeUndefined();
    expect(m.evil).toBeUndefined();
  });

  it("caps arrays and debug strips", () => {
    const { dtl } = fakeMeasurements("7i", "right");
    expect(parseMeasurement({ ...dtl, ball: Array(201).fill({ dt: 0.01, offPx: 1 }) })).toBeNull();
    const header = { type: "debug", id: "abc", role: "faceon", why: null, n: 12, first: -4, tImpact: 1.2, marks: [{ frame: 1, x: 2, y: 3, kind: "ball" }] };
    expect(parsePhoneMsg(header)).toEqual(header);
    expect(parsePhoneMsg({ ...header, n: 1e9 })).toBeNull();
  });

  it("only accepts debug frames that are inline JPEGs", () => {
    const f = { type: "debug-frame", id: "abc", i: 0, t: 1, url: "data:image/jpeg;base64,AAAA" };
    expect(parsePhoneMsg(f)).toEqual(f);
    expect(parsePhoneMsg({ ...f, url: "https://tracker.example/pixel.jpg" })).toBeNull();
    expect(parsePhoneMsg({ ...f, url: "javascript:alert(1)" })).toBeNull();
  });

  it("checks status, config and room messages", () => {
    const status = { role: "dtl", state: "ready", fps: 60, calibrated: true, message: "<b>hi</b>", width: 1280, height: 720 };
    expect(parsePhoneMsg({ type: "status", status })).toEqual({ type: "status", status }); // text is escaped when shown
    expect(parsePhoneMsg({ type: "status", status: { ...status, state: "pwned" } })).toBeNull();
    expect(parsePhoneMsg({ type: "nonsense" })).toBeNull();
    expect(parseHubMsg({ type: "config", role: "dtl", hand: "left" })).toEqual({ type: "config", role: "dtl", hand: "left" });
    expect(parseHubMsg({ type: "config", role: "dtl", hand: "both" })).toBeNull();
    expect(parseHubMsg({ type: "measurement" })).toBeNull(); // the hub never sends these
    expect(parseRoomMsg({ type: "welcome", peers: ["phone"] })).toEqual({ type: "welcome", peers: ["phone"] });
    expect(parseRoomMsg({ type: "welcome", peers: ["mallory"] })).toBeNull();
  });
});
