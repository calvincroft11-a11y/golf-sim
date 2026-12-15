import { spinComponents } from "../physics/flight";
import type { Metric, ShotResult } from "../types";
import { fmt, lr, pathLabel, SOURCE_LABEL } from "./format";

function tile(label: string, value: string, unit: string, m?: Metric, extra = ""): string {
  const src = m ? `<span class="src src-${m.source}" title="${sourceHelp(m.source)}">${SOURCE_LABEL[m.source]}</span>` : "";
  return `<div class="tile"><div class="tile-label">${label}${src}</div><div class="tile-value">${value}<span class="unit">${unit}</span></div>${extra ? `<div class="tile-extra">${extra}</div>` : ""}</div>`;
}

function sourceHelp(s: Metric["source"]): string {
  switch (s) {
    case "measured":
      return "Measured from the camera frames";
    case "estimated":
      return "Estimated from measured values with golf physics (D-plane, tour data)";
    case "assumed":
      return "Not observable with the current setup — a default is used";
    case "simulated":
      return "From the ball-flight simulation";
  }
}

export function renderStats(el: HTMLElement, s: ShotResult | null) {
  if (!s) {
    el.innerHTML = `<div class="empty">Hit a shot (or press <b>Test shot</b>) to see numbers here.</div>`;
    return;
  }
  const { backspin, sidespin } = spinComponents(s.spinRpm.value, s.spinAxisDeg.value);
  // derived from total spin + axis, so they carry the less certain of the two labels
  const spinSrc: Metric = { value: 0, source: s.spinAxisDeg.source === "assumed" ? "assumed" : s.spinRpm.source };
  const faceCls = `face-${s.faceLabel}`;
  const facePct = Math.max(-1, Math.min(1, s.faceDeg.value / 8));
  const ftp = s.faceToPathDeg.value;
  // face right of path curves the ball right: a fade for a right-hander, a draw for a left-hander
  const shape = s.directionDeg.source === "assumed" ? "" : Math.abs(ftp) < 1.5 ? "straight" : ftp > 0 === (s.hand === "right") ? "fade/slice" : "draw/hook";
  el.innerHTML = `
    <div class="face-card ${faceCls}">
      <div class="face-title">Club face <span class="src src-${s.faceDeg.source}">${SOURCE_LABEL[s.faceDeg.source]}</span></div>
      <div class="face-label">${s.faceLabel.toUpperCase()}</div>
      <div class="face-gauge"><div class="face-needle" style="--a:${(facePct * 35).toFixed(1)}deg"></div></div>
      <div class="face-sub">${lr(s.faceDeg.value)}° to target · ${lr(ftp)}° to path${shape ? ` · ${shape}` : ""}</div>
    </div>
    <div class="tiles">
      ${tile("Carry", fmt.yd(s.carry.value), "yd", s.carry)}
      ${tile("Total", fmt.yd(s.total.value), "yd", s.total)}
      ${tile("Offline", lr(s.offline.value / 0.9144, 0), "yd", s.offline)}
      ${tile("Ball speed", fmt.mph(s.ballSpeed.value), "mph", s.ballSpeed)}
      ${tile("Club speed", fmt.mph(s.clubSpeed.value), "mph", s.clubSpeed)}
      ${tile("Smash", fmt.smash(s.smash.value), "", s.smash)}
      ${tile("Launch", fmt.deg(s.launchDeg.value), "°", s.launchDeg)}
      ${tile("Direction", lr(s.directionDeg.value), "°", s.directionDeg)}
      ${tile("Club path", lr(s.pathDeg.value), "°", s.pathDeg, pathLabel(s.pathDeg, s.hand))}
      ${tile("Spin", fmt.rpm(s.spinRpm.value), "rpm", s.spinRpm)}
      ${tile("Backspin", fmt.rpm(backspin), "rpm", spinSrc)}
      ${tile("Sidespin", Math.abs(sidespin) < 50 ? "0" : `${fmt.rpm(Math.abs(sidespin))} ${sidespin > 0 ? "R" : "L"}`, "rpm", spinSrc)}
      ${tile("Spin axis", lr(s.spinAxisDeg.value), "°", s.spinAxisDeg)}
      ${tile("Apex", fmt.ft(s.apex.value), "ft", s.apex)}
    </div>
    ${s.notes.length ? `<ul class="notes">${s.notes.map((n) => `<li>${n}</li>`).join("")}</ul>` : ""}
  `;
}
