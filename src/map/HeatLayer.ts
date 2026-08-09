import { projector } from "./project";
import type { Map as MlMap } from "maplibre-gl";
import type { ExposureResult } from "../workers/exposure.worker";
import { stepAt } from "../lib/exposure";
import { LUT_SIZE, TEMP_LUT, lutIndex } from "../lib/colors";

/**
 * Colors every ~10 m street piece by its modelled surface temperature at the current time.
 * Per frame this only interpolates precomputed tables, buckets pieces by color, and issues
 * one stroke per bucket (≤256 strokes, regardless of piece count).
 */
export class HeatLayer {
  private ctx: CanvasRenderingContext2D;
  private frame = 0;
  private data: ExposureResult | null = null;
  private t = 0;
  private map: MlMap;
  private canvas: HTMLCanvasElement;
  private buckets: number[][] = Array.from({ length: LUT_SIZE }, () => []);

  constructor(map: MlMap, canvas: HTMLCanvasElement) {
    this.map = map;
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d")!;
    map.on("move", this.request);
    map.on("resize", this.resize);
    this.resize();
  }

  setData(d: ExposureResult | null) {
    this.data = d;
    this.request();
  }

  setTime(t: number) {
    this.t = t;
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

  private request = () => {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  };

  private draw() {
    const { ctx, map, data } = this;
    const { clientWidth: w, clientHeight: h } = map.getContainer();
    ctx.clearRect(0, 0, w, h);
    if (!data) return;

    const nS = data.steps.length;
    const { i, k } = stepAt(data, this.t);
    const b = map.getBounds();
    const west = b.getWest(), east = b.getEast(), south = b.getSouth(), north = b.getNorth();

    const scr = this.screen(data, west, east, south, north);
    for (const bucket of this.buckets) bucket.length = 0;
    for (const p of scr.visible) {
      const a = data.temp[p * nS + i], c = data.temp[p * nS + i + 1];
      this.buckets[lutIndex(a + (c - a) * k)].push(p);
    }

    const zoom = map.getZoom();
    ctx.lineWidth = Math.min(Math.max(2.2 * 2 ** (zoom - 16), 1.2), 9);
    ctx.lineCap = "round";
    const xy = scr.xy;
    for (let li = 0; li < LUT_SIZE; li++) {
      const bucket = this.buckets[li];
      if (!bucket.length) continue;
      ctx.beginPath();
      for (const p of bucket) {
        ctx.moveTo(xy[4 * p], xy[4 * p + 1]);
        ctx.lineTo(xy[4 * p + 2], xy[4 * p + 3]);
      }
      ctx.strokeStyle = TEMP_LUT[li];
      ctx.stroke();
    }
  }

  /** Screen positions of on-screen pieces — recomputed only when the camera or data changes,
   *  so scrubbing the clock just re-buckets colours. */
  private scr: { key: string; data: ExposureResult; xy: Float32Array; visible: number[] } | null = null;
  private screen(data: ExposureResult, west: number, east: number, south: number, north: number) {
    const { map } = this;
    const key = `${west},${east},${south},${north},${map.getBearing()},${map.getPitch()},${this.canvas.width},${this.canvas.height}`;
    if (this.scr && this.scr.key === key && this.scr.data === data) return this.scr;
    const pieces = data.pieces, nP = pieces.length / 4;
    const xy = this.scr?.xy.length === pieces.length ? this.scr.xy : new Float32Array(pieces.length);
    const visible: number[] = [];
    const proj = projector(map);
    for (let p = 0; p < nP; p++) {
      const lng = pieces[4 * p], lat = pieces[4 * p + 1];
      if (lng < west || lng > east || lat < south || lat > north) continue;
      const a = proj(lng, lat), c = proj(pieces[4 * p + 2], pieces[4 * p + 3]);
      xy[4 * p] = a[0]; xy[4 * p + 1] = a[1]; xy[4 * p + 2] = c[0]; xy[4 * p + 3] = c[1];
      visible.push(p);
    }
    return (this.scr = { key, data, xy, visible });
  }
}
