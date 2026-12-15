export const MPS_PER_MPH = 0.44704;
export const M_PER_YD = 0.9144;
export const M_PER_FT = 0.3048;
export const DEG = Math.PI / 180;
export const mph = (mps: number) => mps / MPS_PER_MPH;
export const toMps = (mphV: number) => mphV * MPS_PER_MPH;
export const yd = (m: number) => m / M_PER_YD;
export const ft = (m: number) => m / M_PER_FT;
