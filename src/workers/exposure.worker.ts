/// <reference lib="webworker" />
// Computes, for every ~10 m piece of walkable street, whether it is in sun or shade and its
// modelled surface temperature at each time step through the day. Runs once per day/dataset;
// the UI then just interpolates these tables as `timeOfDay` moves — no work per frame.

import { crownBase, LIT, type Tree, type Transmittance } from "../lib/trees";
import { equilibriumTemp, pawComfort, relax, SURFACE_LIST, type Surface, type WeatherAt } from "../lib/thermal";
import {
  buildGraph, matchStroke, planLoops, rescore,
  type Graph, type MatchRequest, type RescoreRequest, type RouteRequest, type Segment,
} from "../lib/routing";

export interface ExposureInput {
  center: [number, number];
  buildings: { h: number; ring: [number, number][] }[];
  trees: Tree[];
  /** how much direct sun crowns let through on this date (season) */
  treeT: Transmittance;
  ways: { surface: Surface; name: string | null; offStreet: boolean; line: [number, number][] }[];
  /** time steps (local minutes) and per-step sun + weather, precomputed on the main thread */
  steps: number[];
  sun: { altitude: number; azimuth: number }[];
  weather: WeatherAt[];
}

export interface ExposureResult {
  steps: number[];
  /** [lng0, lat0, lng1, lat1] per piece */
  pieces: Float32Array;
  surface: Uint8Array; // index into SURFACE_LIST
  /** piece-major: [piece * nSteps + step] */
  sunlit: Uint8Array;
  temp: Float32Array;
  /** the same spot modelled as asphalt road surface — what paws hit when crossing */
  tempRoad: Float32Array;
  /** per step */
  meanSun: Float32Array; // mean temp of sunlit pieces (NaN if none)
  meanShade: Float32Array;
  shadeFraction: Float32Array;
  comfort: Float32Array; // mean paw comfort 0..1
}

const PIECE_M = 10;
const CELL_M = 30;
const MAX_RAY_M = 400; // same cap as the drawn shadows

export type WorkerRequest =
  | { type: "compute"; key: string; input: ExposureInput }
  /** switch routing to a day computed earlier (its results are cached on the main thread) */
  | { type: "use"; key: string }
  | { type: "routes"; id: number; req: RouteRequest }
  | { type: "rescore"; id: number; req: RescoreRequest }
  | { type: "match"; id: number; req: MatchRequest };

// Kept after the exposure pass so route requests can be answered without re-sending data.
let graph: Graph | null = null;
const graphs = new Map<string, Graph>(); // per day, so going back to a day is instant

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  if (e.data.type === "routes") {
    const routes = graph ? planLoops(graph, e.data.req) : [];
    self.postMessage({ type: "routes", id: e.data.id, routes });
    return;
  }
  if (e.data.type === "match") {
    const route = graph ? matchStroke(graph, e.data.req) : null;
    self.postMessage({ type: "routes", id: e.data.id, routes: route ? [route] : [] });
    return;
  }
  if (e.data.type === "rescore") {
    const route = graph ? rescore(graph, e.data.req) : null;
    self.postMessage({ type: "routes", id: e.data.id, routes: route ? [route] : [] });
    return;
  }
  if (e.data.type === "use") {
    graph = graphs.get(e.data.key) ?? graph;
    return;
  }
  const { input, key } = e.data;
  const segments: Segment[] = [];
  const res = compute(input, (p) => self.postMessage({ type: "progress", value: p }), segments);
  graph = buildGraph(
    segments, input.ways.map((w) => w.name), input.ways.map((w) => w.offStreet), res.temp, res.tempRoad, res.sunlit, res.steps,
    new Float32Array(input.weather.map((w) => w.air)),
    new Float32Array(input.weather.map((w) => w.direct)),
  );
  graphs.set(key, graph);
  self.postMessage({ type: "done", key, result: res }, [
    res.pieces.buffer, res.surface.buffer, res.sunlit.buffer, res.temp.buffer, res.tempRoad.buffer,
    res.meanSun.buffer, res.meanShade.buffer, res.shadeFraction.buffer, res.comfort.buffer,
  ]);
};

function compute(input: ExposureInput, progress: (p: number) => void, segments: Segment[]): ExposureResult {
  const [lng0, lat0] = input.center;
  const mPerLat = 111_320;
  const mPerLng = 111_320 * Math.cos((lat0 * Math.PI) / 180);
  const toXY = ([lng, lat]: [number, number]) => [(lng - lng0) * mPerLng, (lat - lat0) * mPerLat];

  // ── Buildings in local metres + uniform grid index ──
  const bx: Float64Array[] = [];
  const by: Float64Array[] = [];
  const bh: number[] = [];
  const bbox: number[][] = [];
  for (const b of input.buildings) {
    const xs = new Float64Array(b.ring.length);
    const ys = new Float64Array(b.ring.length);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    b.ring.forEach((p, i) => {
      const [x, y] = toXY(p);
      xs[i] = x; ys[i] = y;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    });
    bx.push(xs); by.push(ys); bh.push(b.h); bbox.push([minX, minY, maxX, maxY]);
  }
  const maxH = Math.max(...bh, 1);
  const grid = new Map<number, number[]>();
  const key = (cx: number, cy: number) => (cx + 10_000) * 20_000 + (cy + 10_000);
  bbox.forEach(([a, b, c, d], i) => {
    for (let cx = Math.floor(a / CELL_M); cx <= Math.floor(c / CELL_M); cx++)
      for (let cy = Math.floor(b / CELL_M); cy <= Math.floor(d / CELL_M); cy++) {
        const k = key(cx, cy);
        (grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
      }
  });

  // ── Tree crowns in local metres, bucketed by every cell their disc touches ──
  const nT = input.trees.length;
  const tx = new Float64Array(nT), ty = new Float64Array(nT), tr = new Float64Array(nT);
  const tLo = new Float64Array(nT), tHi = new Float64Array(nT), tT = new Float64Array(nT);
  const tgrid = new Map<number, number[]>();
  let maxTreeH = 0;
  input.trees.forEach((t, i) => {
    const [x, y] = toXY([t.lng, t.lat]);
    tx[i] = x; ty[i] = y; tr[i] = t.r;
    tLo[i] = crownBase(t.h); tHi[i] = t.h;
    tT[i] = t.evergreen ? input.treeT.evergreen : input.treeT.deciduous;
    maxTreeH = Math.max(maxTreeH, t.h);
    for (let cx = Math.floor((x - t.r) / CELL_M); cx <= Math.floor((x + t.r) / CELL_M); cx++)
      for (let cy = Math.floor((y - t.r) / CELL_M); cy <= Math.floor((y + t.r) / CELL_M); cy++) {
        const k = key(cx, cy);
        (tgrid.get(k) ?? tgrid.set(k, []).get(k)!).push(i);
      }
  });
  const tstamp = new Int32Array(nT).fill(-1);
  let tstampId = 0;
  /** Fraction of direct sun reaching (px,py) through crowns. The ray toward the sun is at
   *  height d/cot after distance d, so it passes through a crown when its chord through the
   *  crown disc overlaps the stretch where it's between crown base and top. */
  const throughTrees = (px: number, py: number, ux: number, uy: number, cot: number) => {
    tstampId++;
    let lit = 1;
    const maxLen = Math.min(MAX_RAY_M, cot * maxTreeH);
    for (let d = 0; d <= maxLen + CELL_M; d += CELL_M / 2) {
      const cell = tgrid.get(key(Math.floor((px + ux * d) / CELL_M), Math.floor((py + uy * d) / CELL_M)));
      if (!cell) continue;
      for (const i of cell) {
        if (tstamp[i] === tstampId) continue;
        tstamp[i] = tstampId;
        const dx = tx[i] - px, dy = ty[i] - py;
        const along = dx * ux + dy * uy;
        const lat2 = dx * dx + dy * dy - along * along;
        if (lat2 >= tr[i] * tr[i]) continue;
        const half = Math.sqrt(tr[i] * tr[i] - lat2);
        if (along + half < tLo[i] * cot || along - half > tHi[i] * cot) continue;
        lit *= tT[i];
        if (lit < 0.02) return 0;
      }
    }
    return lit;
  };

  // ── Split ways into ~10 m pieces ──
  const pieceCoords: number[] = [];
  const pieceXY: number[] = [];
  const pieceSurface: number[] = [];
  input.ways.forEach((w, wayIdx) => {
    const sIdx = SURFACE_LIST.indexOf(w.surface);
    for (let i = 0; i < w.line.length - 1; i++) {
      const a = w.line[i], b = w.line[i + 1];
      const [ax, ay] = toXY(a), [bx2, by2] = toXY(b);
      const len = Math.hypot(bx2 - ax, by2 - ay);
      const n = Math.max(1, Math.round(len / PIECE_M));
      segments.push({ a, b, len, way: wayIdx, pieceStart: pieceSurface.length, pieceEnd: pieceSurface.length + n });
      for (let k = 0; k < n; k++) {
        const t0 = k / n, t1 = (k + 1) / n, tm = (k + 0.5) / n;
        pieceCoords.push(
          a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0,
          a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1,
        );
        pieceXY.push(ax + (bx2 - ax) * tm, ay + (by2 - ay) * tm);
        pieceSurface.push(sIdx);
      }
    }
  });
  const nP = pieceSurface.length;
  const nS = input.steps.length;
  const sunlit = new Uint8Array(nP * nS);
  const temp = new Float32Array(nP * nS);
  const tempRoad = new Float32Array(nP * nS);

  // ── Shadow test: is the ray from point p toward the sun blocked by building b
  //    before it climbs above b's roof (i.e. within distance h·cot(alt))? ──
  const stamp = new Int32Array(bh.length).fill(-1);
  let stampId = 0;
  const inShadow = (px: number, py: number, ux: number, uy: number, cot: number) => {
    stampId++;
    const maxLen = Math.min(MAX_RAY_M, cot * maxH);
    const stepLen = CELL_M / 2;
    for (let d = 0; d <= maxLen + CELL_M; d += stepLen) {
      const cell = grid.get(key(Math.floor((px + ux * d) / CELL_M), Math.floor((py + uy * d) / CELL_M)));
      if (!cell) continue;
      for (const i of cell) {
        if (stamp[i] === stampId) continue;
        stamp[i] = stampId;
        const L = Math.min(bh[i] * cot, MAX_RAY_M);
        if (segmentHitsPolygon(px, py, px + ux * L, py + uy * L, bx[i], by[i])) return true;
      }
    }
    return false;
  };

  for (let s = 0; s < nS; s++) {
    const { altitude, azimuth } = input.sun[s];
    if (altitude <= 0.005) continue; // all shade; sunlit stays 0
    const ux = Math.sin(azimuth), uy = Math.cos(azimuth); // toward the sun (east, north)
    const cot = 1 / Math.tan(altitude);
    for (let p = 0; p < nP; p++) {
      const px = pieceXY[2 * p], py = pieceXY[2 * p + 1];
      sunlit[p * nS + s] = inShadow(px, py, ux, uy, cot) ? 0 : Math.round(LIT * throughTrees(px, py, ux, uy, cot));
    }
    if (s % 4 === 0) progress((s / nS) * 0.95);
  }

  // ── Thermal simulation with lag ──
  const meanSun = new Float32Array(nS), meanShade = new Float32Array(nS);
  const shadeFraction = new Float32Array(nS), comfort = new Float32Array(nS);
  const sumSun = new Float64Array(nS), sumShade = new Float64Array(nS);
  const nSun = new Uint32Array(nS), cSum = new Float64Array(nS);
  for (let p = 0; p < nP; p++) {
    const surf = SURFACE_LIST[pieceSurface[p]];
    let T = equilibriumTemp(input.weather[0], surf, 0);
    let R = equilibriumTemp(input.weather[0], "asphalt", 0); // adjacent road surface
    for (let s = 0; s < nS; s++) {
      const lit = sunlit[p * nS + s] / LIT;
      const Teq = equilibriumTemp(input.weather[s], surf, lit);
      if (s > 0) T = relax(T, Teq, surf, input.steps[s] - input.steps[s - 1]);
      temp[p * nS + s] = T;
      if (s > 0) R = relax(R, equilibriumTemp(input.weather[s], "asphalt", lit), "asphalt", input.steps[s] - input.steps[s - 1]);
      tempRoad[p * nS + s] = surf === "asphalt" ? T : R;
      if (lit >= 0.5) { sumSun[s] += T; nSun[s]++; } else sumShade[s] += T;
      cSum[s] += pawComfort(T);
    }
  }
  for (let s = 0; s < nS; s++) {
    meanSun[s] = nSun[s] ? sumSun[s] / nSun[s] : NaN;
    meanShade[s] = nP - nSun[s] ? sumShade[s] / (nP - nSun[s]) : NaN;
    shadeFraction[s] = 1 - nSun[s] / nP;
    comfort[s] = cSum[s] / nP;
  }
  progress(1);

  return {
    steps: input.steps,
    pieces: new Float32Array(pieceCoords),
    surface: new Uint8Array(pieceSurface),
    sunlit, temp, tempRoad, meanSun, meanShade, shadeFraction, comfort,
  };
}

function segmentHitsPolygon(x0: number, y0: number, x1: number, y1: number, xs: Float64Array, ys: Float64Array) {
  // Start point inside the footprint (e.g. sidewalk under an overhang) → shaded.
  let inside = false;
  const n = xs.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    if ((ys[i] > y0) !== (ys[j] > y0) && x0 < ((xs[j] - xs[i]) * (y0 - ys[i])) / (ys[j] - ys[i]) + xs[i]) inside = !inside;
  }
  if (inside) return true;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    if (segmentsIntersect(x0, y0, x1, y1, xs[j], ys[j], xs[i], ys[i])) return true;
  }
  return false;
}

function segmentsIntersect(ax: number, ay: number, bx: number, by: number, cx: number, cy: number, dx: number, dy: number) {
  const d1 = (dx - cx) * (ay - cy) - (dy - cy) * (ax - cx);
  const d2 = (dx - cx) * (by - cy) - (dy - cy) * (bx - cx);
  const d3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const d4 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0));
}
