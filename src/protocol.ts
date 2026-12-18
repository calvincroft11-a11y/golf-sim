/**
 * Every message that crosses the pairing room, and checks for the ones that
 * come from the other device. Anyone who knows the 6-character code can join
 * the room, so what arrives is untrusted: each parser rebuilds a clean object
 * from fields of the right type and range, or returns null.
 */
import type { CamState, CamStatus } from "./camera";
import type { CameraRole, DtlMeasurement, FaceOnMeasurement, Hand, Measurement } from "./types";
import type { ShotDebug } from "./vision/detector";

export interface DebugHeader {
  type: "debug";
  id: string;
  role: CameraRole;
  /** why no shot was measured, or null when one was */
  why: string | null;
  n: number;
  first: number;
  tImpact: number;
  marks: ShotDebug["marks"];
}
export interface DebugFrame {
  type: "debug-frame";
  id: string;
  i: number;
  t: number;
  url: string; // data:image/jpeg;base64,…
}
export type Sdp = { type: "offer" | "answer"; sdp: string };
export type Ice = { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null; usernameFragment?: string | null };

/** Phone → hub. */
export type PhoneMsg =
  | { type: "hello" }
  | { type: "status"; status: CamStatus }
  | { type: "measurement"; m: Measurement }
  | { type: "miss"; role: CameraRole; why: string; impactAt: number | null }
  | DebugHeader
  | DebugFrame
  | { type: "offer"; sdp: Sdp }
  | { type: "ice"; candidate: Ice };

/** Hub → phone. */
export type HubMsg = { type: "config"; role: CameraRole; hand: Hand } | { type: "answer"; sdp: Sdp } | { type: "ice"; candidate: Ice };

/** From the pairing room itself, and the link's own events. */
export type RoomMsg =
  | { type: "welcome"; peers: ("hub" | "phone")[] }
  | { type: "peer-joined"; role: "hub" | "phone" }
  | { type: "peer-left"; role: "hub" | "phone" }
  | { type: "connection"; up: boolean };

// --- checks ----------------------------------------------------------------------

type Raw = Record<string, unknown>;
const isObj = (x: unknown): x is Raw => typeof x === "object" && x !== null && !Array.isArray(x);
const num = (x: unknown, lo = -1e9, hi = 1e9): x is number => typeof x === "number" && Number.isFinite(x) && x >= lo && x <= hi;
const str = (x: unknown, max = 500): x is string => typeof x === "string" && x.length <= max;
const optNum = (x: unknown, lo?: number, hi?: number): number | null | undefined | false =>
  x === undefined ? undefined : x === null ? null : num(x, lo, hi) ? x : false;
const ROLES: readonly CameraRole[] = ["faceon", "dtl"];
const STATES: readonly CamState[] = ["off", "starting", "uncalibrated", "tap-ball", "tap-target", "searching", "ready", "cooldown"];
const PEERS = ["hub", "phone"] as const;
const role = (x: unknown): x is CameraRole => ROLES.includes(x as CameraRole);

function tempo(x: unknown): FaceOnMeasurement["tempo"] | false {
  if (x === undefined || x === null) return x as null | undefined;
  return isObj(x) && num(x.backswing, 0, 10) && num(x.downswing, 0.01, 10) ? { backswing: x.backswing, downswing: x.downswing } : false;
}

export function parseMeasurement(x: unknown): Measurement | null {
  if (!isObj(x)) return null;
  const t = tempo(x.tempo);
  const impactAt = optNum(x.impactAt, 0, 1e14);
  if (t === false || impactAt === false || !num(x.fps, 1, 1000)) return null;
  if (x.role === "faceon") {
    const clubSpeed = optNum(x.clubSpeed, 0, 100);
    const attackDeg = optNum(x.attackDeg, -30, 30);
    if (!num(x.ballSpeedPlanar, 0, 120) || !num(x.launchDeg, -90, 90) || clubSpeed === false || clubSpeed === undefined || attackDeg === false) return null;
    if (typeof x.impactFromClub !== "boolean" || !num(x.ballDetections, 0, 1000)) return null;
    const m: FaceOnMeasurement = {
      role: "faceon",
      ballSpeedPlanar: x.ballSpeedPlanar,
      launchDeg: x.launchDeg,
      clubSpeed,
      impactFromClub: x.impactFromClub,
      ballDetections: x.ballDetections,
      fps: x.fps,
      tempo: t,
      impactAt,
      attackDeg,
    };
    return m;
  }
  if (x.role === "dtl") {
    const list = <T>(a: unknown, item: (o: Raw) => T | null): T[] | null => {
      if (!Array.isArray(a) || a.length > 200) return null;
      const out: T[] = [];
      for (const o of a) {
        const v = isObj(o) ? item(o) : null;
        if (v === null) return null;
        out.push(v);
      }
      return out;
    };
    const ball = list(x.ball, (o) => (num(o.dt, -10, 10) && num(o.offPx, -1e5, 1e5) ? { dt: o.dt, offPx: o.offPx } : null));
    const club = list(x.club, (o) => (num(o.tau, -10, 10) && num(o.offPx, -1e5, 1e5) ? { tau: o.tau, offPx: o.offPx } : null));
    if (!ball || !club || !num(x.z0, 0.01, 100) || !num(x.fpx, 1, 1e5)) return null;
    const m: DtlMeasurement = { role: "dtl", ball, club, z0: x.z0, fpx: x.fpx, fps: x.fps, tempo: t, impactAt };
    return m;
  }
  return null;
}

export function parseStatus(x: unknown): CamStatus | null {
  if (!isObj(x) || !role(x.role) || !STATES.includes(x.state as CamState)) return null;
  if (!num(x.fps, 0, 1000) || typeof x.calibrated !== "boolean" || !str(x.message, 1000) || !num(x.width, 0, 1e5) || !num(x.height, 0, 1e5)) return null;
  return { role: x.role, state: x.state as CamState, fps: x.fps, calibrated: x.calibrated, message: x.message, width: x.width, height: x.height };
}

function parseSdp(x: unknown): Sdp | null {
  return isObj(x) && (x.type === "offer" || x.type === "answer") && str(x.sdp, 60_000) ? { type: x.type, sdp: x.sdp } : null;
}
function parseIce(x: unknown): Ice | null {
  if (!isObj(x) || !str(x.candidate, 2000)) return null;
  const mid = x.sdpMid === undefined || x.sdpMid === null || str(x.sdpMid, 100) ? (x.sdpMid as string | null | undefined) : undefined;
  const idx = optNum(x.sdpMLineIndex, 0, 100);
  const ufrag = x.usernameFragment === undefined || x.usernameFragment === null || str(x.usernameFragment, 200) ? (x.usernameFragment as string | null | undefined) : undefined;
  return { candidate: x.candidate, sdpMid: mid, sdpMLineIndex: idx === false ? undefined : idx, usernameFragment: ufrag };
}

const MAX_DEBUG_FRAMES = 64;
const MARK_KINDS = ["ball", "club", "address"] as const;

/** A message the hub received from the phone, checked; null if malformed. */
export function parsePhoneMsg(x: unknown): PhoneMsg | null {
  if (!isObj(x)) return null;
  switch (x.type) {
    case "hello":
      return { type: "hello" };
    case "status": {
      const status = parseStatus(x.status);
      return status && { type: "status", status };
    }
    case "measurement": {
      const m = parseMeasurement(x.m);
      return m && { type: "measurement", m };
    }
    case "miss": {
      const impactAt = optNum(x.impactAt, 0, 1e14);
      if (!role(x.role) || !str(x.why) || impactAt === false) return null;
      return { type: "miss", role: x.role, why: x.why, impactAt: impactAt ?? null };
    }
    case "debug": {
      if (!str(x.id, 40) || !role(x.role) || !(x.why === null || str(x.why)) || !num(x.n, 0, MAX_DEBUG_FRAMES) || !Number.isInteger(x.n)) return null;
      if (!num(x.first, -1000, 1000) || !num(x.tImpact) || !Array.isArray(x.marks) || x.marks.length > 500) return null;
      const marks: ShotDebug["marks"] = [];
      for (const k of x.marks) {
        if (!isObj(k) || !num(k.frame, 0, MAX_DEBUG_FRAMES) || !num(k.x, -1e5, 1e5) || !num(k.y, -1e5, 1e5) || !MARK_KINDS.includes(k.kind as never)) return null;
        marks.push({ frame: k.frame, x: k.x, y: k.y, kind: k.kind as (typeof MARK_KINDS)[number] });
      }
      return { type: "debug", id: x.id, role: x.role, why: x.why as string | null, n: x.n, first: x.first, tImpact: x.tImpact, marks };
    }
    case "debug-frame":
      // only an image we can decode locally: never a URL that would make the hub fetch something
      if (!str(x.id, 40) || !num(x.i, 0, MAX_DEBUG_FRAMES - 1) || !Number.isInteger(x.i) || !num(x.t) || !str(x.url, 70_000) || !x.url.startsWith("data:image/jpeg;base64,")) return null;
      return { type: "debug-frame", id: x.id, i: x.i, t: x.t, url: x.url };
    case "offer": {
      const sdp = parseSdp(x.sdp);
      return sdp && { type: "offer", sdp };
    }
    case "ice": {
      const candidate = parseIce(x.candidate);
      return candidate && { type: "ice", candidate };
    }
  }
  return null;
}

/** A message the phone received from the hub, checked; null if malformed. */
export function parseHubMsg(x: unknown): HubMsg | null {
  if (!isObj(x)) return null;
  switch (x.type) {
    case "config":
      return role(x.role) && (x.hand === "right" || x.hand === "left") ? { type: "config", role: x.role, hand: x.hand } : null;
    case "answer": {
      const sdp = parseSdp(x.sdp);
      return sdp && { type: "answer", sdp };
    }
    case "ice": {
      const candidate = parseIce(x.candidate);
      return candidate && { type: "ice", candidate };
    }
  }
  return null;
}

/** A message from the pairing room itself. */
export function parseRoomMsg(x: unknown): RoomMsg | null {
  if (!isObj(x)) return null;
  const peer = (p: unknown): p is "hub" | "phone" => PEERS.includes(p as never);
  switch (x.type) {
    case "welcome":
      return Array.isArray(x.peers) && x.peers.every(peer) ? { type: "welcome", peers: x.peers } : null;
    case "peer-joined":
    case "peer-left":
      return peer(x.role) ? { type: x.type, role: x.role } : null;
  }
  return null;
}
