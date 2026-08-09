import { LIT } from "./trees";
import type { ExposureResult } from "../workers/exposure.worker";
import { walkComfort } from "./thermal";

/**
 * Neighbourhood-wide walking comfort per time step: mean over the street pieces of how close
 * the pavement is to ~60 °F (walkComfort, the same rule the route planner uses, for any
 * breed). Averaged over an evenly spread sample of ≤4k pieces: the neighbourhood mean is the
 * same to a fraction of a percent, at a tenth of the main-thread cost.
 */
export function comfortSeries(res: ExposureResult): Float32Array {
  const nS = res.steps.length;
  const nP = res.surface.length;
  const out = new Float32Array(nS);
  const stride = Math.max(1, Math.floor(nP / 4000));
  for (let s = 0; s < nS; s++) {
    let sum = 0, n = 0;
    for (let p = 0; p < nP; p += stride, n++) sum += walkComfort(res.temp[p * nS + s]);
    out[s] = sum / n;
  }
  return out;
}

/** Index of the street piece nearest a point (where the dog is standing). */
export function nearestPiece(res: ExposureResult, [lng, lat]: [number, number]) {
  const kx = Math.cos((lat * Math.PI) / 180);
  let best = 0, bd = Infinity;
  for (let p = 0, n = res.pieces.length / 4; p < n; p++) {
    const x = ((res.pieces[4 * p] + res.pieces[4 * p + 2]) / 2 - lng) * kx;
    const y = (res.pieces[4 * p + 1] + res.pieces[4 * p + 3]) / 2 - lat;
    const d = x * x + y * y;
    if (d < bd) { bd = d; best = p; }
  }
  return best;
}

/** Interpolated temperature + sunlit fraction of one piece at minute t. */
export function pieceAt(res: ExposureResult, p: number, t: number) {
  const nS = res.steps.length;
  const { i, k } = stepAt(res, t);
  const T = res.temp[p * nS + i] * (1 - k) + res.temp[p * nS + i + 1] * k;
  const lit = (res.sunlit[p * nS + i] * (1 - k) + res.sunlit[p * nS + i + 1] * k) / LIT;
  return { T, lit };
}

/** Fractional index into the exposure time steps for local minute `t`. */
export function stepAt(res: ExposureResult, t: number) {
  const s = res.steps;
  if (t <= s[0]) return { i: 0, k: 0 };
  if (t >= s[s.length - 1]) return { i: s.length - 2, k: 1 };
  const dt = s[1] - s[0]; // uniform steps
  const f = (t - s[0]) / dt;
  const i = Math.min(Math.floor(f), s.length - 2);
  return { i, k: f - i };
}

/** Interpolate a per-step series at minute `t` (NaN-tolerant). */
export function seriesAt(res: ExposureResult, series: Float32Array, t: number) {
  const { i, k } = stepAt(res, t);
  const a = series[i], b = series[i + 1];
  if (Number.isNaN(a)) return b;
  if (Number.isNaN(b)) return a;
  return a + (b - a) * k;
}

export interface Window {
  start: number;
  end: number;
  peak: number; // minute of best comfort inside the window
}

/**
 * The best walking windows of the day: contiguous daylight spans whose neighbourhood-wide
 * comfort is close to the day's best. These are what the dial "magnetises" to. Relative to the
 * day, not absolute: on a bitter day the best window is simply the warmest stretch.
 */
export function bestWindows(res: ExposureResult, comfort: Float32Array, from: number, to: number): Window[] {
  const { steps } = res;
  let max = 0;
  for (let i = 0; i < steps.length; i++) if (steps[i] >= from && steps[i] <= to) max = Math.max(max, comfort[i]);
  if (max <= 0) return [];
  const thr = max * 0.92;
  const out: Window[] = [];
  let cur: Window | null = null;
  for (let i = 0; i < steps.length; i++) {
    const t = steps[i];
    const ok = t >= from && t <= to && comfort[i] >= thr;
    if (ok) {
      if (!cur) cur = { start: t, end: t, peak: t };
      cur.end = t;
      if (comfort[i] > comfort[steps.indexOf(cur.peak)]) cur.peak = t;
    } else if (cur) {
      out.push(cur);
      cur = null;
    }
  }
  if (cur) out.push(cur);
  return out.filter((w) => w.end - w.start >= 20);
}
