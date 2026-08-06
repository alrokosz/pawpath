// OSM walk networks are full of near-misses: a park path stops 6 m short of the trail it
// obviously meets, a driveway centreline ends beside the sidewalk without sharing a node.
// To a router those are walls. This joins every dead end to the nearest other walkway within
// GAP_M with a short "connector" way, splitting the target line so both share an exact point.
//
// Usage: node scripts/connect-gaps.mjs  (rewrites public/data/north-loop-streets.json in place)
// Also imported by fetch-streets.mjs so fresh downloads get the same treatment.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export const GAP_M = 15;

export function connectGaps(ways) {
  const lat0 = ways[0]?.line[0][1] ?? 45;
  const kx = 111_320 * Math.cos((lat0 * Math.PI) / 180), ky = 111_320;
  const key = (p) => `${p[0].toFixed(6)},${p[1].toFixed(6)}`;

  // node degree by exact coordinate (endpoints count 1, interior vertices 2)
  const deg = new Map();
  for (const w of ways)
    w.line.forEach((p, i) => deg.set(key(p), (deg.get(key(p)) || 0) + (i === 0 || i === w.line.length - 1 ? 1 : 2)));

  // segment grid for nearest-segment queries
  const CELL = 30;
  const grid = new Map();
  const cell = (x, y) => `${Math.floor(x / CELL)},${Math.floor(y / CELL)}`;
  const xy = (p) => [p[0] * kx, p[1] * ky];
  ways.forEach((w, wi) => {
    for (let i = 0; i < w.line.length - 1; i++) {
      const [ax, ay] = xy(w.line[i]), [bx, by] = xy(w.line[i + 1]);
      const x0 = Math.floor((Math.min(ax, bx) - GAP_M) / CELL), x1 = Math.floor((Math.max(ax, bx) + GAP_M) / CELL);
      const y0 = Math.floor((Math.min(ay, by) - GAP_M) / CELL), y1 = Math.floor((Math.max(ay, by) + GAP_M) / CELL);
      for (let cx = x0; cx <= x1; cx++)
        for (let cy = y0; cy <= y1; cy++) {
          const k = `${cx},${cy}`;
          (grid.get(k) ?? grid.set(k, []).get(k)).push([wi, i]);
        }
    }
  });

  const links = []; // { from: [lng,lat], way, seg, t, q: [lng,lat], surface }
  ways.forEach((w, wi) => {
    for (const end of [0, w.line.length - 1]) {
      const p = w.line[end];
      if (deg.get(key(p)) !== 1) continue;
      const [px, py] = xy(p);
      let best = null, bd = GAP_M;
      for (const [sj, i] of grid.get(cell(px, py)) ?? []) {
        // not the segments this end belongs to
        if (sj === wi && (end === 0 ? i < 2 : i > w.line.length - 4)) continue;
        const [ax, ay] = xy(ways[sj].line[i]), [bx, by] = xy(ways[sj].line[i + 1]);
        const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy || 1e-9;
        const t = Math.min(Math.max(((px - ax) * dx + (py - ay) * dy) / L, 0), 1);
        const d = Math.hypot(px - ax - dx * t, py - ay - dy * t);
        if (d < bd) { bd = d; best = { way: sj, seg: i, t, len: Math.sqrt(L) }; }
      }
      if (!best) continue;
      const line = ways[best.way].line;
      const a = line[best.seg], b = line[best.seg + 1];
      // within 1.5 m of a vertex → just use the vertex
      let q;
      if (best.t * best.len < 1.5) { q = a; best.t = 0; }
      else if ((1 - best.t) * best.len < 1.5) { q = b; best.t = 1; }
      else q = [a[0] + (b[0] - a[0]) * best.t, a[1] + (b[1] - a[1]) * best.t];
      links.push({ from: p, ...best, q, surface: w.surface, offStreet: !!w.offStreet });
    }
  });

  // insert split points (per way, per segment, highest t first so indices stay valid)
  const byWay = new Map();
  for (const l of links) if (l.t > 0 && l.t < 1) (byWay.get(l.way) ?? byWay.set(l.way, []).get(l.way)).push(l);
  for (const [wi, ls] of byWay) {
    ls.sort((x, y) => y.seg - x.seg || y.t - x.t);
    for (const l of ls) ways[wi].line.splice(l.seg + 1, 0, l.q);
  }
  const connectors = links.map((l) => ({ id: null, kind: "connector", surface: l.surface, name: null, offStreet: l.offStreet, line: [l.from, l.q] }));
  ways.push(...connectors);
  return connectors.length;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = new URL("../public/data/north-loop-streets.json", import.meta.url);
  const data = JSON.parse(await readFile(url, "utf8"));
  if (data.ways.some((w) => w.kind === "connector")) {
    console.log("already connected; re-run fetch-streets.mjs for a fresh copy");
    process.exit(0);
  }
  const n = connectGaps(data.ways);
  data.connectors = n;
  await writeFile(url, JSON.stringify(data));
  console.log(`added ${n} connectors (gap ≤ ${GAP_M} m)`);
}
