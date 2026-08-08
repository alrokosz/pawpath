import type { Map as MlMap } from "maplibre-gl";

/**
 * Fast lng/lat → screen projection for the current camera.
 *
 * On a flat (unpitched) map, Web Mercator over a few km is linear to well under a pixel:
 * screen = origin + J·(lng − lng₀, lat − lat₀), with J the projection's Jacobian at the view
 * centre (bearing included). That's two multiply-adds per point instead of a MapLibre
 * `project()` call, which matters when thousands of building corners move on every pan frame.
 * Pitched views fall back to the exact projection.
 */
export function projector(map: MlMap): (lng: number, lat: number) => [number, number] {
  if (map.getPitch() > 0.5) return (lng, lat) => {
    const p = map.project([lng, lat]);
    return [p.x, p.y];
  };
  const c = map.getCenter();
  const o = map.project([c.lng, c.lat]);
  const d = 0.001;
  const ex = map.project([c.lng + d, c.lat]), ny = map.project([c.lng, c.lat + d]);
  // Use the latitude derivative at the point's own latitude band: Mercator stretches with
  // sec(lat), so correct the y-term by the local scale ratio (exact enough over a city).
  const jxx = (ex.x - o.x) / d, jxy = (ex.y - o.y) / d;
  const jyx = (ny.x - o.x) / d, jyy = (ny.y - o.y) / d;
  const lat0 = (c.lat * Math.PI) / 180;
  const merc = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
  const m0 = merc(c.lat), k = (180 / Math.PI) * Math.cos(lat0); // d(merc)/d(lat°) at centre, inverted
  return (lng, lat) => {
    const dl = lng - c.lng, dm = (merc(lat) - m0) * k; // dm ≈ lat − lat₀ near the centre, exact in Mercator
    return [o.x + jxx * dl + jyx * dm, o.y + jxy * dl + jyy * dm];
  };
}

/** Visible lng/lat bounds grown by `marginM` metres (for shadows reaching in from off-screen). */
export function paddedBounds(map: MlMap, marginM: number) {
  const b = map.getBounds();
  const dLat = marginM / 111_320, dLng = marginM / (111_320 * Math.cos((b.getCenter().lat * Math.PI) / 180));
  return { west: b.getWest() - dLng, east: b.getEast() + dLng, south: b.getSouth() - dLat, north: b.getNorth() + dLat };
}
