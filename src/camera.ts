/**
 * One camera: capture → (calibrate by tapping) → per-frame shot detection.
 * Used by both the laptop page and the phone page; each device analyses its
 * own full-quality frames locally.
 */
import { findBallAt } from "./vision/ball";
import { buildCalibration, type Calibration } from "./vision/calibrate";
import { flightInView, ShotDetector, type ShotDebug } from "./vision/detector";
import { analyseTempo, MotionMeter } from "./vision/tempo";
import { rgbaToGray, type GrayFrame, type Pt } from "./vision/gray";
import type { CameraRole, Measurement } from "./types";
import { nowMs } from "./reliable";

export type CamState = "off" | "starting" | "uncalibrated" | "tap-ball" | "tap-target" | "searching" | "ready" | "cooldown";

export interface CamStatus {
  role: CameraRole;
  state: CamState;
  fps: number;
  calibrated: boolean;
  message: string;
  width: number;
  height: number;
}

const STATE_TEXT: Record<CamState, string> = {
  off: "Camera off",
  starting: "Starting camera…",
  uncalibrated: "Not calibrated — press Calibrate",
  "tap-ball": "Tap the ball",
  "tap-target": "", // filled per role
  searching: "Looking for a ball at address…",
  ready: "Ready — hit away",
  cooldown: "Shot recorded",
};

export class CameraController {
  readonly video: HTMLVideoElement;
  readonly overlay: HTMLCanvasElement;
  stream: MediaStream | null = null;
  calib: Calibration | null = null;
  detector: ShotDetector | null = null;
  hfov = Number(localStorage.getItem("golfsim.hfov") || 66);
  /** `impactMs`: when the club hit the ball, on this device's clock (ms since the epoch). */
  onMeasurement: (m: Measurement, d: ShotDebug, impactMs: number) => void = () => {};
  /** The ball left its spot but no shot could be measured; `d` holds the frames around it. */
  onMiss: (why: string, d: ShotDebug, impactMs: number) => void = () => {};
  onStatus: (s: CamStatus) => void = () => {};
  private state: CamState = "off";
  private pendingBall: ReturnType<typeof findBallAt> = null;
  private message = "";
  /** Placement problem spotted at calibration, shown until recalibrated. */
  private setupWarning = "";
  private roiCanvas = document.createElement("canvas");
  private roiCtx = this.roiCanvas.getContext("2d", { willReadFrequently: true })!;
  // whole-picture thumbnail for swing tempo
  private thumbCanvas = document.createElement("canvas");
  private thumbCtx = this.thumbCanvas.getContext("2d", { willReadFrequently: true })!;
  private motion = new MotionMeter();
  private flash: { until: number; marks: Pt[] } | null = null;
  private statusTimer = 0;
  private stopLoop = () => {};
  /** Time of the frame being analysed, on the frames' clock (s). */
  private frameT = 0;
  /** Whether frame times are performance.now() seconds (so they convert straight to wall time). */
  private framePerfClock = true;

  constructor(private host: HTMLElement, public role: CameraRole, private storageKey: string, private facingMode?: "environment" | "user") {
    host.classList.add("cam");
    this.video = document.createElement("video");
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.autoplay = true;
    this.overlay = document.createElement("canvas");
    this.overlay.className = "overlay";
    host.append(this.video, this.overlay);
    this.overlay.addEventListener("pointerdown", (e) => this.onTap(e));
    new ResizeObserver(() => this.drawOverlay()).observe(host);
  }

  get status(): CamStatus {
    let message = this.message || STATE_TEXT[this.state];
    if (this.setupWarning && (this.state === "searching" || this.state === "ready" || this.state === "cooldown")) message = `${message} ⚠️ ${this.setupWarning}`;
    if (this.state === "tap-target")
      message = this.role === "faceon" ? "Now tap a point toward the target, level with the ball" : "Now tap a far point on the target line (e.g. your aim spot on the net)";
    return {
      role: this.role,
      state: this.state,
      fps: this.detector?.fps ?? 0,
      calibrated: !!this.calib,
      message,
      width: this.video.videoWidth,
      height: this.video.videoHeight,
    };
  }

  /** Called when the camera stops on its own (unplugged, taken by another app, Mac asleep). */
  onEnded: () => void = () => {};
  /** The camera actually in use, which may not be the one asked for. */
  get deviceId(): string {
    return this.stream?.getVideoTracks()[0]?.getSettings().deviceId ?? "";
  }

  async start(deviceId?: string) {
    this.stop();
    this.setState("starting");
    const ask = (id?: string) => {
      const video: MediaTrackConstraints = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } };
      if (id) video.deviceId = { exact: id };
      else if (this.facingMode) video.facingMode = { ideal: this.facingMode };
      return navigator.mediaDevices.getUserMedia({ video, audio: false });
    };
    try {
      try {
        this.stream = await ask(deviceId);
      } catch (e) {
        // The saved camera isn't there any more (e.g. an iPhone Continuity
        // Camera that's now busy as the phone camera): use the default one.
        const name = (e as Error).name;
        if (!deviceId || (name !== "OverconstrainedError" && name !== "NotFoundError" && name !== "NotReadableError")) throw e;
        this.stream = await ask();
      }
    } catch (e) {
      this.setState("off", `Camera error: ${cameraErrorText(e as Error)}`);
      throw e;
    }
    const track = this.stream.getVideoTracks()[0];
    const stream = this.stream;
    track?.addEventListener("ended", () => {
      if (this.stream !== stream) return; // we stopped it ourselves
      this.stop();
      this.setState("off", "The camera stopped (unplugged, asleep, or another app took it). Press Start / stop to turn it back on.");
      this.onEnded();
    });
    this.video.srcObject = this.stream;
    await this.video.play().catch(() => {});
    await new Promise<void>((res) => (this.video.videoWidth ? res() : this.video.addEventListener("loadedmetadata", () => res(), { once: true })));
    this.loadCalibration();
    this.startLoop();
    this.statusTimer = window.setInterval(() => this.onStatus(this.status), 500);
  }

  stop() {
    this.stopLoop();
    clearInterval(this.statusTimer);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.detector = null;
    this.setState("off");
  }

  setRole(role: CameraRole) {
    if (role === this.role) return;
    this.role = role;
    if (this.stream) this.loadCalibration();
  }

  setHfov(deg: number) {
    this.hfov = deg;
    localStorage.setItem("golfsim.hfov", String(deg));
    if (this.calib) this.applyCalibration(buildCalibration(this.role, this.calib.videoW, this.calib.videoH, this.calib.ball, this.calib.target, deg));
  }

  beginCalibration() {
    if (!this.stream) return;
    this.detector = null;
    this.pendingBall = null;
    this.setState("tap-ball");
  }

  clearCalibration() {
    localStorage.removeItem(this.calibKey);
    this.calib = null;
    this.detector = null;
    if (this.stream) this.setState("uncalibrated");
  }

  // ---------------------------------------------------------------------------

  private get calibKey() {
    return `golfsim.calib.${this.storageKey}.${this.role}`;
  }

  private loadCalibration() {
    this.calib = null;
    this.detector = null;
    try {
      const saved = JSON.parse(localStorage.getItem(this.calibKey) || "null") as Calibration | null;
      if (saved && saved.videoW === this.video.videoWidth && saved.videoH === this.video.videoHeight && saved.role === this.role) {
        this.applyCalibration(saved);
        return;
      }
    } catch {
      /* ignore */
    }
    this.setState("uncalibrated");
  }

  private applyCalibration(c: Calibration) {
    this.calib = c;
    this.setupWarning = placementWarning(c);
    localStorage.setItem(this.calibKey, JSON.stringify(c));
    this.roiCanvas.width = Math.ceil(c.roi.w / c.scale);
    this.roiCanvas.height = Math.ceil(c.roi.h / c.scale);
    this.detector = new ShotDetector(
      c,
      (m, d) => {
        m.tempo = analyseTempo(this.motion.samples, d.tImpact);
        this.flash = { until: performance.now() + 2500, marks: d.marks.filter((k) => k.kind !== "address").map((k) => this.roiToVideo(k)) };
        this.onMeasurement(m, d, this.impactMs(d.tImpact));
      },
      (why, d) => {
        this.setState("searching", why);
        this.onMiss(why, d, this.impactMs(d.tImpact));
      },
    );
    this.setState("searching");
  }

  /** A frame-clock time as ms since the epoch on this device. */
  private impactMs(tImpact: number): number {
    if (this.framePerfClock) return performance.timeOrigin + tImpact * 1000;
    // a media-timeline clock: count back from the frame being analysed now
    return nowMs() - (this.frameT - tImpact) * 1000;
  }

  private roiToVideo(p: Pt): Pt {
    const c = this.calib!;
    return { x: p.x * c.scale + c.roi.x, y: p.y * c.scale + c.roi.y };
  }

  private setState(s: CamState, message = "") {
    this.state = s;
    this.message = message;
    this.onStatus(this.status);
    this.drawOverlay();
  }

  private grabFull(): GrayFrame {
    const c = document.createElement("canvas");
    c.width = this.video.videoWidth;
    c.height = this.video.videoHeight;
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(this.video, 0, 0);
    const img = ctx.getImageData(0, 0, c.width, c.height);
    return rgbaToGray(img.data, c.width, c.height, performance.now() / 1000);
  }

  /** Where the video is drawn inside the element (object-fit: contain). */
  private videoRect() {
    const cw = this.host.clientWidth, ch = this.host.clientHeight;
    const vw = this.video.videoWidth || 16, vh = this.video.videoHeight || 9;
    const scale = Math.min(cw / vw, ch / vh);
    return { scale, ox: (cw - vw * scale) / 2, oy: (ch - vh * scale) / 2 };
  }

  private onTap(e: PointerEvent) {
    if (this.state !== "tap-ball" && this.state !== "tap-target") return;
    const rect = this.overlay.getBoundingClientRect();
    const { scale, ox, oy } = this.videoRect();
    const p = { x: (e.clientX - rect.left - ox) / scale, y: (e.clientY - rect.top - oy) / scale };
    if (this.state === "tap-ball") {
      const ball = findBallAt(this.grabFull(), p, Math.max(30, this.video.videoWidth / 20));
      if (!ball) {
        this.setState("tap-ball", "Couldn't find a ball there. Use a white ball on a darker mat, with good light, and tap right on it.");
        return;
      }
      this.pendingBall = ball;
      this.setState("tap-target");
    } else if (this.pendingBall) {
      if (Math.hypot(p.x - this.pendingBall.x, p.y - this.pendingBall.y) < this.pendingBall.r * 4) {
        this.setState("tap-target", "Tap further away from the ball.");
        return;
      }
      this.applyCalibration(buildCalibration(this.role, this.video.videoWidth, this.video.videoHeight, this.pendingBall, p, this.hfov));
    }
  }

  private startLoop() {
    let alive = true;
    this.stopLoop = () => (alive = false);
    const v = this.video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, meta: any) => void) => number };
    const onFrame = (now: number, meta?: { mediaTime?: number; captureTime?: number }) => {
      if (!alive) return;
      // captureTime and `now` are on the performance.now() clock; mediaTime is the video's own timeline
      this.framePerfClock = !!meta?.captureTime || meta?.mediaTime === undefined;
      const t = meta?.captureTime ? meta.captureTime / 1000 : meta?.mediaTime ?? now / 1000;
      this.frameT = t;
      this.process(t);
      this.drawOverlay();
      if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(onFrame);
      else requestAnimationFrame((n) => onFrame(n));
    };
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(onFrame);
    else requestAnimationFrame((n) => onFrame(n));
  }

  private process(t: number) {
    const d = this.detector, c = this.calib;
    if (!d || !c) return;
    const tw = 96, th = Math.max(1, Math.round((tw * this.video.videoHeight) / Math.max(1, this.video.videoWidth)));
    if (this.thumbCanvas.width !== tw || this.thumbCanvas.height !== th) {
      this.thumbCanvas.width = tw;
      this.thumbCanvas.height = th;
      this.motion.reset();
    }
    this.thumbCtx.drawImage(this.video, 0, 0, tw, th);
    this.motion.push(rgbaToGray(this.thumbCtx.getImageData(0, 0, tw, th).data, tw, th, t));
    const w = this.roiCanvas.width, h = this.roiCanvas.height;
    this.roiCtx.drawImage(this.video, c.roi.x, c.roi.y, c.roi.w, c.roi.h, 0, 0, w, h);
    const img = this.roiCtx.getImageData(0, 0, w, h);
    d.push(rgbaToGray(img.data, w, h, t));
    if (d.state !== this.state && (this.state === "searching" || this.state === "ready" || this.state === "cooldown")) {
      this.setState(d.state, d.state === "searching" ? this.message : "");
    }
  }

  private drawOverlay() {
    const cv = this.overlay;
    const dpr = window.devicePixelRatio || 1;
    const W = this.host.clientWidth, H = this.host.clientHeight;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }
    const ctx = cv.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const { scale, ox, oy } = this.videoRect();
    const X = (x: number) => ox + x * scale, Y = (y: number) => oy + y * scale;

    const c = this.calib;
    if (c && this.state !== "tap-ball" && this.state !== "tap-target") {
      ctx.setLineDash([6, 6]);
      ctx.strokeStyle = "rgba(255,255,255,0.35)";
      ctx.strokeRect(X(c.roi.x), Y(c.roi.y), c.roi.w * scale, c.roi.h * scale);
      ctx.setLineDash([]);
      const addr = this.detector?.address && this.detector.state !== "searching" ? this.roiToVideo(this.detector.address) : c.ball;
      // target line / direction
      ctx.strokeStyle = "rgba(80,200,255,0.8)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(X(addr.x), Y(addr.y));
      const dx = c.target.x - c.ball.x, dy = c.target.y - c.ball.y;
      ctx.lineTo(X(addr.x + dx), Y(addr.y + dy));
      ctx.stroke();
      ctx.strokeStyle = this.state === "ready" ? "#3ddc84" : this.state === "cooldown" ? "#ffb020" : "#ffd84d";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(X(addr.x), Y(addr.y), Math.max(6, c.ball.r * scale * 1.8), 0, Math.PI * 2);
      ctx.stroke();
    }
    if (this.pendingBall && this.state === "tap-target") {
      ctx.strokeStyle = "#3ddc84";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(X(this.pendingBall.x), Y(this.pendingBall.y), Math.max(6, this.pendingBall.r * scale * 1.8), 0, Math.PI * 2);
      ctx.stroke();
    }
    if (this.flash && performance.now() < this.flash.until) {
      ctx.fillStyle = "#ff4d6d";
      for (const m of this.flash.marks) {
        ctx.beginPath();
        ctx.arc(X(m.x), Y(m.y), 5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    if (this.state === "tap-ball" || this.state === "tap-target") {
      const text = this.status.message;
      ctx.font = "600 15px system-ui, sans-serif";
      const tw = Math.min(W - 20, ctx.measureText(text).width + 24);
      ctx.fillStyle = "rgba(0,0,0,0.7)";
      ctx.fillRect((W - tw) / 2, 12, tw, 32);
      ctx.fillStyle = "#fff";
      ctx.textAlign = "center";
      ctx.fillText(text, W / 2, 33, W - 30);
    }
  }
}

function cameraErrorText(e: Error): string {
  switch (e.name) {
    case "NotAllowedError":
      return "camera access was refused. Allow it in System Settings → Privacy & Security → Camera.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "no camera found.";
    case "NotReadableError":
      return "the camera is in use by another app (FaceTime, Zoom, Photo Booth…). Close it and press Start / stop.";
    default:
      return e.message || e.name || "unknown problem";
  }
}

/** Warn when the camera is placed so that shots can't be tracked well. */
export function placementWarning(c: Calibration): string {
  const ft = (m: number) => (m / 0.3048).toFixed(1);
  const ahead = flightInView(c);
  if (ahead !== null && ahead < 1.5)
    return `Only ${ft(ahead)} ft of ball flight is in the picture (camera about ${ft(c.z0)} ft away). A fast shot can leave it between two frames: move the camera back to 8–10 ft, or put the ball nearer the edge of the picture away from the target.`;
  if (c.z0 < 1.5) return `The camera is only about ${ft(c.z0)} ft from the ball. ${c.role === "faceon" ? "8–10" : "7–10"} ft works best.`;
  return "";
}

export async function listCameras(): Promise<MediaDeviceInfo[]> {
  const all = await navigator.mediaDevices.enumerateDevices();
  return all.filter((d) => d.kind === "videoinput");
}
