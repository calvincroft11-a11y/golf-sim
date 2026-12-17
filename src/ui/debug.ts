import type { ShotDebug } from "../vision/detector";

/** Film strip of the frames around impact with what the detector found. */
export function renderDebug(el: HTMLElement, d: ShotDebug | null, title = "") {
  el.innerHTML = "";
  if (!d) {
    el.innerHTML = `<div class="empty">Frames around impact appear here after a shot, from whichever camera saw it last.</div>`;
    return;
  }
  if (title) {
    const t = document.createElement("div");
    t.className = "strip-title";
    t.textContent = title;
    el.append(t);
  }
  d.frames.forEach((f, i) => {
    const wrap = document.createElement("figure");
    const c = document.createElement("canvas");
    c.width = f.w;
    c.height = f.h;
    const ctx = c.getContext("2d")!;
    const img = ctx.createImageData(f.w, f.h);
    for (let j = 0; j < f.data.length; j++) {
      const v = f.data[j];
      img.data[j * 4] = img.data[j * 4 + 1] = img.data[j * 4 + 2] = v;
      img.data[j * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    const lw = Math.max(1.5, f.w / 300);
    for (const m of d.marks.filter((m) => m.frame === i)) {
      ctx.strokeStyle = m.kind === "ball" ? "#ff4d6d" : m.kind === "club" ? "#4dd2ff" : "#3ddc84";
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.arc(m.x, m.y, Math.max(4, f.w / 80), 0, Math.PI * 2);
      ctx.stroke();
    }
    const cap = document.createElement("figcaption");
    const k = d.first + i;
    cap.textContent = k === 0 ? "last frame at address" : k < 0 ? `${k}` : `+${k}`;
    wrap.append(c, cap);
    el.append(wrap);
  });
}
