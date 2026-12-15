import { clubById } from "../physics/clubs";
import { dispersionByClub } from "../physics/dispersion";
import type { ShotResult } from "../types";
import { fmt, lr } from "./format";

export function renderHistory(el: HTMLElement, shots: ShotResult[], onSelect: (s: ShotResult) => void, onDelete: (s: ShotResult) => void) {
  if (!shots.length) {
    el.innerHTML = `<div class="empty">No shots yet this session.</div>`;
    return;
  }
  const avg = (k: (s: ShotResult) => number) => shots.reduce((a, s) => a + k(s), 0) / shots.length;
  const y = (m: number) => (m / 0.9144).toFixed(1);
  const disp = dispersionByClub(shots).filter((d) => d.n > 1);
  el.innerHTML = `
    ${
      disp.length
        ? `<table class="dispersion">
      <thead><tr><th></th><th>Dispersion</th><th>Shots</th><th>Avg carry</th><th>Carry ±</th><th>Avg offline</th><th>Offline ±</th><th>Width</th><th>Depth</th></tr></thead>
      <tbody>${disp
        .map(
          (d) => `<tr><td></td><td>${clubById(d.club).name}</td><td>${d.n}</td><td>${fmt.yd(d.carryMean)} yd</td><td>${y(d.carrySd)}</td>
          <td>${lr(d.offlineMean / 0.9144)} yd</td><td>${y(d.offlineSd)}</td><td>${y(d.width)} yd</td><td>${y(d.depth)} yd</td></tr>`,
        )
        .join("")}</tbody>
    </table>`
        : ""
    }
    <table class="shots">
      <thead><tr><th>#</th><th>Club</th><th>Ball</th><th>Club</th><th>Launch</th><th>Dir</th><th>Face</th><th>Shape</th><th>Spin</th><th>Carry</th><th>Total</th><th>Offline</th><th></th></tr></thead>
      <tbody>
        ${shots
          .map(
            (s, i) => `<tr data-i="${i}">
          <td>${shots.length - i}</td><td>${clubById(s.club).id}</td>
          <td>${fmt.mph(s.ballSpeed.value)}</td><td>${fmt.mph(s.clubSpeed.value)}</td>
          <td>${fmt.deg(s.launchDeg.value)}°</td><td>${lr(s.directionDeg.value)}°</td>
          <td class="face-${s.faceLabel}">${s.faceLabel}</td><td>${s.shape?.label ?? ""}</td><td>${fmt.rpm(s.spinRpm.value)}</td>
          <td><b>${fmt.yd(s.carry.value)}</b></td><td>${fmt.yd(s.total.value)}</td><td>${lr(s.offline.value / 0.9144, 0)}</td>
          <td><button class="del" data-i="${i}" title="Delete shot">✕</button></td></tr>`,
          )
          .join("")}
      </tbody>
      <tfoot><tr><td></td><td>avg</td><td>${fmt.mph(avg((s) => s.ballSpeed.value))}</td><td>${fmt.mph(avg((s) => s.clubSpeed.value))}</td>
        <td>${fmt.deg(avg((s) => s.launchDeg.value))}°</td><td>${lr(avg((s) => s.directionDeg.value))}°</td><td></td><td></td>
        <td>${fmt.rpm(avg((s) => s.spinRpm.value))}</td><td><b>${fmt.yd(avg((s) => s.carry.value))}</b></td><td>${fmt.yd(avg((s) => s.total.value))}</td>
        <td>${lr(avg((s) => s.offline.value) / 0.9144, 0)}</td><td></td></tr></tfoot>
    </table>`;
  el.querySelectorAll<HTMLTableRowElement>("table.shots tbody tr").forEach((tr) => tr.addEventListener("click", () => onSelect(shots[Number(tr.dataset.i)])));
  el.querySelectorAll<HTMLButtonElement>("button.del").forEach((b) =>
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      onDelete(shots[Number(b.dataset.i)]);
    }),
  );
}
