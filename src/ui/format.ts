import type { Metric, ShotResult, Source } from "../types";

export const fmt = {
  mph: (mps: number) => (mps / 0.44704).toFixed(1),
  yd: (m: number) => (m / 0.9144).toFixed(0),
  ft: (m: number) => (m / 0.3048).toFixed(0),
  deg: (d: number) => d.toFixed(1),
  rpm: (r: number) => Math.round(r).toLocaleString(),
  smash: (s: number) => s.toFixed(2),
};

/** "4.2 R" / "3.1 L" style for left-right numbers. */
export function lr(v: number, digits = 1): string {
  if (Math.abs(v) < 0.05) return (0).toFixed(digits);
  return `${Math.abs(v).toFixed(digits)} ${v > 0 ? "R" : "L"}`;
}

export const SOURCE_LABEL: Record<Source, string> = {
  measured: "measured",
  estimated: "est.",
  assumed: "assumed",
  simulated: "sim",
};

export function pathLabel(path: Metric, hand: ShotResult["hand"]): string {
  if (path.source === "assumed") return "";
  if (Math.abs(path.value) < 1.5) return "neutral";
  const right = path.value > 0;
  return right === (hand === "right") ? "in-to-out" : "out-to-in";
}

const HTML_ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** Make text safe to put in innerHTML, including inside quoted attributes. */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}
