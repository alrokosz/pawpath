import type { Map as MlMap } from "maplibre-gl";
import { animate } from "motion";
import { alignRoutes, morphAt, type MorphPair } from "../lib/morph";
import type { Route } from "../lib/routing";

const NS = "http://www.w3.org/2000/svg";
const PAW_SPACING_M = 7;

interface RouteEls {
  route: Route;
  group: SVGGElement;
  hit: SVGPathElement; // wide invisible stroke: an easy target for grabbing the line
  casing: SVGPathElement;
  line: SVGPathElement;
  /** in-flight reshape (re-planned loop): drawn from `pts` instead of route.coords */
  morph?: Morph;
}

interface Morph {
  pair: MorphPair;
  pts: LngLat[];
  stop: () => void;
}

const reducedMotion = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

type LngLat = [number, number];

/**
 * Imperative SVG overlay for routes, the start pin, the walking dog and its paw prints.
 * Geometry lives in lng/lat and is re-projected on every map move; nothing here touches React.
 */
const START_HINT_KEY = "pawpath.startDragged";

export class RouteOverlay {
  private map: MlMap;
  private routesG = document.createElementNS(NS, "g");
  private pawsG = document.createElementNS(NS, "g");
  private startG = document.createElementNS(NS, "g");
  private probeG = document.createElementNS(NS, "g");
  private inkPath = document.createElementNS(NS, "path");
  /** hand-drawn stroke; during the snap, `inkFrom` → `inkTo` blended by `inkT` */
  private ink: [number, number][] | null = null;
  private inkTo: [number, number][] | null = null;
  private inkT = 0;
  private probe: [number, number] | null = null;
  private dog = document.createElementNS(NS, "g");
  private els = new Map<string, RouteEls>();
  private start: [number, number] = [0, 0];
  private walk: { route: Route; p: number } | null = null;
  private paws: { el: SVGGElement; at: [number, number]; rot: number }[] = [];
  private lastPawD = -Infinity;
  private pawSide = 1;
  private frame = 0;
  onRouteClick: ((id: string) => void) | null = null;
  /** drag-to-adjust: the user grabbed the route at `grab` and dropped it at `drop` */
  onAdjust: ((grab: LngLat, drop: LngLat) => void) | null = null;
  private draggableId: string | null = null;
  private adjustG = document.createElementNS(NS, "g");
  private band = document.createElementNS(NS, "path");
  private handle = document.createElementNS(NS, "circle");
  private drag: { id: string; grab: LngLat; d: number; x: number; y: number; drop: LngLat | null } | null = null;
  private hover: LngLat | null = null;
  private pendingAdjust = false;
  /** Start pin: "drag" (loops — grab it to move the start), "static" (a drawn walk's start), "hidden". */
  private startMode: "drag" | "static" | "hidden" = "drag";
  private startBody = document.createElementNS(NS, "g");
  private startLabel = document.createElementNS(NS, "g");
  private startDrag: { id: number } | null = null;
  /** in-flight spring from where the pin was dropped to the snapped spot */
  private startAnim: { stop: () => void; to: LngLat } | null = null;
  /** Focus line: when the emphasised loop changes (picked or hovered), this one line morphs
   *  from the old loop to the new one — shared streets stay put, only the detours move. */
  private focusG = document.createElementNS(NS, "g");
  private focusCasing = document.createElementNS(NS, "path");
  private focusLine = document.createElementNS(NS, "path");
  private focusMorph: (Morph & { target: string }) | null = null;
  private selectedId: string | null = null;
  private hoverId: string | null = null;
  private focusId: string | null = null;
  private order: string[] = [];
  onRouteHover: ((id: string | null) => void) | null = null;
  /** The start pin was dropped at `drop`; return the snapped spot (it springs there). */
  onStartDrop: ((drop: LngLat) => LngLat) | null = null;

  constructor(map: MlMap, svg: SVGSVGElement) {
    this.map = map;
    this.inkPath.setAttribute("class", "ink");
    this.band.setAttribute("class", "adjust-band");
    this.handle.setAttribute("class", "adjust-handle");
    this.handle.setAttribute("r", "7");
    this.adjustG.append(this.band, this.handle);
    this.adjustG.style.display = "none";
    this.focusCasing.setAttribute("class", "route-casing");
    this.focusLine.setAttribute("class", "route-line");
    this.focusG.setAttribute("class", "route-group route-focus");
    this.focusG.append(this.focusCasing, this.focusLine);
    this.focusG.style.display = "none";
    this.chevG.setAttribute("class", "route-chevrons");
    svg.append(this.routesG, this.focusG, this.chevG, this.pawsG, this.inkPath, this.adjustG, this.startG, this.probeG, this.dog);
    this.probeG.innerHTML = `<circle r="11" class="probe-halo"/><circle r="6" class="probe-dot"/>`;
    this.probeG.style.display = "none";

    // Start pin: a dot with a soft pulsing halo, a "Start" tag, and a shadow that shows when
    // it's picked up. The invisible hit circle is finger-sized.
    this.startG.setAttribute("class", "start-g is-draggable");
    this.startG.innerHTML = `<ellipse class="start-shadow" rx="8" ry="3" cy="3"/><circle r="14" class="start-halo"/>`;
    this.startBody.setAttribute("class", "start-body");
    this.startBody.innerHTML = `<circle r="22" class="start-hit"/><circle r="6.5" class="start-dot"/>`;
    this.startLabel.setAttribute("class", "start-label");
    this.startG.append(this.startBody, this.startLabel);
    this.setStartLabel();
    this.startG.addEventListener("pointerdown", this.startDown);
    // Dog marker: a heading wedge + body. Rotated to the direction of travel.
    this.dog.innerHTML = `<g class="dog-rot"><path d="M0,-17 L6,-8 L-6,-8 Z" class="dog-heading"/><circle r="9" class="dog-body"/><text class="dog-emoji" y="4.5" text-anchor="middle">🐕</text></g>`;
    this.dog.style.opacity = "0";

    map.on("move", this.request);
    map.on("resize", this.request);
  }

  destroy() {
    // Remove our DOM too — otherwise a remount (e.g. React StrictMode in dev) leaves stale,
    // frozen copies of the pin/dog/probe in the SVG that also swallow clicks.
    for (const g of [this.routesG, this.focusG, this.pawsG, this.inkPath, this.adjustG, this.startG, this.probeG, this.dog]) g.remove();
    cancelAnimationFrame(this.frame);
    clearTimeout(this.hoverClear);
    this.map.off("move", this.request);
    this.map.off("resize", this.request);
  }

  setStart(p: [number, number]) {
    // Our own drop-and-snap already put it there (or is springing it there).
    const target = this.startAnim?.to ?? this.start;
    if (target[0] === p[0] && target[1] === p[1]) return;
    this.startAnim?.stop();
    this.startAnim = null;
    this.start = p;
    // Re-planting the pin gets a small spring "drop".
    animate(this.startBody, { scale: [0.2, 1] }, { type: "spring", stiffness: 500, damping: 18 });
    this.request();
  }

  setStartMode(mode: "drag" | "static" | "hidden") {
    if (mode === this.startMode) return;
    this.startMode = mode;
    this.startG.style.display = mode === "hidden" ? "none" : "";
    this.startG.classList.toggle("is-draggable", mode === "drag");
    this.setStartLabel();
  }

  /** First time you see a draggable start, it hops and tells you it can be dragged. */
  introduceStart() {
    if (this.startMode !== "drag" || localStorage.getItem(START_HINT_KEY)) return;
    for (const el of [this.startBody, this.startLabel])
      animate(el, { y: [0, -12, 0, -5, 0] }, { duration: 0.9, ease: "easeOut", delay: 0.4 });
  }

  private setStartLabel() {
    const hint = this.startMode === "drag" && !localStorage.getItem(START_HINT_KEY);
    const text = this.startMode === "hidden" ? "" : hint ? "Drag to move start" : "Start";
    const w = Math.round(text.length * 6.1 + 16);
    this.startLabel.innerHTML = `<rect x="${-w / 2}" y="-35" width="${w}" height="20" rx="10"/><text y="-21" text-anchor="middle">${text}</text>`;
    this.startLabel.classList.toggle("is-hint", hint);
  }

  private startDown = (e: PointerEvent) => {
    if (this.startMode !== "drag" || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.stopPropagation();
    e.preventDefault();
    this.startAnim?.stop();
    this.startAnim = null;
    this.startDrag = { id: e.pointerId };
    this.startG.setPointerCapture(e.pointerId);
    this.startG.classList.add("is-dragging");
    // Pick it up: it lifts off the map and its shadow spreads underneath.
    animate(this.startBody, { y: -8, scale: 1.25 }, { type: "spring", stiffness: 600, damping: 24 });
    animate(this.startLabel, { y: -12 }, { type: "spring", stiffness: 600, damping: 24 });
    animate(this.startG.querySelector(".start-shadow")!, { opacity: 0.35, scale: 1.4 }, { duration: 0.15 });
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== this.startDrag?.id) return;
      const r = this.map.getContainer().getBoundingClientRect();
      // the dot rides 8px above the finger, so aim with where the dot is
      const ll = this.map.unproject([ev.clientX - r.left, ev.clientY - r.top]);
      this.start = [ll.lng, ll.lat];
      this.request();
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== this.startDrag?.id) return;
      this.startDrag = null;
      this.startG.removeEventListener("pointermove", move);
      this.startG.removeEventListener("pointerup", up);
      this.startG.removeEventListener("pointercancel", up);
      this.startG.classList.remove("is-dragging");
      animate(this.startBody, { y: 0, scale: 1 }, { type: "spring", stiffness: 500, damping: 16 });
      animate(this.startLabel, { y: 0 }, { type: "spring", stiffness: 500, damping: 16 });
      animate(this.startG.querySelector(".start-shadow")!, { opacity: 0, scale: 1 }, { duration: 0.25 });
      localStorage.setItem(START_HINT_KEY, "1");
      this.setStartLabel();
      // Snap: the pin springs from where you let go onto the nearest walkable spot.
      const drop: LngLat = [...this.start];
      const to = this.onStartDrop?.(drop) ?? drop;
      const cur = { lng: drop[0], lat: drop[1] };
      const ctl = animate(cur, { lng: to[0], lat: to[1] }, {
        type: "spring", stiffness: 400, damping: 26,
        onUpdate: () => { this.start = [cur.lng, cur.lat]; this.request(); },
        onComplete: () => { this.start = to; this.startAnim = null; this.request(); },
      });
      this.startAnim = { stop: () => ctl.stop(), to };
    };
    this.startG.addEventListener("pointermove", move);
    this.startG.addEventListener("pointerup", up);
    this.startG.addEventListener("pointercancel", up);
  };

  /** The route that can be grabbed and dragged (the selected drawn walk), or null. */
  setDraggable(id: string | null) {
    this.draggableId = id;
    for (const [rid, el] of this.els) el.group.classList.toggle("is-draggable", rid === id);
    if (!id) this.endAdjust();
  }

  private endAdjust() {
    this.pendingAdjust = false;
    this.drag = null;
    this.adjustG.classList.remove("is-pending");
    this.adjustG.style.display = "none";
    this.request();
  }

  private lngLatAt(e: PointerEvent): LngLat {
    const r = this.map.getContainer().getBoundingClientRect();
    const p = this.map.unproject([e.clientX - r.left, e.clientY - r.top]);
    return [p.lng, p.lat];
  }

  /** Closest point on the route to a screen position: [lngLat, metres along]. */
  private nearestOnRoute(route: Route, e: PointerEvent): { at: LngLat; d: number } {
    const r = this.map.getContainer().getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    let best = { at: route.coords[0], d: 0 }, bd = Infinity;
    for (let i = 0; i < route.coords.length - 1; i++) {
      const a = this.map.project(route.coords[i]), b = this.map.project(route.coords[i + 1]);
      const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy || 1e-9;
      const t = Math.min(Math.max(((px - a.x) * dx + (py - a.y) * dy) / L, 0), 1);
      const dd = (px - a.x - dx * t) ** 2 + (py - a.y - dy * t) ** 2;
      if (dd < bd) {
        bd = dd;
        const [ax, ay] = route.coords[i], [bx, by] = route.coords[i + 1];
        best = { at: [ax + (bx - ax) * t, ay + (by - ay) * t], d: route.cum[i] + (route.cum[i + 1] - route.cum[i]) * t };
      }
    }
    return best;
  }

  private bindAdjust(group: SVGGElement, id: string) {
    const route = () => this.els.get(id)?.route;
    group.addEventListener("pointerdown", (e) => {
      const r = route();
      if (id !== this.draggableId || !r || e.button !== 0) return;
      window.dispatchEvent(new Event("pawpath:tuck")); // the map needs the screen (see Sheet)
      e.stopPropagation();
      e.preventDefault();
      group.setPointerCapture(e.pointerId);
      const { at, d } = this.nearestOnRoute(r, e);
      this.drag = { id, grab: at, d, x: e.clientX, y: e.clientY, drop: null };
      this.hover = null;
    });
    group.addEventListener("pointermove", (e) => {
      const r = route();
      if (id !== this.draggableId || !r) return;
      if (this.drag) {
        if (!this.drag.drop && Math.hypot(e.clientX - this.drag.x, e.clientY - this.drag.y) < 6) return;
        this.drag.drop = this.lngLatAt(e);
        group.classList.add("is-dragging");
      } else if (e.pointerType === "mouse") {
        this.hover = this.nearestOnRoute(r, e).at; // desktop affordance: a handle under the cursor
      }
      this.request();
    });
    const finish = (commit: boolean) => {
      group.classList.remove("is-dragging");
      const dr = this.drag;
      if (!dr) return;
      if (commit && dr.drop) {
        this.pendingAdjust = true;
        this.adjustG.classList.add("is-pending");
        this.onAdjust?.(dr.grab, dr.drop);
        // this.drag stays set (band + pulsing handle) until the re-matched route arrives
      } else {
        this.drag = null;
      }
      this.request();
    };
    group.addEventListener("pointerup", () => finish(true));
    group.addEventListener("pointercancel", () => finish(false));
    group.addEventListener("pointerleave", () => {
      if (!this.drag) { this.hover = null; this.request(); }
    });
  }

  /** Rubber band from ~W metres before the grab, through the pointer, to ~W after. */
  private drawAdjust() {
    const dr = this.drag;
    const el = dr ? this.els.get(dr.id) : null;
    if (dr?.drop && el) {
      const r = el.route;
      const kx = 111_320 * Math.cos((dr.grab[1] * Math.PI) / 180), ky = 111_320;
      const pull = Math.hypot((dr.drop[0] - dr.grab[0]) * kx, (dr.drop[1] - dr.grab[1]) * ky);
      const W = Math.min(Math.max(pull * 2.5, 60), 300);
      const A = this.map.project(RouteOverlay.along(r, Math.max(dr.d - W, 0)).at);
      const B = this.map.project(RouteOverlay.along(r, Math.min(dr.d + W, r.lengthM)).at);
      const P = this.map.project(dr.drop);
      // quadratic whose midpoint passes through P
      const cx = 2 * P.x - (A.x + B.x) / 2, cy = 2 * P.y - (A.y + B.y) / 2;
      this.band.setAttribute("d", `M${A.x},${A.y} Q${cx},${cy} ${B.x},${B.y}`);
      this.handle.setAttribute("cx", String(P.x));
      this.handle.setAttribute("cy", String(P.y));
      this.adjustG.style.display = "";
      this.band.style.display = "";
    } else if (this.hover && this.draggableId) {
      const P = this.map.project(this.hover);
      this.handle.setAttribute("cx", String(P.x));
      this.handle.setAttribute("cy", String(P.y));
      this.band.style.display = "none";
      this.adjustG.style.display = "";
    } else {
      this.adjustG.style.display = "none";
    }
  }

  /** Live ink while drawing (null clears it). */
  setInk(points: [number, number][] | null) {
    this.ink = points;
    this.inkTo = null;
    this.inkT = 0;
    this.inkPath.style.opacity = points ? "1" : "0";
    this.inkPath.classList.remove("ink-matching");
    this.request();
  }

  /** Ink is waiting on the matcher: gently "marching" dashes. */
  setInkPending() {
    this.inkPath.classList.add("ink-matching");
  }

  /**
   * The signature beat of drawing a walk: every ink point springs onto its nearest spot on
   * the matched route — you watch your scribble get pulled onto the streets — while the real
   * route draws in underneath; then the ink dissolves.
   */
  snapInk(route: Route) {
    const ink = this.ink;
    if (!ink) return;
    this.inkPath.classList.remove("ink-matching");
    const kx = Math.cos((ink[0][1] * Math.PI) / 180);
    this.inkTo = ink.map(([x, y]) => {
      let best: [number, number] = route.coords[0], bd = Infinity;
      for (let i = 0; i < route.coords.length - 1; i++) {
        const [ax, ay] = route.coords[i], [bx, by] = route.coords[i + 1];
        const dx = (bx - ax) * kx, dy = by - ay, L = dx * dx + dy * dy || 1e-18;
        const t = Math.min(Math.max(((x - ax) * kx * dx + (y - ay) * dy) / L, 0), 1);
        const px = ax + (bx - ax) * t, py = ay + (by - ay) * t;
        const d = ((x - px) * kx) ** 2 + (y - py) ** 2;
        if (d < bd) { bd = d; best = [px, py]; }
      }
      return best;
    });
    const state = { t: 0 };
    animate(state, { t: 1 }, {
      type: "spring", stiffness: 140, damping: 15, // a little overshoot: it *lands* on the street
      onUpdate: () => { this.inkT = state.t; this.request(); },
    });
    animate(this.inkPath, { opacity: [1, 0] }, { delay: 0.75, duration: 0.5 }).then(() => {
      if (this.inkTo) { this.ink = null; this.inkTo = null; this.request(); }
    });
  }

  setProbe(at: [number, number] | null, color = "#1c2233") {
    this.probe = at;
    this.probeG.style.display = at ? "" : "none";
    (this.probeG.lastElementChild as SVGCircleElement).style.fill = color;
    this.request();
  }

  setRoutes(routes: Route[], selectedId: string | null) {
    const next = new Set(routes.map((r) => r.id));
    const prevOrder = this.order;
    this.order = routes.map((r) => r.id);
    // Loops that are being replaced (e.g. a new duration → new ids): rather than fade them out
    // and draw new ones, the loop in the same slot reshapes into its replacement.
    const handOff = new Map<string, RouteEls>();
    routes.forEach((r, i) => {
      if (this.els.has(r.id) || r.id === "drawn") return;
      const oldId = prevOrder[i];
      const old = oldId && !next.has(oldId) && oldId !== "drawn" ? this.els.get(oldId) : undefined;
      if (old) handOff.set(r.id, old);
    });
    const reused = new Set(handOff.values());
    // Exit: fade out routes that are no longer offered.
    for (const [id, el] of this.els) {
      if (next.has(id)) continue;
      this.els.delete(id);
      if (reused.has(el)) continue;
      if (id === "drawn") {
        // Clearing a drawing "rewinds" it: the line retracts back to where you started.
        for (const p of [el.casing, el.line]) animate(p, { pathLength: [1, 0] }, { duration: 0.45, ease: [0.55, 0, 0.75, 0.2] });
        animate(el.group, { opacity: 0 }, { delay: 0.35, duration: 0.15 }).then(() => el.group.remove());
      } else {
        el.morph?.stop();
        animate(el.group, { opacity: 0 }, { duration: 0.25 }).then(() => el.group.remove());
      }
    }
    routes.forEach((route, i) => {
      const handed = handOff.get(route.id);
      if (handed) {
        this.els.set(route.id, handed);
        this.bindRoute(handed.group, route.id);
        this.reshape(handed, route, 0.05 * i);
        return;
      }
      const prev = this.els.get(route.id);
      if (prev) {
        // Same id, re-planned (moved start, redrawn, or re-scored at a new time).
        const old = prev.route;
        const same = old.coords.length === route.coords.length && old.coords.every((c, k) => c[0] === route.coords[k][0] && c[1] === route.coords[k][1]);
        if (same) { prev.route = route; this.endAdjust(); return; } // only timing changed — leave the line alone
        if (this.pendingAdjust && route.id === this.draggableId) {
          prev.route = route;
          // Drag-adjusted: swap geometry in place; the old line lingers as a fading ghost so
          // you can see exactly what moved.
          const ghost = prev.line.cloneNode() as SVGPathElement;
          ghost.setAttribute("class", "route-ghost");
          prev.group.insertBefore(ghost, prev.casing);
          animate(ghost, { opacity: [0.6, 0] }, { duration: 0.6 }).then(() => ghost.remove());
          this.project(route, prev.hit, prev.casing, prev.line);
          for (const p of [prev.casing, prev.line]) animate(p, { pathLength: 1 }, { duration: 0 });
          animate(prev.line, { strokeWidth: [8, 5] }, { type: "spring", stiffness: 300, damping: 12 });
          this.endAdjust();
          return;
        }
        if (route.id !== "drawn") { this.reshape(prev, route, 0.05 * i); return; }
        prev.route = route;
        // Drawn walk: if the new route starts with the old one (you added a point), draw just
        // the new tail; otherwise redraw the whole thing.
        const n = old.coords.length;
        const extends_ = n <= route.coords.length && old.coords.every((c, k) => c[0] === route.coords[k][0] && c[1] === route.coords[k][1]);
        const from = extends_ ? (old.lengthM / route.lengthM) : 0;
        this.project(route, prev.hit, prev.casing, prev.line);
        for (const p of [prev.casing, prev.line]) {
          animate(p, { pathLength: [from, 1] }, { duration: extends_ ? 0.7 : 1.1, ease: [0.65, 0, 0.35, 1] });
        }
        return;
      }
      const group = document.createElementNS(NS, "g");
      const hit = document.createElementNS(NS, "path");
      const casing = document.createElementNS(NS, "path");
      const line = document.createElementNS(NS, "path");
      hit.setAttribute("class", "route-hit");
      group.setAttribute("class", "route-group");
      casing.setAttribute("class", "route-casing");
      line.setAttribute("class", "route-line");
      group.append(hit, casing, line);
      this.bindRoute(group, route.id);
      group.addEventListener("click", () => !this.drag && this.onRouteClick?.(group.dataset.id!));
      group.addEventListener("pointerenter", (e) => e.pointerType === "mouse" && this.onRouteHover?.(group.dataset.id!));
      group.addEventListener("pointerleave", (e) => e.pointerType === "mouse" && this.onRouteHover?.(null));
      this.bindAdjust(group, route.id);
      this.routesG.append(group);
      this.els.set(route.id, { route, group, hit, casing, line });
      this.project(route, hit, casing, line);
      for (const p of [casing, line]) {
        animate(p, { pathLength: [0, 1] }, { duration: 1.1, delay: 0.12 * i, ease: [0.65, 0, 0.35, 1] });
      }
    });
    this.selectedId = selectedId;
    this.applyFocus();
  }

  /** A group's listeners read its current route id (a reshaped group takes over a new id). */
  private bindRoute(group: SVGGElement, id: string) {
    group.dataset.id = id;
  }

  /** Reshape `pts` → `to` over ~0.8s. The global clock is linear; each point eases on its own
   *  slightly delayed clock (morphAt), so the change sweeps along the route in walking order. */
  private runMorph(fromPts: LngLat[], to: LngLat[], onDone: () => void, delay = 0): Morph {
    const pair = alignRoutes(fromPts, to);
    const m: Morph = { pair, pts: pair.from, stop: () => {} };
    const clock = { t: 0 };
    const ctl = animate(clock, { t: 1 }, {
      duration: 0.8, delay, ease: "linear",
      onUpdate: () => { m.pts = morphAt(pair, clock.t); this.request(); },
      onComplete: () => { m.pts = pair.to; onDone(); this.request(); },
    });
    m.stop = () => ctl.stop();
    return m;
  }

  /** Re-planned loop (same slot, new geometry): reshape it in place rather than redraw. */
  // ── Direction chevrons on the selected walk ──
  private chevG = document.createElementNS("http://www.w3.org/2000/svg", "g");
  private chevs: SVGPathElement[] = [];
  /** when the selected walk was last reversed: the chevrons swing round, one after another */
  private flipAt = -Infinity;
  private static CHEV_GAP = 64; // px along the line
  private static FLIP_MS = 380;
  private static FLIP_STAGGER = 22;

  private drawChevrons() {
    const el = this.selectedId ? this.els.get(this.selectedId) : undefined;
    const pts = el && !el.morph && !this.focusMorph ? el.route.coords.map((c) => this.map.project(c)) : [];
    let n = 0;
    const since = performance.now() - this.flipAt;
    let flipping = false;
    let carry = RouteOverlay.CHEV_GAP / 2;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
      const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
      for (; carry < len; carry += RouteOverlay.CHEV_GAP) {
        const x = a.x + (dx * carry) / len, y = a.y + (dy * carry) / len;
        let c = this.chevs[n];
        if (!c) {
          c = document.createElementNS("http://www.w3.org/2000/svg", "path");
          c.setAttribute("d", "M-2.5,-3.5 L1.5,0 L-2.5,3.5");
          c.setAttribute("class", "route-chevron");
          this.chevG.append(c);
          this.chevs.push(c);
        }
        // reversed just now: start pointing the old way and swing round, staggered along the walk
        const k = Math.min(Math.max((since - n * RouteOverlay.FLIP_STAGGER) / RouteOverlay.FLIP_MS, 0), 1);
        if (k < 1) flipping = true;
        const e = 1 - Math.pow(1 - k, 3);
        c.setAttribute("transform", `translate(${x.toFixed(1)},${y.toFixed(1)}) rotate(${(ang + 180 * (1 - e)).toFixed(1)})`);
        c.style.display = "";
        n++;
      }
      carry -= len;
    }
    for (let i = n; i < this.chevs.length; i++) this.chevs[i].style.display = "none";
    if (flipping) this.request();
  }

  private reshape(el: RouteEls, route: Route, delay = 0) {
    // Same line walked the other way: nothing to morph — the direction chevrons swing round.
    if (el.route.coords.length === route.coords.length && sameLine([...el.route.coords].reverse(), route.coords) && !sameLine(el.route.coords, route.coords)) {
      el.route = route;
      if (route.id === this.selectedId && !reducedMotion()) this.flipAt = performance.now();
      this.request();
      return;
    }
    // Same geometry (e.g. a re-plan for a new time found the same loop): just take the new
    // data. A morph already heading to this shape keeps going.
    if (sameLine(el.route.coords, route.coords)) {
      el.route = route;
      this.request();
      return;
    }
    const from = el.morph?.pts ?? el.route.coords;
    el.morph?.stop();
    el.route = route;
    for (const p of [el.casing, el.line]) animate(p, { pathLength: 1 }, { duration: 0 });
    if (reducedMotion()) { el.morph = undefined; this.request(); return; }
    const m = this.runMorph(from, route.coords, () => { if (el.morph === m) el.morph = undefined; }, delay);
    el.morph = m;
  }

  private hoverClear = 0;
  setHover(id: string | null) {
    // Gliding from one card (or line) to the next fires "leave" before "enter". Hold the old
    // emphasis for a beat so the next hover morphs from it instead of starting cold.
    clearTimeout(this.hoverClear);
    if (id === null && this.hoverId !== null) {
      this.hoverClear = window.setTimeout(() => { this.hoverId = null; this.applyFocus(); }, 140);
      return;
    }
    this.hoverId = id;
    this.applyFocus();
  }

  setSelected(id: string | null) {
    this.selectedId = id;
    this.applyFocus();
    this.request();
  }

  private applyFocus() {
    const id = this.selectedId ?? this.hoverId;
    const prev = this.focusId;
    this.focusId = id;
    const hovering = !this.selectedId && !!this.hoverId;
    for (const [rid, el] of this.els) {
      const isSel = rid === this.selectedId;
      const dim = id !== null && rid !== id;
      el.group.classList.toggle("is-selected", isSel);
      el.group.classList.toggle("is-focus", rid === id);
      el.group.classList.toggle("is-dimmed", dim);
      animate(el.group, { opacity: dim ? (hovering ? 0.3 : 0.16) : 1 }, { duration: 0.3 });
      if (rid === id) this.routesG.append(el.group); // bring to front
    }
    // Emphasis moved from one loop straight to another → morph between them.
    const a = prev ? this.els.get(prev) : undefined, b = id ? this.els.get(id) : undefined;
    if (a && b && a !== b && b.route.id !== "drawn" && !reducedMotion()) this.morphFocus(a, b);
    else if (id !== prev) this.endFocusMorph();
  }

  private morphFocus(from: RouteEls, to: RouteEls) {
    // Start from wherever the focus line is right now (switching again mid-morph is seamless).
    const start = this.focusMorph?.pts ?? from.morph?.pts ?? from.route.coords;
    this.endFocusMorph();
    this.focusG.classList.toggle("is-selected", to.route.id === this.selectedId);
    this.focusG.classList.toggle("is-focus", true);
    this.focusG.style.display = "";
    to.casing.style.opacity = to.line.style.opacity = "0"; // the focus line stands in for it
    const target = to.route.id;
    const m = this.runMorph(start, to.route.coords, () => {
      if (this.focusMorph?.target === target) this.endFocusMorph();
    });
    this.focusMorph = Object.assign(m, { target });
    this.request();
  }

  private endFocusMorph() {
    if (!this.focusMorph) return;
    this.focusMorph.stop();
    const el = this.els.get(this.focusMorph.target);
    if (el) el.casing.style.opacity = el.line.style.opacity = "";
    this.focusMorph = null;
    this.focusG.style.display = "none";
  }



  /** p in 0..1 along the selected route; null hides the dog. */
  setWalk(route: Route | null, p: number, stampPaws: boolean) {
    if (!route || p < 0 || p > 1.0001) {
      this.walk = null;
      this.dog.style.opacity = "0";
      if (!stampPaws) this.clearPaws();
      this.request();
      return;
    }
    this.walk = { route, p: Math.min(p, 1) };
    this.dog.style.opacity = "1";
    if (stampPaws) this.maybeStampPaw(route, p * route.lengthM);
    else this.lastPawD = -Infinity;
    this.request();
  }

  clearPaws() {
    for (const p of this.paws) p.el.remove();
    this.paws = [];
    this.lastPawD = -Infinity;
  }

  /** lng/lat + heading (deg, compass) at distance d along a route. */
  static along(route: Route, d: number): { at: [number, number]; heading: number } {
    const { cum, coords } = route;
    let i = 1;
    while (i < cum.length - 1 && cum[i] < d) i++;
    const a = coords[i - 1], b = coords[i];
    const seg = cum[i] - cum[i - 1] || 1;
    const k = Math.min(Math.max((d - cum[i - 1]) / seg, 0), 1);
    const at: [number, number] = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
    const heading = (Math.atan2((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1]) * 180) / Math.PI;
    return { at, heading };
  }

  private maybeStampPaw(route: Route, d: number) {
    if (d < this.lastPawD) this.clearPaws(); // scrubbed backwards: restart the trail
    if (d - this.lastPawD < PAW_SPACING_M) return;
    this.lastPawD = d;
    const { at, heading } = RouteOverlay.along(route, d);
    this.pawSide *= -1;
    const el = document.createElementNS(NS, "g");
    el.setAttribute("class", "paw");
    // Four toes + pad, offset left/right of the line like real alternating steps.
    el.innerHTML = `<g transform="translate(${this.pawSide * 4},0)"><ellipse rx="2.6" ry="2.2" cy="1.5"/><circle r="1.1" cx="-2.3" cy="-1.6"/><circle r="1.1" cx="-0.8" cy="-2.8"/><circle r="1.1" cx="0.8" cy="-2.8"/><circle r="1.1" cx="2.3" cy="-1.6"/></g>`;
    this.pawsG.append(el);
    const paw = { el, at, rot: heading };
    this.paws.push(paw);
    animate(el, { opacity: [0, 0.85, 0] }, { duration: 3.2, times: [0, 0.08, 1], ease: "easeOut" }).then(() => {
      el.remove();
      this.paws = this.paws.filter((p) => p !== paw);
    });
  }

  private request = () => {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  };

  private project(route: Route, ...paths: SVGPathElement[]) {
    this.projectPts(route.coords, ...paths);
  }

  private projectPts(pts: LngLat[], ...paths: SVGPathElement[]) {
    const d = pts
      .map((c, i) => {
        const p = this.map.project(c);
        return `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`;
      })
      .join("");
    for (const p of paths) p.setAttribute("d", d);
  }

  private draw() {
    const bearing = this.map.getBearing();
    for (const el of this.els.values()) this.projectPts(el.morph?.pts ?? el.route.coords, el.hit, el.casing, el.line);
    if (this.focusMorph) this.projectPts(this.focusMorph.pts, this.focusCasing, this.focusLine);
    this.drawChevrons();

    const s = this.map.project(this.start);
    this.startG.setAttribute("transform", `translate(${s.x},${s.y})`);
    this.drawAdjust();
    if (this.ink) {
      const t = this.inkT, to = this.inkTo;
      const pts = this.ink.map((p, i) => {
        const q = to ? [p[0] + (to[i][0] - p[0]) * t, p[1] + (to[i][1] - p[1]) * t] as [number, number] : p;
        return this.map.project(q);
      });
      // smooth through midpoints so the ink looks like a pen line, not a polyline
      let d = `M${pts[0].x.toFixed(1)},${pts[0].y.toFixed(1)}`;
      for (let i = 1; i < pts.length - 1; i++) {
        const mx = (pts[i].x + pts[i + 1].x) / 2, my = (pts[i].y + pts[i + 1].y) / 2;
        d += `Q${pts[i].x.toFixed(1)},${pts[i].y.toFixed(1)} ${mx.toFixed(1)},${my.toFixed(1)}`;
      }
      const l = pts[pts.length - 1];
      d += `L${l.x.toFixed(1)},${l.y.toFixed(1)}`;
      this.inkPath.setAttribute("d", d);
    } else this.inkPath.removeAttribute("d");
    if (this.probe) {
      const q = this.map.project(this.probe);
      this.probeG.setAttribute("transform", `translate(${q.x},${q.y})`);
    }

    for (const p of this.paws) {
      const q = this.map.project(p.at);
      (p.el as SVGGElement).setAttribute("transform", `translate(${q.x},${q.y}) rotate(${p.rot - bearing})`);
    }

    if (this.walk) {
      const { route, p } = this.walk;
      const { at, heading } = RouteOverlay.along(route, p * route.lengthM);
      const q = this.map.project(at);
      this.dog.setAttribute("transform", `translate(${q.x},${q.y})`);
      (this.dog.firstElementChild as SVGGElement).setAttribute("transform", `rotate(${heading - bearing})`);
      (this.dog.querySelector(".dog-emoji") as SVGTextElement).setAttribute("transform", `rotate(${-(heading - bearing)})`);
    }
  }
}

function sameLine(a: [number, number][], b: [number, number][]) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i][0] !== b[i][0] || a[i][1] !== b[i][1]) return false;
  return true;
}
