import { LIT } from "./trees";
// Loop-walk planner over the walkable-street graph, scored by modelled paw comfort.
//
// Edge costs are TIME-DEPENDENT: a street is costed at the minute you'd reach it on this
// walk, not at departure. Over a 45-minute winter walk the sun moves ~10° and shadows sweep
// whole blocks, so this genuinely changes which streets are best.

import { walkComfort } from "./thermal";

export interface Segment {
  a: [number, number];
  b: [number, number];
  len: number; // metres
  way: number;
  pieceStart: number;
  pieceEnd: number;
}

export interface Graph {
  nodeLngLat: Float64Array; // [lng, lat] per node
  adjStart: Int32Array; // CSR offsets (nNodes + 1)
  adjTo: Int32Array;
  adjEdge: Int32Array;
  edgeA: Int32Array;
  edgeB: Int32Array;
  edgeLen: Float32Array;
  edgeName: (string | null)[];
  /** 1 = park path / trail / footpath (not a sidewalk beside traffic) */
  edgeOffStreet: Uint8Array;
  /** per edge per step */
  edgeTemp: Float32Array;
  edgeLit: Float32Array; // fraction of pieces in sun
  edgeRoadTemp: Float32Array; // adjacent asphalt road
  steps: number[];
  /** per-step air temperature and direct radiation, for body comfort */
  stepAir: Float32Array;
  stepDirect: Float32Array;
  /** nodes in the largest connected component (only these are used as endpoints) */
  mainNodes: Int32Array;
}

export interface RouteRequest {
  start: [number, number];
  depart: number; // local minutes
  minutes: number; // target walk duration
}

/** Re-score a fixed route geometry at a different departure time. */
export interface RescoreRequest {
  id: string;
  title: string;
  edges: number[];
  nodes: number[];
  depart: number;
}

export interface DepartureScore {
  t: number;
  comfort: number;
  meanT: number;
  meanRoadT: number;
  sunShare: number;
}

export interface Route {
  id: string;
  title: string;
  /** graph geometry, kept so the route can be re-scored at other times */
  edges: number[];
  nodes: number[];
  coords: [number, number][];
  /** cumulative metres at each coord */
  cum: number[];
  lengthM: number;
  minutes: number;
  depart: number;
  comfort: number; // 0..1, distance-weighted mean along the walk
  sunShare: number; // 0..1
  minTemp: number;
  maxTemp: number;
  meanTemp: number;
  meanRoadTemp: number;
  /** temperature profile along the walk at the time you'd be there */
  profile: { d: number; T: number; roadT: number; lit: number; name: string | null }[];
  /** this exact route scored for every departure time through the day */
  byDeparture: DepartureScore[];
  bestDepart: number;
}

export const WALK_SPEED = 1.25; // m/s — an unhurried dog walk with sniff stops
const LAMBDA = 4; // how strongly discomfort outweighs distance
const REUSE_PENALTY = 3; // discourage out-and-back

export function buildGraph(
  segments: Segment[],
  wayNames: (string | null)[],
  wayOffStreet: boolean[],
  temp: Float32Array,
  tempRoad: Float32Array,
  sunlit: Uint8Array,
  steps: number[],
  stepAir: Float32Array,
  stepDirect: Float32Array,
): Graph {
  const nS = steps.length;
  const ids = new Map<string, number>();
  const coords: number[] = [];
  const nodeOf = (p: [number, number]) => {
    const k = `${p[0].toFixed(6)},${p[1].toFixed(6)}`;
    let i = ids.get(k);
    if (i === undefined) {
      i = ids.size;
      ids.set(k, i);
      coords.push(p[0], p[1]);
    }
    return i;
  };

  const nE = segments.length;
  const edgeA = new Int32Array(nE), edgeB = new Int32Array(nE), edgeLen = new Float32Array(nE);
  const edgeName: (string | null)[] = new Array(nE);
  const edgeOffStreet = new Uint8Array(nE);
  const edgeTemp = new Float32Array(nE * nS), edgeLit = new Float32Array(nE * nS), edgeRoadTemp = new Float32Array(nE * nS);
  segments.forEach((sg, e) => {
    edgeA[e] = nodeOf(sg.a);
    edgeB[e] = nodeOf(sg.b);
    edgeLen[e] = sg.len;
    edgeName[e] = wayNames[sg.way];
    edgeOffStreet[e] = wayOffStreet[sg.way] ? 1 : 0;
    const n = sg.pieceEnd - sg.pieceStart;
    for (let s = 0; s < nS; s++) {
      let T = 0, l = 0, R = 0;
      for (let p = sg.pieceStart; p < sg.pieceEnd; p++) {
        T += temp[p * nS + s];
        R += tempRoad[p * nS + s];
        l += sunlit[p * nS + s] / LIT;
      }
      edgeTemp[e * nS + s] = T / n;
      edgeRoadTemp[e * nS + s] = R / n;
      edgeLit[e * nS + s] = l / n;
    }
  });

  const nN = ids.size;
  const deg = new Int32Array(nN + 1);
  for (let e = 0; e < nE; e++) { deg[edgeA[e]]++; deg[edgeB[e]]++; }
  const adjStart = new Int32Array(nN + 1);
  for (let i = 0; i < nN; i++) adjStart[i + 1] = adjStart[i] + deg[i];
  const fill = adjStart.slice(0, nN);
  const adjTo = new Int32Array(nE * 2), adjEdge = new Int32Array(nE * 2);
  for (let e = 0; e < nE; e++) {
    adjTo[fill[edgeA[e]]] = edgeB[e]; adjEdge[fill[edgeA[e]]++] = e;
    adjTo[fill[edgeB[e]]] = edgeA[e]; adjEdge[fill[edgeB[e]]++] = e;
  }

  // Largest connected component — sidewalk data has islands we can't route between.
  const comp = new Int32Array(nN).fill(-1);
  let best = -1, bestSize = 0;
  for (let i = 0, c = 0; i < nN; i++) {
    if (comp[i] !== -1) continue;
    const stack = [i];
    comp[i] = c;
    let size = 0;
    while (stack.length) {
      const u = stack.pop()!;
      size++;
      for (let k = adjStart[u]; k < adjStart[u + 1]; k++) {
        const v = adjTo[k];
        if (comp[v] === -1) { comp[v] = c; stack.push(v); }
      }
    }
    if (size > bestSize) { bestSize = size; best = c; }
    c++;
  }
  const main: number[] = [];
  for (let i = 0; i < nN; i++) if (comp[i] === best) main.push(i);

  return {
    nodeLngLat: new Float64Array(coords),
    adjStart, adjTo, adjEdge, edgeA, edgeB, edgeLen, edgeName,
    edgeTemp, edgeLit, edgeRoadTemp, edgeOffStreet, steps, stepAir, stepDirect,
    mainNodes: new Int32Array(main),
  };
}

// ── helpers ──

const M_PER_LAT = 111_320;
function offset([lng, lat]: [number, number], bearingDeg: number, m: number): [number, number] {
  const b = (bearingDeg * Math.PI) / 180;
  return [
    lng + (Math.sin(b) * m) / (M_PER_LAT * Math.cos((lat * Math.PI) / 180)),
    lat + (Math.cos(b) * m) / M_PER_LAT,
  ];
}

function nearestNode(g: Graph, p: [number, number]) {
  const kx = Math.cos((p[1] * Math.PI) / 180);
  let best = g.mainNodes[0], bd = Infinity;
  for (const i of g.mainNodes) {
    const dx = (g.nodeLngLat[2 * i] - p[0]) * kx, dy = g.nodeLngLat[2 * i + 1] - p[1];
    const d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

function stepFloat(g: Graph, t: number) {
  const s = g.steps;
  return Math.min(Math.max((t - s[0]) / (s[1] - s[0]), 0), s.length - 1.001);
}

function edgeAt(table: Float32Array, g: Graph, e: number, t: number) {
  const nS = g.steps.length;
  const f = stepFloat(g, t);
  const i = Math.floor(f), k = f - i;
  return table[e * nS + i] * (1 - k) + table[e * nS + i + 1] * k;
}

/** How good edge e is to walk on at minute t: pavement temperature vs ~60 °F, any breed. */
function comfortAt(g: Graph, e: number, t: number) {
  return walkComfort(edgeAt(g.edgeTemp, g, e, t));
}

/** Binary min-heap keyed on cost. */
class Heap {
  private k: number[] = [];
  private v: number[] = [];
  get size() { return this.k.length; }
  push(key: number, val: number) {
    const k = this.k, v = this.v;
    let i = k.length;
    k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p]; i = p;
    }
    k[i] = key; v[i] = val;
  }
  pop(): number {
    const k = this.k, v = this.v;
    const top = v[0];
    const lk = k.pop()!, lv = v.pop()!;
    if (k.length) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i, mk = lk;
        if (l < k.length && k[l] < mk) { m = l; mk = k[l]; }
        if (r < k.length && k[r] < mk) { m = r; mk = k[r]; }
        if (m === i) break;
        k[i] = k[m]; v[i] = v[m]; i = m;
      }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
}

/**
 * Time-dependent comfort-weighted shortest path. `t0` = clock time at `src`.
 * Returns the edge list, or null if unreachable.
 */
function shortest(
  g: Graph, src: number, dst: number, t0: number, used: Set<number>,
  costMode: "comfort" | "distance" | ((e: number) => number) = "comfort",
) {
  const n = g.adjStart.length - 1;
  const cost = new Float64Array(n).fill(Infinity);
  const dist = new Float64Array(n);
  const via = new Int32Array(n).fill(-1);
  cost[src] = 0;
  const heap = new Heap();
  heap.push(0, src);
  while (heap.size) {
    const u = heap.pop();
    if (u === dst) break;
    const cu = cost[u];
    const tu = t0 + dist[u] / WALK_SPEED / 60;
    for (let k = g.adjStart[u]; k < g.adjStart[u + 1]; k++) {
      const e = g.adjEdge[k], v = g.adjTo[k];
      const len = g.edgeLen[e];
      const c =
        typeof costMode === "function"
          ? cu + len * costMode(e)
          : costMode === "distance"
          ? cu + len
          : cu + len * (1 + LAMBDA * (1 - comfortAt(g, e, tu))) * (used.has(e) ? REUSE_PENALTY : 1);
      if (c < cost[v]) {
        cost[v] = c;
        dist[v] = dist[u] + len;
        via[v] = k;
        heap.push(c, v);
      }
    }
  }
  if (cost[dst] === Infinity) return null;
  const edges: number[] = [];
  const nodes: number[] = [dst];
  for (let v = dst; v !== src; ) {
    const k = via[v];
    const e = g.adjEdge[k];
    edges.push(e);
    v = g.edgeA[e] === v ? g.edgeB[e] : g.edgeA[e];
    nodes.push(v);
  }
  return { edges: edges.reverse(), nodes: nodes.reverse(), length: dist[dst] };
}

// ── loop planning ──

export function planLoops(g: Graph, req: RouteRequest): Route[] {
  const target = req.minutes * 60 * WALK_SPEED;
  const startNode = nearestNode(g, req.start);
  const s = [g.nodeLngLat[2 * startNode], g.nodeLngLat[2 * startNode + 1]] as [number, number];
  // A triangle loop of two radii r and their chord, inflated ~25% for street-grid detours.
  const r = target / (2 + 2 * Math.sin((35 * Math.PI) / 180)) / 1.25;

  const candidates: { route: Described; edges: Set<number>; score: number }[] = [];
  for (let bearing = 0; bearing < 360; bearing += 30) {
    for (const spread of [70, -70]) {
      const pA = nearestNode(g, offset(s, bearing, r));
      const pB = nearestNode(g, offset(s, bearing + spread, r));
      if (pA === startNode || pB === startNode || pA === pB) continue;

      const used = new Set<number>();
      const allEdges: number[] = [];
      const allNodes: number[] = [startNode];
      let t = req.depart, ok = true;
      for (const [from, to] of [[startNode, pA], [pA, pB], [pB, startNode]]) {
        const leg = shortest(g, from, to, t, used);
        if (!leg) { ok = false; break; }
        leg.edges.forEach((e) => used.add(e));
        allEdges.push(...leg.edges);
        allNodes.push(...leg.nodes.slice(1));
        t += leg.length / WALK_SPEED / 60;
      }
      if (!ok) continue;
      const route = describe(g, allEdges, allNodes, req.depart);
      if (route.lengthM < target * 0.7 || route.lengthM > target * 1.4) continue;
      const lengthPenalty = Math.abs(route.lengthM - target) / target;
      const reuse = 1 - used.size / allEdges.length;
      candidates.push({
        route,
        edges: used,
        score: route.comfort - 0.6 * lengthPenalty - 0.5 * reuse,
      });
    }
  }

  // Best first, then keep only routes that are genuinely different from those already picked.
  candidates.sort((a, b) => b.score - a.score);
  const picked: typeof candidates = [];
  for (const c of candidates) {
    if (picked.every((p) => overlap(p.edges, c.edges) < 0.5)) picked.push(c);
    if (picked.length === 3) break;
  }
  return picked.map((p, i) => finish(g, p.route, `${req.depart}-${req.minutes}-${i}`));
}

function overlap(a: Set<number>, b: Set<number>) {
  let shared = 0;
  for (const e of a) if (b.has(e)) shared++;
  return shared / Math.min(a.size, b.size);
}

type Described = Omit<Route, "id" | "byDeparture" | "bestDepart">;

function describe(g: Graph, edges: number[], nodes: number[], depart: number): Described {
  const coords: [number, number][] = nodes.map((n) => [g.nodeLngLat[2 * n], g.nodeLngLat[2 * n + 1]]);
  const cum = [0];
  const profile: Route["profile"] = [];
  const nameLen = new Map<string, number>();
  let d = 0, comfortSum = 0, litSum = 0, tSum = 0, rSum = 0, minT = Infinity, maxT = -Infinity;
  edges.forEach((e) => {
    const len = g.edgeLen[e];
    const t = depart + (d + len / 2) / WALK_SPEED / 60;
    const T = edgeAt(g.edgeTemp, g, e, t);
    const c = comfortAt(g, e, t);
    const lit = edgeAt(g.edgeLit, g, e, t);
    const roadT = edgeAt(g.edgeRoadTemp, g, e, t);
    comfortSum += c * len; litSum += lit * len; tSum += T * len; rSum += roadT * len;
    minT = Math.min(minT, T); maxT = Math.max(maxT, T);
    const name = g.edgeName[e];
    profile.push({ d: d + len / 2, T, roadT, lit, name: name ? shortName(name) : null });
    if (name) nameLen.set(name, (nameLen.get(name) ?? 0) + len);
    d += len;
    cum.push(d);
  });
  const names = [...nameLen.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => shortName(n));
  const title = names.length >= 2 ? `${names[0]} & ${names[1]}` : names[0] ? `Via ${names[0]}` : "Neighborhood loop";
  return {
    title,
    edges,
    nodes,
    coords,
    cum,
    lengthM: d,
    minutes: d / WALK_SPEED / 60,
    depart,
    comfort: comfortSum / d,
    sunShare: litSum / d,
    minTemp: minT,
    maxTemp: maxT,
    meanTemp: tSum / d,
    meanRoadTemp: rSum / d,
    profile,
  };
}

/** Daylight span covered by the step tables (where direct sun is non-trivial). */
function daylight(g: Graph): [number, number] {
  let a = g.steps[0], b = g.steps[g.steps.length - 1];
  for (let i = 0; i < g.steps.length; i++) if (g.stepDirect[i] > 5) { a = g.steps[i]; break; }
  for (let i = g.steps.length - 1; i >= 0; i--) if (g.stepDirect[i] > 5) { b = g.steps[i]; break; }
  return [a, b];
}

/** Score this exact route for every departure time (10-min steps) across daylight. */
function scanDepartures(g: Graph, edges: number[]): { byDeparture: DepartureScore[]; bestDepart: number } {
  const [from, to] = daylight(g);
  const out: DepartureScore[] = [];
  for (let dep = Math.ceil(from / 10) * 10; dep <= to; dep += 10) {
    let d = 0, c = 0, T = 0, R = 0, L = 0;
    for (const e of edges) {
      const len = g.edgeLen[e];
      const t = dep + (d + len / 2) / WALK_SPEED / 60;
      c += comfortAt(g, e, t) * len;
      T += edgeAt(g.edgeTemp, g, e, t) * len;
      R += edgeAt(g.edgeRoadTemp, g, e, t) * len;
      L += edgeAt(g.edgeLit, g, e, t) * len;
      d += len;
    }
    out.push({ t: dep, comfort: c / d, meanT: T / d, meanRoadT: R / d, sunShare: L / d });
  }
  // Best = pavement closest to ~60 °F along the way: the warmest walk when it's cold, the
  // coolest when it's hot (walkComfort).
  let best = out[0];
  for (const x of out) if (x.comfort > best.comfort + 1e-4) best = x;
  return { byDeparture: out, bestDepart: best?.t ?? from };
}

function finish(g: Graph, r: Described, id: string): Route {
  return { ...r, id, ...scanDepartures(g, r.edges) };
}

export function rescore(g: Graph, req: RescoreRequest): Route {
  const r = describe(g, req.edges, req.nodes, req.depart);
  r.title = req.title;
  return finish(g, r, req.id);
}

const shortName = (n: string) =>
  n
    .replace(/^North /, "N ").replace(/^South /, "S ").replace(/^Northeast /, "NE ")
    .replace(/ North$/, " N").replace(/ South$/, " S").replace(/ Northeast$/, " NE")
    .replace(/ Avenue\b/, " Ave").replace(/ Street\b/, " St").replace(/ Boulevard\b/, " Blvd")
    .replace(/ Parkway\b/, " Pkwy").replace(/ Trail$/, "").replace(/ West River Pkwy/, " Pkwy");

// ── freehand drawing → street-matched route ──

/** A finger/mouse stroke on the map, in drawing order. */
export interface MatchRequest {
  id: string;
  stroke: [number, number][];
  /** how far (m) the ink may sit from the path you meant — ~a finger's width at the zoom drawn at */
  tolerance: number;
  /** stroke indices the route must pass through (drag-adjusted points) */
  pins?: number[];
  depart: number;
}

const CHECKPOINT_M = 160; // sparse: the corridor cost does the steering; checkpoints just pin the shape (loops, doubling back)
const SPUR_M = 80; // out-and-backs shorter than this are snapping noise; longer ones are intentional
const OFF_STREET_BONUS = 0.75; // park paths / trails beat street sidewalks when the ink is ambiguous
const LOOP_CLOSE_M = 45; // ending this close to the start means "back home"

/**
 * Map-matching for a hand-drawn line. The ink won't sit exactly on a sidewalk, so:
 *  1. resample the stroke and drop checkpoints every ~60 m;
 *  2. route checkpoint → checkpoint, with each edge's cost inflated by how far it strays from
 *     the ink (1 + (d/18 m)²) — the path hugs the drawing but is free to use the real network;
 *  3. remove out-and-back spurs (a checkpoint that snapped onto a side path).
 */
export function matchStroke(g: Graph, req: MatchRequest): Route | null {
  if (req.stroke.length < 2) return null;
  const [lng0, lat0] = req.stroke[0];
  const kx = 111_320 * Math.cos((lat0 * Math.PI) / 180), ky = 111_320;
  const toXY = (lng: number, lat: number) => [(lng - lng0) * kx, (lat - lat0) * ky] as const;

  // 1. resample to ~8 m
  const raw = req.stroke.map(([a, b]) => toXY(a, b));
  const pts: (readonly [number, number])[] = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    const [px, py] = pts[pts.length - 1], [x, y] = raw[i];
    const d = Math.hypot(x - px, y - py);
    if (d < 8) continue;
    const n = Math.floor(d / 8);
    for (let k = 1; k <= n; k++) pts.push([px + ((x - px) * k) / n, py + ((y - py) * k) / n]);
  }
  if (pts.length < 2) return null;
  const strokeLen = (pts.length - 1) * 8;
  if (strokeLen < 30) return null;

  // distance from an arbitrary point to the ink polyline
  const distToInk = (x: number, y: number) => {
    let best = Infinity;
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
      const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy || 1;
      const t = Math.min(Math.max(((x - ax) * dx + (y - ay) * dy) / L, 0), 1);
      best = Math.min(best, Math.hypot(x - ax - dx * t, y - ay - dy * t));
    }
    return best;
  };
  const tol = Math.min(Math.max(req.tolerance || 20, 12), 70);
  const memo = new Float32Array(g.edgeLen.length).fill(-1);
  const corridor = (e: number) => {
    if (memo[e] < 0) {
      const a = g.edgeA[e], b = g.edgeB[e];
      // worst of both ends and the middle: an edge is only "on the ink" if all of it is
      const [ax, ay] = toXY(g.nodeLngLat[2 * a], g.nodeLngLat[2 * a + 1]);
      const [bx, by] = toXY(g.nodeLngLat[2 * b], g.nodeLngLat[2 * b + 1]);
      const d = Math.max(distToInk(ax, ay), distToInk((ax + bx) / 2, (ay + by) / 2), distToInk(bx, by));
      // within half the tolerance the ink is "on" this edge; beyond, the cost climbs quadratically
      const over = Math.max(0, d - tol / 2) / tol;
      memo[e] = Math.min(1 + 4 * over * over, 60) * (g.edgeOffStreet[e] ? OFF_STREET_BONUS : 1);
    }
    return memo[e];
  };

  // 2. checkpoints
  const toLngLat = ([x, y]: readonly [number, number]): [number, number] => [lng0 + x / kx, lat0 + y / ky];
  const every = Math.max(1, Math.round(CHECKPOINT_M / 8));
  // pins (drag-adjusted points) → their position along the resampled ink
  const pinAt = (req.pins ?? [])
    .filter((i) => i > 0 && i < raw.length)
    .map((i) => {
      const [x, y] = raw[i];
      let best = 0, bd = Infinity;
      pts.forEach(([px, py], k) => {
        const d = (px - x) ** 2 + (py - y) ** 2;
        if (d < bd) { bd = d; best = k; }
      });
      return best;
    });
  const order: { k: number; pinned: boolean }[] = [];
  for (let k = 0; k < pts.length; k += every)
    if (!pinAt.some((p) => Math.abs(p - k) < 6)) order.push({ k, pinned: false }); // pins replace nearby checkpoints
  for (const k of pinAt) order.push({ k, pinned: true });
  order.sort((a, b) => a.k - b.k);
  const checkpoints: number[] = order.map(({ k, pinned }) =>
    // a pin is exactly where you dropped the line: snap tight, no path-vs-sidewalk preference games
    pinned ? nearestNode(g, toLngLat(pts[k])) : snapCheckpoint(g, toLngLat(pts[k]), tol),
  );
  const last = pts[pts.length - 1];
  const closesLoop = Math.hypot(last[0], last[1]) < LOOP_CLOSE_M && strokeLen > LOOP_CLOSE_M * 4;
  checkpoints.push(closesLoop ? checkpoints[0] : snapCheckpoint(g, toLngLat(last), tol));

  const edges: number[] = [];
  const nodes: number[] = [checkpoints[0]];
  // Route from wherever the path actually *is* to each next checkpoint. If one can't be
  // reached, skip it and carry on from the same place — never leave a gap (a gap draws as a
  // straight line through buildings or across the river).
  let cur = checkpoints[0];
  for (let i = 1; i < checkpoints.length; i++) {
    const b = checkpoints[i];
    if (cur === b) continue;
    const leg = shortest(g, cur, b, req.depart, new Set(), corridor);
    if (!leg) continue;
    edges.push(...leg.edges);
    nodes.push(...leg.nodes.slice(1));
    cur = b;
  }

  // 3. remove out-and-back spurs (a checkpoint that snapped onto a side path or the far side of
  //    a bridge). Short ones are always noise. A long retrace is kept only if the ink itself goes
  //    there and back — passes the middle of the retraced stretch twice — because "walk to the
  //    park and back the same way" is a real walk, but a line drawn across a bridge once isn't.
  const inkPasses = (node: number) => {
    const [x, y] = toXY(g.nodeLngLat[2 * node], g.nodeLngLat[2 * node + 1]);
    const near = Math.max(tol, 15);
    let passes = 0, lastNear = -Infinity;
    pts.forEach(([px, py], k) => {
      if (Math.hypot(px - x, py - y) > near) return;
      if (k - lastNear > 4) passes++; // a new visit, not the same one continuing
      lastNear = k;
    });
    return passes;
  };
  {
    const e2: number[] = [], n2: number[] = [nodes[0]];
    let k = 0;
    while (k < edges.length) {
      // how far does the path from k retrace what we've kept so far?
      let run = 0, len = 0;
      while (k + run < edges.length && run < e2.length && edges[k + run] === e2[e2.length - 1 - run]) {
        len += g.edgeLen[edges[k + run]];
        run++;
      }
      if (run > 0 && (len <= SPUR_M || inkPasses(n2[n2.length - 1 - Math.ceil(run / 2)]) < 2)) {
        e2.length -= run;
        n2.length -= run;
        k += run;
        continue;
      }
      e2.push(edges[k]);
      n2.push(nodes[k + 1]);
      k++;
    }
    edges.length = 0; edges.push(...e2);
    nodes.length = 0; nodes.push(...n2);
  }
  // 4. cut short accidental cycles (a checkpoint landed on a parallel street → the path goes
  //    round a block). A cycle that is the whole walk (you drew a loop) is kept.
  const outE: number[] = [], outN: number[] = [nodes[0]];
  const at = new Map<number, number>([[nodes[0], 0]]);
  const cum: number[] = [0];
  for (let k = 0; k < edges.length; k++) {
    const v = nodes[k + 1];
    const j = at.get(v);
    const len = cum[cum.length - 1] + g.edgeLen[edges[k]];
    const isWholeLoop = closesLoop && k === edges.length - 1 && j === 0;
    if (j !== undefined && !isWholeLoop && len - cum[j] < 450) {
      for (let x = outN.length - 1; x > j; x--) at.delete(outN[x]);
      outE.length = j; outN.length = j + 1; cum.length = j + 1;
      continue;
    }
    outE.push(edges[k]); outN.push(v); cum.push(len);
    at.set(v, outN.length - 1);
  }
  if (!outE.length) return null;
  const r = describe(g, outE, outN, req.depart);
  return finish(g, r, req.id);
}

/** Nearest node, except a node on a park path within the tolerance beats a closer sidewalk node. */
function snapCheckpoint(g: Graph, p: [number, number], tol: number) {
  const kx = 111_320 * Math.cos((p[1] * Math.PI) / 180), ky = 111_320;
  let best = g.mainNodes[0], bd = Infinity;
  for (const i of g.mainNodes) {
    const d = Math.hypot((g.nodeLngLat[2 * i] - p[0]) * kx, (g.nodeLngLat[2 * i + 1] - p[1]) * ky);
    if (d > bd + tol) continue;
    let off = false;
    for (let k = g.adjStart[i]; k < g.adjStart[i + 1] && !off; k++) off = g.edgeOffStreet[g.adjEdge[k]] === 1;
    const score = off && d < tol ? d * 0.5 : d;
    if (score < bd) { bd = score; best = i; }
  }
  return best;
}
