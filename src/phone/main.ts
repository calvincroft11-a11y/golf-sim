import "../style.css";
import { CameraController } from "../camera";
import { encodeDebug } from "../debugwire";
import { Signaling } from "../net";
import { parseHubMsg, type HubMsg, type PhoneMsg } from "../protocol";
import { PreviewSender } from "../rtc";
import type { CameraRole } from "../types";

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const params = new URLSearchParams(location.search);
const codeInput = $<HTMLInputElement>("#code");
codeInput.value = (params.get("code") || localStorage.getItem("golfsim.phoneCode") || "").toUpperCase();

let sig: Signaling<PhoneMsg, HubMsg> | null = null;
let preview: PreviewSender | null = null;
let role: CameraRole = "faceon";
const cam = new CameraController($("#phone-cam"), role, "phone", "environment");
let wakeLock: { release(): Promise<void> } | null = null;

function setStatus(text: string) {
  $("#status").textContent = text;
}

cam.onStatus = (s) => {
  $("#cam-msg").textContent = s.message;
  $("#cam-state").textContent = `${s.state}${s.fps ? ` · ${s.fps.toFixed(0)} fps` : ""}`;
  $("#cam-state").className = `pill ${s.state === "ready" ? "ok" : s.state === "cooldown" ? "hit" : "wait"}`;
  sig?.send({ type: "status", status: s });
};
// Measurements are resent until the hub confirms them, so a Wi-Fi blip at the
// moment of the shot doesn't lose it. impactAt puts the shot on the server's
// clock so the hub can match it with the laptop camera's half.
cam.onMeasurement = (m, d, impactMs) => {
  m.impactAt = sig?.toServerTime(impactMs) ?? null;
  sig?.sendReliable({ type: "measurement", m });
  navigator.vibrate?.(60);
  sendDebug(() => encodeDebug(d, role, null));
};
// Tell the hub straight away when the ball left but couldn't be measured, so
// it can say why instead of waiting for a shot that isn't coming.
cam.onMiss = (why, d, impactMs) => {
  sig?.sendReliable({ type: "miss", role, why, impactAt: sig?.toServerTime(impactMs) ?? null });
  sendDebug(() => encodeDebug(d, role, why));
};
// the frames go after the measurement, off the hot path
function sendDebug(make: () => PhoneMsg[]) {
  setTimeout(() => {
    for (const m of make()) sig?.send(m);
  }, 50);
}

function setRole(r: CameraRole) {
  role = r;
  cam.setRole(r);
  $("#role").textContent = r === "faceon" ? "Face-on camera" : "Down-the-line camera";
  $("#role-help").textContent =
    r === "faceon"
      ? "Place the phone 8–10 ft from the ball, square to the target line, at about knee height, with the target to one side of the picture."
      : "Place the phone 7–10 ft directly behind the ball on the target line, about hip height, looking at the target.";
}
setRole(role);

async function connect() {
  const code = codeInput.value.trim().toUpperCase();
  if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) {
    setStatus("Enter the 6-character code shown on the laptop.");
    return;
  }
  localStorage.setItem("golfsim.phoneCode", code);
  sig?.close();
  sig = new Signaling<PhoneMsg, HubMsg>(code, "phone", parseHubMsg);
  sig.on("connection", (m) => setStatus(m.up ? `Connected to ${code}` : "Reconnecting…"));
  sig.on("welcome", (m) => {
    sig!.send({ type: "hello" });
    if (m.peers.includes("hub")) preview?.start();
  });
  sig.on("peer-joined", () => {
    sig!.send({ type: "hello" });
    preview?.start();
  });
  sig.on("config", (m) => setRole(m.role));
  $("#join").hidden = true;
  $("#main").hidden = false;
  try {
    await cam.start();
    preview = new PreviewSender(sig, cam.stream!);
    preview.start();
    wakeLock = await (navigator as any).wakeLock?.request("screen").catch(() => null);
  } catch (e) {
    setStatus(`Camera error: ${(e as Error).message}. Allow camera access and reload.`);
  }
}

$("#connect").onclick = connect;
$("#calibrate").onclick = () => cam.beginCalibration();
$("#fov").onchange = () => cam.setHfov(Number(($("#fov") as HTMLInputElement).value) || 66);
($("#fov") as HTMLInputElement).value = String(cam.hfov);
document.addEventListener("visibilitychange", async () => {
  if (document.visibilityState === "visible" && wakeLock) wakeLock = await (navigator as any).wakeLock?.request("screen").catch(() => null);
});
if (location.protocol !== "https:" && location.hostname !== "localhost") {
  setStatus("This page must be opened over HTTPS for the camera to work.");
}
