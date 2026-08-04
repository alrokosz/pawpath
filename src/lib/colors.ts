// Surface-temperature color scale, anchored on the paw-safety thresholds so color = meaning:
// deep blue (too cold) → ice blue (freezing) → neutral green (comfortable) → amber (hot) → red (burns).

const STOPS: [number, [number, number, number]][] = [
  [-15, [47, 84, 200]],
  [-5, [104, 160, 245]],
  [0, [150, 205, 235]],
  [4, [94, 186, 150]],
  [30, [120, 190, 110]],
  [43, [245, 166, 35]],
  [52, [224, 69, 43]],
  [60, [150, 20, 60]],
];

export const LUT_MIN = -20;
export const LUT_MAX = 65;
export const LUT_SIZE = 256;

function colorFor(T: number): string {
  if (T <= STOPS[0][0]) return rgb(STOPS[0][1]);
  for (let i = 1; i < STOPS.length; i++) {
    const [t1, c1] = STOPS[i];
    const [t0, c0] = STOPS[i - 1];
    if (T <= t1) {
      const k = (T - t0) / (t1 - t0);
      return rgb([c0[0] + (c1[0] - c0[0]) * k, c0[1] + (c1[1] - c0[1]) * k, c0[2] + (c1[2] - c0[2]) * k]);
    }
  }
  return rgb(STOPS[STOPS.length - 1][1]);
}
const rgb = ([r, g, b]: number[]) => `rgb(${r | 0},${g | 0},${b | 0})`;

/** Pre-baked colors so the per-frame draw only buckets pieces by index. */
export const TEMP_LUT: string[] = Array.from({ length: LUT_SIZE }, (_, i) =>
  colorFor(LUT_MIN + (i / (LUT_SIZE - 1)) * (LUT_MAX - LUT_MIN)),
);

export function lutIndex(T: number) {
  const k = (T - LUT_MIN) / (LUT_MAX - LUT_MIN);
  return Math.max(0, Math.min(LUT_SIZE - 1, Math.round(k * (LUT_SIZE - 1))));
}

export const tempColor = (T: number) => TEMP_LUT[lutIndex(T)];
export const LEGEND_STOPS = STOPS;
