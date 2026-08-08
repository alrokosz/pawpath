import type { Map as MlMap } from "maplibre-gl";
import { shadowVector, type Building } from "../lib/shadows";
import type { SunState } from "../lib/time";
import { paddedBounds, projector } from "./project";
import { crownBase, type Transmittance, type Tree } from "../lib/trees";


/** Altitude (radians, ~4°) below which a uniform shade wash fades in. */
const HORIZON_FADE = 0.07;

/**
 * Draws building shadows onto a 2D canvas laid over the map.
 *
 * All shadow shapes go into ONE path, filled once with an opaque color; the canvas
 * element itself carries the opacity. That way overlapping shadows never double-darken
 * (which is what you'd get from a semi-transparent MapLibre fill layer).
 */
export class ShadowLayer {
  private ctx: CanvasRenderingContext2D;
  private buildings: Building[] = [];
  private trees: Tree[] = [];
  private llBox = new Float64Array(0);
  private treeT: Transmittance = { deciduous: 0.15, evergreen: 0.2 };
  private frame = 0;
  private sun: SunState | null = null;
  private map: MlMap;
  private canvas: HTMLCanvasElement;
  private lat: number;
  private color: string;

  constructor(map: MlMap, canvas: HTMLCanvasElement, lat: number, color = "#1b2540") {
    this.map = map;
    this.canvas = canvas;
    this.lat = lat;
    this.color = color;
    this.ctx = canvas.getContext("2d")!;
    map.on("move", this.request);
    map.on("resize", this.resize);
    this.resize();
  }

  setBuildings(b: Building[]) {
    this.buildings = b;
    // lng/lat bbox per building, for cheap off-screen culling on every camera change
    this.llBox = new Float64Array(b.length * 4);
    b.forEach((bd, i) => {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const [x, y] of bd.ring) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      this.llBox.set([x0, y0, x1, y1], 4 * i);
    });
    this.cache = null;
    this.request();
  }

  setTrees(t: Tree[], season: Transmittance) {
    this.trees = t;
    this.treeT = season;
    this.treeCache = null;
    this.request();
  }

  setSun(sun: SunState) {
    this.sun = sun;
    this.request();
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.map.off("move", this.request);
    this.map.off("resize", this.resize);
  }

  private resize = () => {
    const { clientWidth: w, clientHeight: h } = this.map.getContainer();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = w * dpr;
    this.canvas.height = h * dpr;
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.request();
  };

  /** Coalesce map moves + time changes into at most one draw per frame. */
  private request = () => {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  };

  private draw() {
    const { ctx, map } = this;
    const { clientWidth: w, clientHeight: h } = map.getContainer();
    ctx.clearRect(0, 0, w, h);
    if (!this.sun || !this.buildings.length) return;

    // Near the horizon everything is effectively in shade. Fade a uniform wash in over the
    // last few degrees so sunset is a continuous dimming rather than shadows popping off.
    const ambient = Math.min(Math.max(1 - this.sun.altitude / HORIZON_FADE, 0), 1);
    if (ambient > 0) {
      ctx.globalAlpha = ambient;
      ctx.fillStyle = this.color;
      ctx.fillRect(0, 0, w, h);
      ctx.globalAlpha = 1;
    }

    const v = shadowVector(this.sun.altitude, this.sun.azimuth, this.lat);
    if (!v.active || ambient >= 1) return;

    const c = this.camera();
    // Screen-space shadow offset per metre of building height. On a flat (unpitched) map a
    // shadow is the footprint translated by h × this vector, so moving the clock needs no
    // projection at all — just arithmetic on the cached footprint.
    const vx = v.dLngPerM * c.jx[0] + v.dLatPerM * c.jy[0];
    const vy = v.dLngPerM * c.jx[1] + v.dLatPerM * c.jy[1];
    const { xy, start, bbox, sign } = c;

    // Tree crowns first, partly see-through, so building shadow drawn over them stays one
    // flat tone. A crown (disc of radius r between crownBase and h) sweeps a capsule.
    this.drawTrees(vx, vy, w, h);

    ctx.beginPath();
    for (let b = 0; b < c.n; b++) {
      const hgt = this.buildings[c.idx[b]].h;
      const ox = vx * hgt, oy = vy * hgt;
      // cull: footprint ∪ shadow bbox vs viewport
      const x0 = Math.min(bbox[4 * b], bbox[4 * b] + ox), x1 = Math.max(bbox[4 * b + 2], bbox[4 * b + 2] + ox);
      const y0 = Math.min(bbox[4 * b + 1], bbox[4 * b + 1] + oy), y1 = Math.max(bbox[4 * b + 3], bbox[4 * b + 3] + oy);
      if (x1 < 0 || x0 > w || y1 < 0 || y0 > h) continue;

      const s0 = start[b], s1 = start[b + 1]; // ring vertices [s0, s1), closed (first == last)
      // Roof outline, translated. Every shape is emitted with the same winding so the single
      // nonzero fill treats them all as solid (mixed windings would punch holes).
      if (sign[b] >= 0) {
        ctx.moveTo(xy[2 * s0] + ox, xy[2 * s0 + 1] + oy);
        for (let i = s0 + 1; i < s1; i++) ctx.lineTo(xy[2 * i] + ox, xy[2 * i + 1] + oy);
      } else {
        ctx.moveTo(xy[2 * (s1 - 1)] + ox, xy[2 * (s1 - 1) + 1] + oy);
        for (let i = s1 - 2; i >= s0; i--) ctx.lineTo(xy[2 * i] + ox, xy[2 * i + 1] + oy);
      }
      // Walls: each edge swept along the offset is a parallelogram whose winding is just the
      // sign of edge × offset. Only the edges facing *away* from the sun are needed: any
      // shadow point not under the roof is reached by sliding back toward the building
      // until it crosses one of those. (Subpaths aren't closed explicitly — fill() closes
      // them, and closePath on thousands of subpaths was the single biggest per-frame cost.)
      const sg = sign[b];
      for (let i = s0; i < s1 - 1; i++) {
        const ax = xy[2 * i], ay = xy[2 * i + 1], bx = xy[2 * i + 2], by = xy[2 * i + 3];
        const cross = (bx - ax) * oy - (by - ay) * ox;
        if (sg * cross >= 0) continue; // trailing edge — covered by the roof and the other walls
        if (cross >= 0) {
          ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.lineTo(bx + ox, by + oy); ctx.lineTo(ax + ox, ay + oy);
        } else {
          ctx.moveTo(ax, ay); ctx.lineTo(ax + ox, ay + oy); ctx.lineTo(bx + ox, by + oy); ctx.lineTo(bx, by);
        }
      }
    }
    ctx.fillStyle = this.color;
    ctx.fill("nonzero");

    // Roofs are lit: punch the footprints back out of the shadow layer.
    ctx.globalCompositeOperation = "destination-out";
    ctx.fill(c.footprints, "nonzero");
    ctx.globalCompositeOperation = "source-over";
  }

  private drawTrees(vx: number, vy: number, w: number, h: number) {
    if (!this.trees.length) return;
    const { ctx } = this;
    const t = this.treeScreen();
    const len = Math.hypot(vx, vy) || 1;
    const nx = -vy / len, ny = vx / len; // unit normal to the shadow direction (screen)
    for (const ever of [false, true]) {
      ctx.beginPath();
      for (let i = 0; i < this.trees.length; i++) {
        const tr = this.trees[i];
        if (tr.evergreen !== ever) continue;
        const r = tr.r * t.pxPerM;
        const lo = crownBase(tr.h), hi = tr.h;
        const ax = t.xy[2 * i] + vx * lo, ay = t.xy[2 * i + 1] + vy * lo;
        const bx = t.xy[2 * i] + vx * hi, by = t.xy[2 * i + 1] + vy * hi;
        if (Math.max(ax, bx) + r < 0 || Math.min(ax, bx) - r > w || Math.max(ay, by) + r < 0 || Math.min(ay, by) - r > h) continue;
        // Capsule as one clockwise outline: half-circle at the far end, side, half-circle at
        // the near end, side. One winding for every shape so the single fill never punches holes.
        const ang = Math.atan2(ny, nx);
        ctx.moveTo(bx + nx * r, by + ny * r);
        ctx.arc(bx, by, r, ang, ang + Math.PI, true);
        ctx.lineTo(ax - nx * r, ay - ny * r);
        ctx.arc(ax, ay, r, ang + Math.PI, ang, true);
      }
      ctx.globalAlpha = 1 - (ever ? this.treeT.evergreen : this.treeT.deciduous);
      ctx.fillStyle = this.color;
      ctx.fill("nonzero");
    }
    ctx.globalAlpha = 1;
  }

  private treeCache: { key: string; xy: Float64Array; pxPerM: number } | null = null;
  private treeScreen() {
    const { map } = this;
    const ctr = map.getCenter();
    const key = `${ctr.lng},${ctr.lat},${map.getZoom()},${map.getBearing()},${map.getPitch()},${this.canvas.width}`;
    if (this.treeCache?.key === key) return this.treeCache;
    const xy = new Float64Array(this.trees.length * 2);
    const proj = projector(map);
    this.trees.forEach((t, i) => {
      const [x, y] = proj(t.lng, t.lat);
      xy[2 * i] = x; xy[2 * i + 1] = y;
    });
    const o = map.project([ctr.lng, ctr.lat]), n = map.project([ctr.lng, ctr.lat + 0.001]);
    const pxPerM = Math.hypot(n.x - o.x, n.y - o.y) / 111.32;
    return (this.treeCache = { key, xy, pxPerM });
  }

  /** Screen positions of every footprint, recomputed only when the camera moves. */
  private cache: Camera | null = null;
  private camKey = "";
  private camera(): Camera {
    const { map } = this;
    const ctr = map.getCenter();
    const key = `${ctr.lng},${ctr.lat},${map.getZoom()},${map.getBearing()},${map.getPitch()},${this.canvas.width},${this.canvas.height}`;
    if (this.cache && this.camKey === key) return this.cache;

    // Only buildings whose footprint, or a shadow up to the 400 m cap, can reach the screen.
    const vb = paddedBounds(map, 400);
    const idxList: number[] = [];
    const L = this.llBox;
    for (let i = 0; i < this.buildings.length; i++)
      if (L[4 * i + 2] >= vb.west && L[4 * i] <= vb.east && L[4 * i + 3] >= vb.south && L[4 * i + 1] <= vb.north) idxList.push(i);
    const idx = Int32Array.from(idxList);
    const n = idx.length;
    const proj = projector(map);
    let total = 0;
    for (const i of idx) total += this.buildings[i].ring.length;
    const xy = new Float64Array(total * 2), start = new Int32Array(n + 1);
    const bbox = new Float64Array(n * 4), sign = new Int8Array(n);
    const footprints = new Path2D();
    let k = 0;
    for (let b = 0; b < n; b++) {
      const ring = this.buildings[idx[b]].ring;
      start[b] = k;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of ring) {
        const [qx, qy] = proj(p[0], p[1]);
        xy[2 * k] = qx; xy[2 * k + 1] = qy; k++;
        if (qx < x0) x0 = qx; if (qx > x1) x1 = qx;
        if (qy < y0) y0 = qy; if (qy > y1) y1 = qy;
      }
      bbox[4 * b] = x0; bbox[4 * b + 1] = y0; bbox[4 * b + 2] = x1; bbox[4 * b + 3] = y1;
      let area = 0;
      for (let i = start[b]; i < k - 1; i++) area += xy[2 * i] * xy[2 * i + 3] - xy[2 * i + 2] * xy[2 * i + 1];
      sign[b] = area < 0 ? -1 : 1;
      if (sign[b] > 0) {
        footprints.moveTo(xy[2 * start[b]], xy[2 * start[b] + 1]);
        for (let i = start[b] + 1; i < k; i++) footprints.lineTo(xy[2 * i], xy[2 * i + 1]);
      } else {
        footprints.moveTo(xy[2 * (k - 1)], xy[2 * (k - 1) + 1]);
        for (let i = k - 2; i >= start[b]; i--) footprints.lineTo(xy[2 * i], xy[2 * i + 1]);
      }
      footprints.closePath();
    }
    start[n] = k;
    // Jacobian of lng/lat → screen at the view centre (pixels per degree).
    const o = map.project([ctr.lng, ctr.lat]);
    const ex = map.project([ctr.lng + 0.001, ctr.lat]), ny = map.project([ctr.lng, ctr.lat + 0.001]);
    const jx: [number, number] = [(ex.x - o.x) / 0.001, (ex.y - o.y) / 0.001];
    const jy: [number, number] = [(ny.x - o.x) / 0.001, (ny.y - o.y) / 0.001];
    this.camKey = key;
    return (this.cache = { n, idx, xy, start, bbox, sign, footprints, jx, jy });
  }
}

interface Camera {
  n: number;
  /** building index of each projected (on/near-screen) entry */
  idx: Int32Array;
  xy: Float64Array;
  start: Int32Array;
  bbox: Float64Array;
  sign: Int8Array;
  footprints: Path2D;
  jx: [number, number];
  jy: [number, number];
}
