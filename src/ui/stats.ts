import { dispersionFor, landingOffline } from "../physics/dispersion";
import { spinComponents } from "../physics/flight";
import type { Metric, ShotResult } from "../types";
import { fmt, lr, pathLabel, SOURCE_LABEL } from "./format";

const DASH = "–";

function tile(label: string, value: string, unit: string, m?: Pick<Metric, "source">, extra = ""): string {
  const src = m ? `<span class="src src-${m.source}" title="${sourceHelp(m.source)}">${SOURCE_LABEL[m.source]}</span>` : "";
  return `<div class="tile"><div class="tile-label">${label}${src}</div><div class="tile-value">${value}<span class="unit">${value === DASH ? "" : unit}</span></div>${extra ? `<div class="tile-extra">${extra}</div>` : ""}</div>`;
}

const group = (title: string, tiles: string[]) => `<div class="group-title">${title}</div>${tiles.join("")}`;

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

/** "4.2 in ahead" style for a distance along the target line. */
function aheadBehind(m: number): { value: string; extra: string } {
  const inches = m / 0.0254;
  if (Math.abs(inches) < 0.05) return { value: "0.0", extra: "at the ball" };
  return { value: Math.abs(inches).toFixed(1), extra: inches > 0 ? "ahead of the ball" : "behind the ball" };
}

export function renderStats(el: HTMLElement, s: ShotResult | null, session: ShotResult[] = []) {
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
  const yd = (m: number) => lr(m / 0.9144, 1);

  const landOff = s.carryOffline ?? { value: landingOffline(s), source: "simulated" as const };
  const disp = dispersionFor(session, s.club);
  const low = s.lowPoint ? aheadBehind(s.lowPoint.value) : null;
  const strike = s.strikeOffsetMm;
  const strikeIn = strike ? strike.value / 25.4 : 0;
  const t = s.tempo;

  el.innerHTML = `
    <div class="face-card ${faceCls}">
      <div class="face-title">Club face <span class="src src-${s.faceDeg.source}">${SOURCE_LABEL[s.faceDeg.source]}</span></div>
      <div class="face-label">${s.faceLabel.toUpperCase()}</div>
      <div class="face-gauge"><div class="face-needle" style="--a:${(facePct * 35).toFixed(1)}deg"></div></div>
      <div class="face-sub">${lr(s.faceDeg.value)}° to target · ${lr(ftp)}° to path</div>
      ${s.shape ? `<div class="shape"><div class="face-title">Shot shape <span class="src src-${s.shape.source}">${SOURCE_LABEL[s.shape.source]}</span></div><div class="shape-label">${s.shape.label}</div></div>` : ""}
    </div>
    <div class="tiles">
      ${group("Ball", [
        tile("Ball speed", fmt.mph(s.ballSpeed.value), "mph", s.ballSpeed),
        tile("Smash factor", fmt.smash(s.smash.value), "", s.smash),
        tile("Launch angle", fmt.deg(s.launchDeg.value), "°", s.launchDeg),
        tile("Launch direction", lr(s.directionDeg.value), "°", s.directionDeg),
      ])}
      ${group("Spin", [
        tile("Spin rate", fmt.rpm(s.spinRpm.value), "rpm", s.spinRpm),
        tile("Backspin", fmt.rpm(backspin), "rpm", spinSrc),
        tile("Sidespin", Math.abs(sidespin) < 50 ? "0" : `${fmt.rpm(Math.abs(sidespin))} ${sidespin > 0 ? "R" : "L"}`, "rpm", spinSrc),
        tile("Spin axis", lr(s.spinAxisDeg.value), "°", s.spinAxisDeg),
      ])}
      ${group("Flight", [
        tile("Carry", fmt.yd(s.carry.value), "yd", s.carry),
        tile("Total", fmt.yd(s.total.value), "yd", s.total),
        tile("Landing offline", yd(landOff.value), "yd", landOff, `${yd(s.offline.value)} yd at rest`),
        tile("Curve", s.curve ? yd(s.curve.value) : DASH, "yd", s.curve, "off the start line"),
        tile("Apex", fmt.ft(s.apex.value), "ft", s.apex, s.apexDist ? `${fmt.yd(s.apexDist.value)} yd out` : ""),
        tile("Descent angle", fmt.deg(s.descentDeg.value), "°", s.descentDeg),
        tile(
          "Dispersion",
          disp && disp.n > 1 ? `±${(disp.offlineSd / 0.9144).toFixed(1)}` : DASH,
          "yd",
          undefined,
          disp && disp.n > 1 ? `carry ±${(disp.carrySd / 0.9144).toFixed(1)} yd · ${disp.n} shots` : "needs 2+ shots with this club",
        ),
      ])}
      ${group("Club", [
        tile("Club speed", fmt.mph(s.clubSpeed.value), "mph", s.clubSpeed),
        tile("Attack angle", fmt.deg(s.attackDeg.value), "°", s.attackDeg, s.attackDeg.value < 0 ? "hitting down" : "hitting up"),
        tile("Club path", lr(s.pathDeg.value), "°", s.pathDeg, pathLabel(s.pathDeg, s.hand)),
        tile("Face to target", lr(s.faceDeg.value), "°", s.faceDeg),
        tile("Face to path", lr(ftp), "°", s.faceToPathDeg),
        tile("Dynamic loft", s.dynamicLoftDeg ? fmt.deg(s.dynamicLoftDeg.value) : DASH, "°", s.dynamicLoftDeg),
        tile("Spin loft", s.spinLoftDeg ? fmt.deg(s.spinLoftDeg.value) : DASH, "°", s.spinLoftDeg),
        tile("Low point", low ? low.value : DASH, "in", s.lowPoint, low?.extra ?? ""),
        tile(
          "Impact location",
          strike ? (strikeIn < 0.1 ? "Center" : strikeIn.toFixed(1)) : DASH,
          strike && strikeIn >= 0.1 ? "in" : "",
          strike,
          strike ? (strike.source === "assumed" ? "needs a measured club speed" : strikeIn < 0.1 ? "from smash factor" : "off center · toe/heel not seen") : "",
        ),
      ])}
      ${group("Swing", [
        tile("Tempo", t ? t.ratio.value.toFixed(1) : DASH, ": 1", t?.ratio, t ? `${t.backswing.toFixed(2)} s back · ${t.downswing.toFixed(2)} s down` : "not caught on this shot"),
      ])}
    </div>
    ${s.notes.length ? `<ul class="notes">${s.notes.map((n) => `<li>${n}</li>`).join("")}</ul>` : ""}
  `;
}
