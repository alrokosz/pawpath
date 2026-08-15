/**
 * Route morphing: line two polylines up so that a morph between them keeps the streets they
 * share exactly where they are, and only the parts that differ glide across.
 *
 * Both routes come from the same street graph, so a shared street is literally the same
 * vertices. We find the longest common subsequence of vertices (both directions — two loops
 * often share a street but walk it opposite ways), pin those as anchors, and resample each
 * stretch between consecutive anchors to the same number of points on both sides. The result
 * is two equal-length point lists: interpolate them index by index.
 */

export type Pt = [number, number];

export interface MorphPair {
  from: Pt[];
  to: Pt[];
  /** 0..1 position of each point along the target route — for staggering the morph */
  along: Float32Array;
  /** true where a point belongs to a stretch that actually moves */
  moving: Uint8Array;
}

const STEP_M = 6; // resample spacing for the moving stretches

const key = (p: Pt) => `${p[0].toFixed(7)},${p[1].toFixed(7)}`;

/** Longest common subsequence of vertices → matched index pairs, in order. */
function lcs(a: string[], b: string[]): [number, number][] {
  const n = a.length, m = b.length;
  // DP table of lengths, row-major Uint16 (routes are a few hundred vertices)
  const w = m + 1;
  const dp = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
  const out: [number, number][] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { out.push([i, j]); i++; j++; }
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) i++;
    else j++;
  }
  return out;
}

function metres(a: Pt, b: Pt) {
  const kx = 111_320 * Math.cos((a[1] * Math.PI) / 180);
  return Math.hypot((b[0] - a[0]) * kx, (b[1] - a[1]) * 111_320);
}

/** `count` points spaced evenly by length along pts (inclusive of both ends). */
function resample(pts: Pt[], count: number): Pt[] {
  if (pts.length === 1) return Array.from({ length: count }, () => pts[0]);
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + metres(pts[i - 1], pts[i]));
  const total = cum[cum.length - 1];
  const out: Pt[] = [];
  let k = 0;
  for (let s = 0; s < count; s++) {
    const d = (total * s) / (count - 1);
    while (k < pts.length - 2 && cum[k + 1] < d) k++;
    const seg = cum[k + 1] - cum[k] || 1;
    const t = Math.min(Math.max((d - cum[k]) / seg, 0), 1);
    out.push([pts[k][0] + (pts[k + 1][0] - pts[k][0]) * t, pts[k][1] + (pts[k + 1][1] - pts[k][1]) * t]);
  }
  return out;
}

const pathLen = (pts: Pt[]) => pts.reduce((s, p, i) => (i ? s + metres(pts[i - 1], p) : 0), 0);

export function alignRoutes(A: Pt[], B: Pt[]): MorphPair {
  const ka = A.map(key);
  const fwd = lcs(ka, B.map(key));
  const Brev = [...B].reverse();
  const rev = lcs(ka, Brev.map(key));
  // Walk B in whichever direction shares more with A (the morph has no visible direction).
  const flip = rev.length > fwd.length;
  const b = flip ? Brev : B;
  const anchors = flip ? rev : fwd;
  // Always anchor both ends, so every stretch is bounded.
  if (!anchors.length || anchors[0][0] !== 0 || anchors[0][1] !== 0) anchors.unshift([0, 0]);
  const last: [number, number] = [A.length - 1, b.length - 1];
  const tail = anchors[anchors.length - 1];
  if (tail[0] !== last[0] || tail[1] !== last[1]) anchors.push(last);

  const from: Pt[] = [], to: Pt[] = [], moving: number[] = [];
  for (let s = 0; s < anchors.length - 1; s++) {
    const [i0, j0] = anchors[s], [i1, j1] = anchors[s + 1];
    const subA = A.slice(i0, i1 + 1), subB = b.slice(j0, j1 + 1);
    const shared = i1 - i0 === 1 && j1 - j0 === 1 && key(A[i0]) === key(b[j0]) && key(A[i1]) === key(b[j1]);
    let fa: Pt[], tb: Pt[];
    if (shared) { fa = subA; tb = subB; }
    else {
      const n = Math.max(2, Math.ceil(Math.max(pathLen(subA), pathLen(subB)) / STEP_M) + 1);
      fa = resample(subA, n);
      tb = resample(subB, n);
    }
    // skip the first point of every stretch after the first (it's the previous stretch's last)
    for (let k = s ? 1 : 0; k < fa.length; k++) {
      from.push(fa[k]);
      to.push(tb[k]);
      moving.push(shared ? 0 : 1);
    }
  }

  // along: arc-length fraction on the target, for a wave that sweeps the route in order
  const along = new Float32Array(to.length);
  let acc = 0;
  for (let i = 1; i < to.length; i++) { acc += metres(to[i - 1], to[i]); along[i] = acc; }
  for (let i = 0; i < to.length; i++) along[i] /= acc || 1;
  return { from, to, along, moving: Uint8Array.from(moving) };
}

/** Points of the morph at progress t (0..1). Each point eases on its own slightly delayed
 *  clock, so the change sweeps along the route like it's being re-threaded. */
export function morphAt(m: MorphPair, t: number, wave = 0.35): Pt[] {
  const out: Pt[] = new Array(m.from.length);
  for (let i = 0; i < m.from.length; i++) {
    const local = Math.min(Math.max((t - wave * m.along[i]) / (1 - wave), 0), 1);
    const e = local * local * (3 - 2 * local); // smoothstep per point (the global t is a spring)
    const a = m.from[i], b = m.to[i];
    out[i] = [a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e];
  }
  // Blending a straight stretch into a stretch with corners makes small zigzags mid-flight.
  // Soften the moving parts while in transit; the amount is 0 at both ends, so the start and
  // end shapes stay exact.
  const amount = Math.sin(Math.PI * Math.min(Math.max(t, 0), 1)) * 0.85;
  if (amount < 0.01) return out;
  const R = 3;
  const smooth: Pt[] = out.slice();
  for (let i = 0; i < out.length; i++) {
    if (!m.moving[i]) continue;
    let sx = 0, sy = 0, n = 0;
    for (let k = Math.max(0, i - R); k <= Math.min(out.length - 1, i + R); k++) { sx += out[k][0]; sy += out[k][1]; n++; }
    smooth[i] = [out[i][0] + (sx / n - out[i][0]) * amount, out[i][1] + (sy / n - out[i][1]) * amount];
  }
  return smooth;
}
