/** 8-bit grayscale frame. `t` is the capture time in seconds. */
export interface GrayFrame {
  w: number;
  h: number;
  data: Uint8Array;
  t: number;
}

export function rgbaToGray(rgba: Uint8ClampedArray, w: number, h: number, t: number, out?: Uint8Array): GrayFrame {
  const data = out && out.length === w * h ? out : new Uint8Array(w * h);
  for (let i = 0, j = 0; j < data.length; i += 4, j++) {
    // integer Rec.601 luma
    data[j] = (rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8;
  }
  return { w, h, data, t };
}

export interface Pt {
  x: number;
  y: number;
}
