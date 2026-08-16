/**
 * Drag-to-adjust: bend the user's drawing toward where they dropped the route, like pulling
 * a rope. Points near the grab move with it (cosine falloff over a window that grows with how
 * far you pulled); the centre lands exactly on the drop point and is pinned, so the re-match
 * must pass through it.
 */
export type LngLat = [number, number];

export function deformStroke(stroke: LngLat[], grab: LngLat, drop: LngLat): { stroke: LngLat[]; pin: number } {
  const lat0 = stroke[0][1];
  const kx = 111_320 * Math.cos((lat0 * Math.PI) / 180), ky = 111_320;
  const dist = (a: LngLat, b: LngLat) => Math.hypot((a[0] - b[0]) * kx, (a[1] - b[1]) * ky);

  // distance along the ink, and the ink point closest to where the route was grabbed
  const cum = [0];
  for (let i = 1; i < stroke.length; i++) cum.push(cum[i - 1] + dist(stroke[i], stroke[i - 1]));
  let pin = 0, bd = Infinity;
  stroke.forEach((p, i) => {
    const d = dist(p, grab);
    if (d < bd) { bd = d; pin = i; }
  });

  const centre = stroke[pin];
  const dx = drop[0] - centre[0], dy = drop[1] - centre[1];
  const W = Math.min(Math.max(dist(drop, grab) * 2.5, 60), 300);
  const out = stroke.map((p, i): LngLat => {
    const s = Math.abs(cum[i] - cum[pin]);
    if (s >= W) return p;
    const f = 0.5 * (1 + Math.cos((Math.PI * s) / W));
    return [p[0] + dx * f, p[1] + dy * f];
  });
  out[pin] = drop;
  return { stroke: out, pin };
}
