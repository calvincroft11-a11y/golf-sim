/**
 * Playing conditions: thinner air (altitude, heat) carries the ball further;
 * soft or firm ground changes bounce and roll.
 */
export type Firmness = "soft" | "normal" | "firm";

export interface Conditions {
  altitudeM: number;
  tempC: number;
  firmness: Firmness;
}

/** What the flight model was fitted at: sea level, 22.5 °C (72.5 °F) → 1.194 kg/m³. */
export const DEFAULT_CONDITIONS: Conditions = { altitudeM: 0, tempC: 22.5, firmness: "normal" };

const SEA_LEVEL_PA = 101_325;
const R_DRY = 287.05; // J/(kg·K)

/** Dry-air density (kg/m³) from the standard-atmosphere pressure at this altitude and the air temperature. */
export function airDensity(altitudeM: number, tempC: number): number {
  const h = Math.max(-500, Math.min(5000, altitudeM));
  const t = Math.max(-20, Math.min(50, tempC));
  const pressure = SEA_LEVEL_PA * Math.pow(1 - 2.25577e-5 * h, 5.25588);
  return pressure / (R_DRY * (t + 273.15));
}

export const FIRMNESS: Record<Firmness, number> = { soft: 0.75, normal: 1, firm: 1.3 };
