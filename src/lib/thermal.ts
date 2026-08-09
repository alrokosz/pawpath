// Pavement surface-temperature model.
//
// Steady state (linearised surface energy balance):
//   T_eq = T_air + (absorbed solar − net longwave loss) / h
// with h a combined convective + radiative transfer coefficient that rises with wind.
// Pavement doesn't jump to T_eq — it has thermal mass — so we relax toward it with a
// first-order lag (time constant τ per surface). That lag is why a sidewalk that just
// fell into shade is still warm, and one that just came into sun is still icy.

export type Surface = "asphalt" | "concrete" | "pavers" | "deck" | "natural";

interface SurfaceProps {
  albedo: number;
  /** thermal time constant, minutes */
  tau: number;
  /** extra cooling (W/m²K) — evaporation from grass/soil */
  hExtra: number;
}

export const SURFACES: Record<Surface, SurfaceProps> = {
  asphalt: { albedo: 0.08, tau: 50, hExtra: 0 },
  concrete: { albedo: 0.3, tau: 60, hExtra: 0 },
  pavers: { albedo: 0.25, tau: 55, hExtra: 0 },
  deck: { albedo: 0.35, tau: 15, hExtra: 0 },
  natural: { albedo: 0.22, tau: 25, hExtra: 25 },
};

export const SURFACE_LIST: Surface[] = ["asphalt", "concrete", "pavers", "deck", "natural"];

/** Fraction of diffuse sky light a shaded spot between buildings still receives. */
const SHADE_SKY_VIEW = 0.55;

export interface WeatherAt {
  air: number; // °C
  direct: number; // W/m² on horizontal
  diffuse: number; // W/m²
  wind: number; // m/s at 10 m
  cloud: number; // 0..1
  snow: number; // m
}

/** `sunlit`: fraction of direct sun reaching the surface (1 open, 0 building shadow, between
 *  under a tree crown). */
export function equilibriumTemp(w: WeatherAt, surface: Surface, sunlit: number): number {
  const p = SURFACES[surface];
  const albedo = surface === "natural" && w.snow > 0.02 ? 0.8 : p.albedo;
  const sky = sunlit + (1 - sunlit) * SHADE_SKY_VIEW;
  const solar = (w.direct * sunlit + w.diffuse * sky) * (1 - albedo);
  // Net longwave loss to the sky: large under clear skies, small under cloud.
  const longwave = 50 * (1 - 0.8 * w.cloud);
  const h = 18 + 4 * Math.min(w.wind * 0.7, 8) + p.hExtra; // 10 m wind → ~street level
  return w.air + (solar - longwave) / h;
}

/** Advance a surface temperature by `dtMin` minutes toward its equilibrium. */
export function relax(T: number, Teq: number, surface: Surface, dtMin: number): number {
  return T + (Teq - T) * (1 - Math.exp(-dtMin / SURFACES[surface].tau));
}

// ── Paw comfort ──
// Thresholds commonly cited for dogs' paw pads: ~52 °C burns within a minute; 43 °C+ is
// uncomfortable; below freezing brings ice and de-icing salt; very cold pavement hurts.

export type Band = "too-cold" | "freezing" | "comfortable" | "hot" | "too-hot";

export const BANDS: { band: Band; min: number; label: string }[] = [
  { band: "too-cold", min: -Infinity, label: "Too cold" },
  { band: "freezing", min: -10, label: "Freezing" },
  { band: "comfortable", min: 0, label: "Comfortable" },
  { band: "hot", min: 43, label: "Hot" },
  { band: "too-hot", min: 52, label: "Too hot" },
];

export function bandOf(T: number): Band {
  let b: Band = "too-cold";
  for (const x of BANDS) if (T >= x.min) b = x.band;
  return b;
}

/** Pavement temperature that's pleasant underfoot in any season (~60 °F). */
export const IDEAL_PAVEMENT_C = 15.5;

/**
 * 0..1 how good a stretch of pavement at T °C is to walk on, for route planning. Same for
 * every dog: breed differences only matter at the extremes, and there everyone wants the same
 * thing — the warmest streets when it's cold, the coolest when it's hot. A bell around ~60 °F
 * does exactly that, and is nearly flat close to it, so mild days don't reshuffle routes over
 * differences no paw would notice.
 */
export function walkComfort(T: number): number {
  const d = (T - IDEAL_PAVEMENT_C) / 13;
  return Math.exp(-d * d);
}

/** 0..1 comfort for a paw on a surface at T °C (1 = no concern). */
export function pawComfort(T: number): number {
  if (T >= 2 && T <= 40) return 1;
  if (T > 40) return Math.max(0, 1 - (T - 40) / 12); // 0 at 52 °C
  return Math.max(0, 1 - (2 - T) / 14); // 0 at −12 °C
}
