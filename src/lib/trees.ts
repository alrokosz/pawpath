/**
 * Tree crowns from LiDAR (scripts/lidar/derive.py) and how much sun they let through.
 *
 * A crown is modelled as a disc of radius r spanning heights [crownBase(h), h]. Its shadow on
 * the ground is that disc swept along the sun direction: a capsule. Unlike a building it's
 * partly see-through, and for deciduous trees how see-through depends on the date.
 */

export interface Tree {
  lng: number;
  lat: number;
  /** crown radius, m */
  r: number;
  /** top height above ground, m */
  h: number;
  evergreen: boolean;
}

export type TreeRow = [lng: number, lat: number, r: number, h: number, evergreen: 0 | 1];

export const fromRows = (rows: TreeRow[]): Tree[] =>
  rows.map(([lng, lat, r, h, e]) => ({ lng, lat, r, h, evergreen: e === 1 }));

/** Height of the bottom of the crown — street trees are limbed up to clear sidewalks. */
export const crownBase = (h: number) => Math.max(2, h * 0.35);

/** Fraction of direct sun that passes through a crown. */
export interface Transmittance {
  deciduous: number;
  evergreen: number;
}

// Typical values for urban canopy: full leaf blocks ~85% of direct sun; bare branches still
// block ~45%; conifers ~80% year-round.
const LEAF_ON = 0.15;
const LEAF_OFF = 0.55;
const EVERGREEN = 0.2;

// Minneapolis phenology (day of year): leaf-out late April → late May; colour and drop late
// September → start of November. Smoothstepped so the change is gradual, like the real thing.
const LEAF_OUT: [number, number] = [115, 142];
const LEAF_DROP: [number, number] = [268, 306];

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

/** 0 = bare, 1 = full leaf */
export function leafCover(date: Date): number {
  const doy = (Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) - Date.UTC(date.getFullYear(), 0, 0)) / 86_400_000;
  return smooth(LEAF_OUT[0], LEAF_OUT[1], doy) * (1 - smooth(LEAF_DROP[0], LEAF_DROP[1], doy));
}

export function transmittance(date: Date): Transmittance {
  const leaf = leafCover(date);
  return { deciduous: LEAF_OFF + (LEAF_ON - LEAF_OFF) * leaf, evergreen: EVERGREEN };
}

/** sunlit values are stored as bytes: 0 = full shade, LIT = full sun */
export const LIT = 255;
