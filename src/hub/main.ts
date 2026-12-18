import QRCode from "qrcode";
import "../style.css";
import { CameraController, listCameras, type CamStatus } from "../camera";
import { Signaling, newCode, newToken } from "../net";
import { newId } from "../reliable";
import { CLUBS } from "../physics/clubs";
import { DebugAssembler, type DebugHeader } from "../debugwire";
import { combineShot } from "../physics/combine";
import { ShotAssembler } from "./assembler";
import { PreviewReceiver } from "../rtc";
import { fakeMeasurements } from "../testshot";
import type { CameraRole, DtlMeasurement, FaceOnMeasurement, Hand, Measurement, ShotResult } from "../types";
import { renderDebug } from "../ui/debug";
import type { FlightView, View } from "../ui/flight3d";
import { renderHistory } from "../ui/history";
import { escapeHtml } from "../ui/format";
import { renderStats } from "../ui/stats";

declare const __LAN_HOST__: string;

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

// --- settings -----------------------------------------------------------------
type LaptopRole = CameraRole | "off";
const store = {
  get: (k: string, d: string) => localStorage.getItem(`golfsim.${k}`) ?? d,
  set: (k: string, v: string) => localStorage.setItem(`golfsim.${k}`, v),
};
let code = store.get("code", "");
if (!code) {
  code = newCode();
  store.set("code", code);
}
// Secret that proves this hub owns the code's shot history. Unlike the code,
// it never leaves this device except to the shot API.
let token = store.get("token", "");
if (!token) {
  token = newToken();
  store.set("token", token);
}
const api = (path: string, init: RequestInit = {}) =>
  fetch(path, { ...init, headers: { ...(init.headers as Record<string, string>), authorization: `Bearer ${token}` } });
const settings = {
  club: store.get("club", "7i"),
  hand: store.get("hand", "right") as Hand,
  laptopRole: store.get("laptopRole", "dtl") as LaptopRole,
};
const phoneRole = (): CameraRole => (settings.laptopRole === "faceon" ? "dtl" : "faceon");

// --- UI wiring ----------------------------------------------------------------
const clubSel = $<HTMLSelectElement>("#club");
clubSel.innerHTML = CLUBS.map((c) => `<option value="${c.id}">${c.name}</option>`).join("");
clubSel.value = settings.club;
clubSel.onchange = () => {
  settings.club = clubSel.value;
  store.set("club", settings.club);
};
const handSel = $<HTMLSelectElement>("#hand");
handSel.value = settings.hand;
handSel.onchange = () => {
  settings.hand = handSel.value as Hand;
  store.set("hand", settings.hand);
  sendConfig();
};
const roleSel = $<HTMLSelectElement>("#laptop-role");
roleSel.value = settings.laptopRole;

// three.js is most of the bundle: load the 3D range on its own so the dashboard appears first.
let view: FlightView | null = null;
let queuedShot: ShotResult | null = null;
import("../ui/flight3d").then(({ FlightView }) => {
  view = new FlightView($("#range"));
  const active = document.querySelector<HTMLButtonElement>("[data-view].active");
  if (active) view.setView(active.dataset.view as View);
  if (queuedShot) showShot(queuedShot);
});
document.querySelectorAll<HTMLButtonElement>("[data-view]").forEach((b) =>
  b.addEventListener("click", () => {
    view?.setView(b.dataset.view as View);
    document.querySelectorAll("[data-view]").forEach((x) => x.classList.toggle("active", x === b));
  }),
);

const statsEl = $("#stats");
renderStats(statsEl, null);
renderDebug($("#debug"), null);

// tabs
document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("active", x === b));
    document.querySelectorAll<HTMLElement>(".tab").forEach((t) => (t.hidden = t.id !== b.dataset.tab));
  }),
);

function toast(text: string, kind: "info" | "warn" = "info") {
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = text;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), 6000);
}

// --- laptop camera --------------------------------------------------------------
const cam = new CameraController($("#laptop-cam"), settings.laptopRole === "off" ? "faceon" : settings.laptopRole, "laptop", "user");
const camSel = $<HTMLSelectElement>("#camera-device");
const fovInput = $<HTMLInputElement>("#fov");
fovInput.value = String(cam.hfov);
fovInput.onchange = () => cam.setHfov(Number(fovInput.value) || 66);
let laptopStatus: CamStatus = cam.status;
cam.onStatus = (s) => {
  laptopStatus = s;
  renderCamStatus($("#laptop-status"), s, settings.laptopRole === "off");
};
const camName = (r: CameraRole) => (r === "faceon" ? "face-on" : "down-the-line");
cam.onMeasurement = (m, d, impactMs) => {
  renderDebug($("#debug"), d, `Laptop (${camName(m.role)}) — shot measured`);
  m.impactAt = sig.toServerTime(impactMs);
  assembler.add(m);
};
// keep the frames of a shot that couldn't be tracked, so you can see why
cam.onMiss = (why, d, impactMs) => {
  renderDebug($("#debug"), d, `Laptop (${camName(cam.role)}) — missed: ${why}`);
  if (cam.role === "faceon") assembler.faceOnMissed(why, sig.toServerTime(impactMs));
  else toast(why, "warn");
};

async function refreshCameraList() {
  const cams = await listCameras();
  const cur = camSel.value || store.get("cameraId", "");
  camSel.innerHTML = cams.map((c, i) => `<option value="${escapeHtml(c.deviceId)}">${escapeHtml(c.label || `Camera ${i + 1}`)}</option>`).join("");
  if (cams.some((c) => c.deviceId === cur)) camSel.value = cur;
}
async function startLaptopCam() {
  if (settings.laptopRole === "off") return;
  const wanted = camSel.value || store.get("cameraId", "") || undefined;
  try {
    await cam.start(wanted);
    await refreshCameraList();
    const using = cam.deviceId;
    if (using) camSel.value = using;
    if (wanted && using && using !== wanted) {
      // remember the one that works, so the next launch doesn't trip over it again
      store.set("cameraId", using);
      toast("The camera picked last time isn't available, so the laptop is using its default camera.");
    }
  } catch {
    toast(`Couldn't open the laptop camera: ${cam.status.message.replace(/^Camera error: /, "")}`, "warn");
    await refreshCameraList().catch(() => {});
  }
}
cam.onEnded = () => toast("The laptop camera stopped. Press Start / stop to turn it back on.", "warn");
// cameras come and go (Continuity Camera, USB webcams): keep the list current
navigator.mediaDevices?.addEventListener("devicechange", () => void refreshCameraList());
$("#cam-start").onclick = () => (cam.stream ? cam.stop() : startLaptopCam());
$("#cam-calibrate").onclick = () => cam.beginCalibration();
camSel.onchange = () => {
  store.set("cameraId", camSel.value);
  if (cam.stream) startLaptopCam();
};
roleSel.onchange = () => {
  settings.laptopRole = roleSel.value as LaptopRole;
  store.set("laptopRole", settings.laptopRole);
  if (settings.laptopRole === "off") cam.stop();
  else {
    cam.setRole(settings.laptopRole);
    if (!cam.stream) startLaptopCam();
  }
  updateRoleLabels();
  sendConfig();
};

function renderCamStatus(el: HTMLElement, s: CamStatus | null, off = false) {
  if (off) {
    el.innerHTML = `<span class="pill">off</span>`;
    return;
  }
  if (!s) {
    el.innerHTML = `<span class="pill">not connected</span>`;
    return;
  }
  // The phone's status comes over the network from whoever holds the pairing code: never trust it as HTML.
  const cls = s.state === "ready" ? "ok" : s.state === "off" ? "" : s.state === "cooldown" ? "hit" : "wait";
  const fps = Number(s.fps) > 0 ? `${Number(s.fps).toFixed(0)} fps` : "–";
  const size = Number(s.width) > 0 ? ` · ${Number(s.width)}×${Number(s.height)}` : "";
  el.innerHTML = `<span class="pill ${cls}">${escapeHtml(String(s.state))}</span> <span class="muted">${s.role === "faceon" ? "face-on" : "down-the-line"} · ${fps}${size}</span><div class="cam-msg">${escapeHtml(String(s.message ?? ""))}</div>`;
}

function updateRoleLabels() {
  $("#laptop-role-label").textContent = settings.laptopRole === "off" ? "off" : settings.laptopRole === "faceon" ? "face-on" : "down-the-line";
  $("#phone-role-label").textContent = phoneRole() === "faceon" ? "face-on" : "down-the-line";
}
updateRoleLabels();

// --- phone pairing ------------------------------------------------------------
const sig = new Signaling(code, "hub");
let phoneStatus: (CamStatus & { at: number }) | null = null;
let phoneConnected = false;

function phoneUrl() {
  let origin = location.origin;
  if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && typeof __LAN_HOST__ === "string" && __LAN_HOST__) {
    origin = `${location.protocol}//${__LAN_HOST__}${location.port ? `:${location.port}` : ""}`;
  }
  return `${origin}/phone.html?code=${code}`;
}
$("#pair-code").textContent = code;
const url = phoneUrl();
$<HTMLAnchorElement>("#phone-link").href = url;
$("#phone-link").textContent = url.replace(/^https?:\/\//, "");
QRCode.toCanvas($<HTMLCanvasElement>("#qr"), url, { width: 168, margin: 1 });
if (location.protocol !== "https:" && !/^(localhost|127\.)/.test(location.hostname)) {
  toast("The phone camera needs HTTPS. Use the deployed site or `npm run dev:https`.", "warn");
}

function sendConfig() {
  sig.send({ type: "config", role: phoneRole(), hand: settings.hand });
}
function setPhoneConnected(up: boolean) {
  phoneConnected = up;
  $("#phone-panel").classList.toggle("connected", up);
  if (!up) {
    phoneStatus = null;
    renderCamStatus($("#phone-status"), null);
  }
}
sig.on("welcome", (m) => {
  setPhoneConnected(m.peers.includes("phone"));
  if (phoneConnected) sendConfig();
});
sig.on("peer-joined", () => {
  setPhoneConnected(true);
  sendConfig();
  toast("Phone connected");
});
sig.on("peer-left", () => {
  setPhoneConnected(false);
  toast("Phone disconnected", "warn");
});
sig.on("connection", (m) => $("#server-pill").classList.toggle("ok", m.up));
sig.on("status", (m) => {
  phoneStatus = { ...(m.status as CamStatus), at: performance.now() };
  if (!phoneConnected) setPhoneConnected(true);
  renderCamStatus($("#phone-status"), phoneStatus);
});
sig.on("measurement", (m) => assembler.add(m.m as Measurement));
sig.on("miss", (m) => {
  if (m.role === "faceon") assembler.faceOnMissed(String(m.why), typeof m.impactAt === "number" ? m.impactAt : null);
  else toast(`Phone (down-the-line): ${m.why}`, "warn");
});
// the phone's frames around impact, for the Impact frames tab
const phoneDebug = new DebugAssembler((d, h: DebugHeader) =>
  renderDebug($("#debug"), d, `Phone (${camName(h.role)}) — ${h.why ? `missed: ${h.why}` : "shot measured"}`),
);
sig.on("debug", (m) => phoneDebug.header(m as unknown as DebugHeader));
sig.on("debug-frame", (m) => void phoneDebug.frame(m));
sig.on("hello", () => sendConfig());

const phoneVideo = $<HTMLVideoElement>("#phone-video");
new PreviewReceiver(sig, (s) => {
  phoneVideo.srcObject = s;
  $("#phone-panel").classList.toggle("has-video", !!s);
});
setInterval(() => {
  $("#rtt").textContent = sig.connected ? `${sig.rtt.toFixed(0)} ms` : "offline";
}, 1000);

// --- shot assembly ------------------------------------------------------------
function faceOnStatus(): CamStatus | null {
  if (settings.laptopRole === "faceon") return cam.stream ? laptopStatus : null;
  return phoneStatus && performance.now() - phoneStatus.at < 5000 ? phoneStatus : null;
}

function dtlActive(): boolean {
  const laptopDtl = settings.laptopRole === "dtl" && laptopStatus.calibrated;
  const phoneDtl = phoneRole() === "dtl" && !!phoneStatus?.calibrated && performance.now() - phoneStatus.at < 5000;
  return laptopDtl || phoneDtl;
}

const assembler = new ShotAssembler({
  now: () => performance.now(),
  setTimer: (fn, ms) => window.setTimeout(fn, ms),
  clearTimer: (id) => clearTimeout(id as number),
  dtlActive,
  onShot: (fo, dtl) => {
    const shot = combineShot(fo, dtl, settings);
    showShot(shot);
    saveShot(shot);
  },
  onNoFaceOn: (miss) => toast(whyNoFaceOn(miss), "warn"),
});

/** The down-the-line camera fired but no face-on measurement came: say why, as precisely as we can. */
function whyNoFaceOn(miss: string | null): string {
  const fo = faceOnStatus();
  const where = settings.laptopRole === "faceon" ? "laptop" : "phone";
  if (miss) return `No ball speed: the face-on camera (${where}) saw the ball leave but couldn't measure it. ${miss} The Impact frames tab shows what it saw.`;
  if (!fo) return `No ball speed: the face-on camera (${where}) isn't connected or running.`;
  if (!fo.calibrated) return `No ball speed: the face-on camera (${where}) isn't calibrated yet.`;
  if (fo.state === "ready")
    return "The down-the-line camera thought it saw a shot, but the face-on camera still sees the ball sitting at address, so it was ignored. Usually that's the club or your feet hiding the ball from the down-the-line camera at address. If you did hit it, the face-on camera has locked onto something else: recalibrate it.";
  if (fo.state === "searching")
    return `No ball speed: the face-on camera (${where}) wasn't ready — it hadn't locked onto the ball at address. Wait until it shows "ready" before you swing.${fo.message && !/^Looking for/.test(fo.message) ? ` It says: ${fo.message}` : ""}`;
  return `No ball speed: the face-on camera (${where}) didn't report the shot (it was "${fo.state}").`;
}

// --- shots & history ----------------------------------------------------------
let shots: ShotResult[] = [];

function showShot(s: ShotResult) {
  renderStats(statsEl, s, shots);
  if (!view) {
    queuedShot = s;
    return;
  }
  view.play(s.trajectory, s.landIndex, s.flightTime);
}

// Shots not yet confirmed saved, kept in this browser so they survive a
// reload or an outage and are retried until the server has them.
const unsavedKey = `unsaved.${code}`;
let unsaved: ShotResult[] = (() => {
  try {
    return JSON.parse(store.get(unsavedKey, "[]")) as ShotResult[];
  } catch {
    return [];
  }
})();
const persistUnsaved = () => {
  try {
    store.set(unsavedKey, JSON.stringify(unsaved));
  } catch {
    /* storage full: they're still retried while this tab is open */
  }
};
let flushing = false;

function updateSaveNote() {
  $("#history-note").textContent = unsaved.length
    ? `${unsaved.length} shot${unsaved.length > 1 ? "s" : ""} not saved to the database yet — kept in this browser and retried automatically.`
    : "";
}

async function flushUnsaved() {
  if (flushing) return;
  flushing = true;
  try {
    while (unsaved.length) {
      const s = unsaved[0];
      const r = await api("/api/shots", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: code, shot: s }) });
      if (!r.ok) break;
      const id = ((await r.json()) as { id: number }).id;
      unsaved = unsaved.filter((x) => x.uid !== s.uid);
      persistUnsaved();
      const live = shots.find((x) => x.uid === s.uid);
      if (live) live.id = id;
      // deleted while it was being saved: delete it on the server too
      else await api(`/api/shots/${id}?session=${code}`, { method: "DELETE" }).catch(() => {});
    }
  } catch {
    /* offline: try again later */
  } finally {
    flushing = false;
    updateSaveNote();
  }
}

function saveShot(s: ShotResult) {
  s.uid ??= newId();
  shots.unshift(s);
  renderStats(statsEl, s, shots); // dispersion now includes this shot
  drawHistory();
  unsaved.push(s);
  if (unsaved.length > 200) unsaved = unsaved.slice(-200);
  persistUnsaved();
  void flushUnsaved();
}
window.addEventListener("online", () => void flushUnsaved());
sig.on("connection", (m) => m.up && void flushUnsaved());
setInterval(() => unsaved.length && void flushUnsaved(), 30_000);

function drawHistory() {
  renderHistory(
    $("#history"),
    shots,
    (s) => showShot(s),
    async (s) => {
      shots = shots.filter((x) => x !== s);
      drawHistory();
      if (s.uid && unsaved.some((x) => x.uid === s.uid)) {
        unsaved = unsaved.filter((x) => x.uid !== s.uid);
        persistUnsaved();
        updateSaveNote();
      }
      if (s.id) await api(`/api/shots/${s.id}?session=${code}`, { method: "DELETE" }).catch(() => {});
    },
  );
}

async function loadHistory() {
  try {
    const r = await api(`/api/shots?session=${code}&limit=100`);
    if (r.ok) shots = (await r.json()) as ShotResult[];
  } catch {
    /* offline */
  }
  // add shots still waiting to be saved, unless the server already has them
  const have = new Set(shots.map((s) => s.uid).filter(Boolean));
  // the server's times are SQLite UTC ("2026-12-18 09:30:00"), local ones ISO
  const when = (t: string) => Date.parse(/^\d{4}-\d\d-\d\d \d/.test(t) ? `${t.replace(" ", "T")}Z` : t) || 0;
  shots = [...unsaved.filter((s) => !have.has(s.uid)), ...shots].sort((a, b) => when(b.at) - when(a.at));
  drawHistory();
  if (shots[0]) renderStats(statsEl, shots[0], shots);
  updateSaveNote();
  void flushUnsaved();
}
loadHistory();

$("#test-shot").onclick = () => {
  const { fo, dtl } = fakeMeasurements(settings.club, settings.hand);
  assembler.add(dtl);
  assembler.add(fo);
};
$("#clear-lines").onclick = () => view?.clearHistory();

// start the laptop camera straight away if it's been used before
if (settings.laptopRole !== "off" && store.get("cameraUsed", "")) startLaptopCam();
$("#cam-start").addEventListener("click", () => store.set("cameraUsed", "1"));
renderCamStatus($("#laptop-status"), cam.status, settings.laptopRole === "off");
