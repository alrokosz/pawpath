// Pure geometry: building footprints + sun → shadow polygons (in lng/lat).
// A building's shadow on flat ground is the union of its footprint, the footprint
// translated by the shadow vector, and the quad swept by each wall edge.

export type LngLat = [number, number];
export interface Building {
  id: number;
  h: number; // metres
  ring: LngLat[]; // closed ring
}

const M_PER_DEG_LAT = 111_320;
/** Cap shadow length so near-horizon sun doesn't produce km-long slivers. */
const MAX_SHADOW_M = 400;

export interface ShadowVector {
  /** shadow offset per metre of building height, in degrees */
  dLngPerM: number;
  dLatPerM: number;
  /** 0 when the sun is down */
  active: boolean;
}

export function shadowVector(altitude: number, azimuth: number, lat: number): ShadowVector {
  if (altitude <= 0.005) return { dLngPerM: 0, dLatPerM: 0, active: false };
  // Shadow points away from the sun. Azimuth is a compass bearing (0 = N, clockwise),
  // so the sun lies at (east, north) = (sin az, cos az) and the shadow at the negation.
  const lengthPerM = Math.min(1 / Math.tan(altitude), MAX_SHADOW_M / 10);
  const east = -Math.sin(azimuth) * lengthPerM;
  const north = -Math.cos(azimuth) * lengthPerM;
  return {
    dLngPerM: east / (M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180)),
    dLatPerM: north / M_PER_DEG_LAT,
    active: true,
  };
}
