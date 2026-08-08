// Screen-space lighting derived from the real sun, so UI chrome is lit like the map.
import type { SunState } from "./time";

const HORIZON_FADE = 0.07; // radians — must match the map's ambient wash

/** 0 = full sun, 1 = sun on/below horizon (everything in shade). */
export function ambientShade(sun: SunState) {
  return Math.min(Math.max(1 - sun.altitude / HORIZON_FADE, 0), 1);
}

/**
 * Direction + length of a cast shadow on screen for an object `elevation` px above the page.
 * Shadow compass bearing is azimuth + 180°; rotating the map by `bearingDeg` rotates the
 * screen projection by the same amount, so card shadows stay parallel to building shadows.
 */
export function castShadow(sun: SunState, bearingDeg: number, elevation: number) {
  const alt = Math.max(sun.altitude, 0.02);
  const ratio = Math.min(1 / Math.tan(alt), 4); // long but not absurd near the horizon
  const theta = sun.azimuth + Math.PI - (bearingDeg * Math.PI) / 180;
  const len = elevation * ratio * 0.45;
  return {
    dx: Math.sin(theta) * len,
    dy: -Math.cos(theta) * len,
    len,
    ambient: ambientShade(sun),
  };
}

/** Build a CSS box-shadow: a sun-cast shadow plus a constant soft contact shadow. */
export function sunBoxShadow(sun: SunState, bearingDeg: number, elevation: number) {
  const { dx, dy, len, ambient } = castShadow(sun, bearingDeg, elevation);
  const direct = 0.2 * (1 - ambient); // direct shadow fades out as everything goes to shade
  const blur = elevation * 1.2 + len * 0.6; // longer shadows get softer penumbras
  return (
    `${dx.toFixed(1)}px ${dy.toFixed(1)}px ${blur.toFixed(1)}px rgba(20,28,55,${direct.toFixed(3)}), ` +
    `0 1px ${(elevation * 0.6).toFixed(1)}px rgba(20,28,55,${(0.08 + 0.06 * ambient).toFixed(3)})`
  );
}

// ── Sky color, interpolated in OKLCH so the blend stays luminous (no muddy RGB midpoints) ──

type Oklch = [l: number, c: number, h: number];
const TWILIGHT: Oklch = [0.82, 0.07, 300];
const GOLDEN: Oklch = [0.9, 0.09, 70];
const DAY: Oklch = [0.93, 0.05, 230];

function mixOklch(a: Oklch, b: Oklch, t: number): Oklch {
  let dh = b[2] - a[2];
  if (dh > 180) dh -= 360;
  if (dh < -180) dh += 360; // shortest way round the hue wheel
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, (a[2] + dh * t + 360) % 360];
}

const deg = (r: number) => (r * 180) / Math.PI;

export function skyColor(sun: SunState): string {
  const a = deg(sun.altitude);
  const c =
    a <= 0 ? TWILIGHT
    : a < 6 ? mixOklch(TWILIGHT, GOLDEN, a / 6)
    : a < 16 ? mixOklch(GOLDEN, DAY, (a - 6) / 10)
    : DAY;
  return `oklch(${c[0].toFixed(3)} ${c[1].toFixed(3)} ${c[2].toFixed(1)})`;
}
