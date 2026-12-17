/**
 * Send a camera's impact frames from the phone to the hub over the signalling
 * socket. Raw grey frames are far too big for it, so each frame goes as its
 * own small JPEG message (the relay drops anything over 64 kB).
 */
import type { CameraRole } from "./types";
import type { GrayFrame } from "./vision/gray";
import type { ShotDebug } from "./vision/detector";
import type { Msg } from "./net";

const MAX_W = 480;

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

/** Messages carrying one shot's debug strip: a header, then one per frame. */
export function encodeDebug(d: ShotDebug, role: CameraRole, why: string | null): Msg[] {
  const id = Math.random().toString(36).slice(2, 10);
  const src = d.frames[0];
  const k = src && src.w > MAX_W ? MAX_W / src.w : 1;
  const header: DebugHeader = {
    type: "debug",
    id,
    role,
    why,
    n: d.frames.length,
    first: d.first,
    tImpact: d.tImpact,
    marks: d.marks.map((m) => ({ ...m, x: m.x * k, y: m.y * k })),
  };
  const full = document.createElement("canvas");
  const small = document.createElement("canvas");
  const frames: Msg[] = d.frames.map((f, i) => {
    full.width = f.w;
    full.height = f.h;
    const ctx = full.getContext("2d")!;
    const img = ctx.createImageData(f.w, f.h);
    for (let j = 0; j < f.data.length; j++) {
      const v = f.data[j];
      img.data[j * 4] = img.data[j * 4 + 1] = img.data[j * 4 + 2] = v;
      img.data[j * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    small.width = Math.max(1, Math.round(f.w * k));
    small.height = Math.max(1, Math.round(f.h * k));
    small.getContext("2d")!.drawImage(full, 0, 0, small.width, small.height);
    let url = small.toDataURL("image/jpeg", 0.75);
    if (url.length > 60_000) url = small.toDataURL("image/jpeg", 0.4);
    return { type: "debug-frame", id, i, t: f.t, url };
  });
  return [header as unknown as Msg, ...frames];
}

/** Hub side: collects a strip's frames and hands it over once all have arrived. */
export class DebugAssembler {
  private cur: { h: DebugHeader; frames: (GrayFrame | null)[]; left: number } | null = null;

  constructor(private done: (d: ShotDebug, h: DebugHeader) => void) {}

  header(h: DebugHeader) {
    this.cur = { h, frames: new Array(h.n).fill(null), left: h.n };
    if (!h.n) this.finish();
  }

  async frame(m: Msg) {
    const cur = this.cur;
    if (!cur || m.id !== cur.h.id || typeof m.url !== "string" || cur.frames[m.i] !== null) return;
    const img = new Image();
    img.src = m.url;
    try {
      await img.decode();
    } catch {
      return;
    }
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(img, 0, 0);
    const rgba = ctx.getImageData(0, 0, c.width, c.height).data;
    const data = new Uint8Array(c.width * c.height);
    for (let j = 0; j < data.length; j++) data[j] = rgba[j * 4];
    if (this.cur !== cur) return;
    cur.frames[m.i] = { w: c.width, h: c.height, data, t: m.t };
    if (--cur.left === 0) this.finish();
  }

  private finish() {
    const cur = this.cur!;
    this.cur = null;
    this.done({ frames: cur.frames as GrayFrame[], first: cur.h.first, marks: cur.h.marks, tImpact: cur.h.tImpact }, cur.h);
  }
}
