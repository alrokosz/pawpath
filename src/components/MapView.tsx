import { useEffect, useRef, useState } from "react";
import { DrawSurface } from "./DrawSurface";
import { animate } from "motion";
import type { LngLat, MapMouseEvent, StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { motion, useTransform } from "motion/react";
import { ShadowLayer } from "../map/ShadowLayer";
import { HeatLayer } from "../map/HeatLayer";
import { CITY, localMinutesToDate } from "../lib/time";
import { transmittance } from "../lib/trees";
import { useTime } from "../state/time";
import { useData } from "../state/data";
import { useMap } from "../state/map";
import { useWalks } from "../state/walks";
import { RouteOverlay } from "../map/RouteOverlay";
import { tempColor } from "../lib/colors";
import { SIDE_QUERY, tuckSheet } from "./Sheet";
import { nearestPiece } from "../lib/exposure";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";

// Fetched once the app has mounted (the prerendered first frame needs no map), and never on
// the server — MapLibre touches `window` as it loads.
let maplibreReady: Promise<typeof import("maplibre-gl")> | null = null;
const loadMaplibre = () =>
  (maplibreReady ??= import("maplibre-gl").then((m) => {
    // MapLibre 6 decodes tiles in a separate worker module that it locates relative to its own
    // file — which breaks once it's bundled (no basemap at all in production builds). Hand it
    // a Vite-bundled copy instead.
    m.setWorkerUrl(maplibreWorkerUrl);
    return m;
  }));

const STYLE = "https://tiles.openfreemap.org/styles/positron";

/**
 * The basemap minus what this app doesn't use. Every layer *type* costs a WebGL shader program
 * compiled at startup (the biggest single chunk of load-time main-thread work), and every layer
 * costs per-frame drawing while you pan. Buildings we draw ourselves (with heights and shadows);
 * shields, airports and country/state labels don't belong on a neighbourhood map. With no
 * icons left, the sprite sheet (a ~120 KB image) isn't fetched either.
 */
const DROP = /^(building|aeroway|airport|landcover_(ice_shelf|glacier)|highway-shield|road_shield|label_(country|state|city_capital))/;
function trimStyle(style: StyleSpecification): StyleSpecification {
  const layers = style.layers
    .filter((l) => !DROP.test(l.id))
    .map((l) => {
      // town/city dots: only drawn below zoom 10, and this map stops at 13.5
      const layout = (l as { layout?: Record<string, unknown> }).layout;
      if (!layout?.["icon-image"]) return l;
      const { ["icon-image"]: _, ...rest } = layout;
      return { ...l, layout: rest } as typeof l;
    })
    // Labels start hidden and are switched on just after the first frame (see MapView): their
    // shaders then compile in a later task instead of one long first-frame freeze.
    .map((l) =>
      l.type === "symbol"
        ? ({ ...l, layout: { ...((l as { layout?: object }).layout ?? {}), visibility: "none" } } as typeof l)
        : l,
    );
  const usesSprite = layers.some((l) => {
    const lay = (l as { layout?: Record<string, unknown> }).layout ?? {};
    const paint = (l as { paint?: Record<string, unknown> }).paint ?? {};
    return lay["icon-image"] != null || paint["fill-pattern"] != null || paint["line-pattern"] != null;
  });
  const { sprite, ...rest } = style;
  return { ...rest, ...(usesSprite ? { sprite } : {}), layers };
}

export function MapView() {
  const { timeOfDay, sunPos, mapBearing, sun } = useTime();
  const sunRef = useRef(sun);
  sunRef.current = sun;
  const shadowsRef = useRef<ShadowLayer | null>(null);
  const { buildings, trees, exposure } = useData();
  const container = useRef<HTMLDivElement>(null);
  const shadowCanvas = useRef<HTMLCanvasElement>(null);
  const heatCanvas = useRef<HTMLCanvasElement>(null);
  const overlaySvg = useRef<SVGSVGElement>(null);
  const overlay = useRef<RouteOverlay | null>(null);
  const mapMV = useMap();
  const walks = useWalks();
  const { start, walkProgress, routes, selected, select, playing, probe, tap, mode, stroke } = walks;
  const adjustRef = useRef(walks.adjust);
  adjustRef.current = walks.adjust;
  const setHoverRef = useRef(walks.setHover);
  setHoverRef.current = walks.setHover;
  const tapRef = useRef(tap);
  tapRef.current = tap;
  const moveStartRef = useRef(walks.moveStart);
  moveStartRef.current = walks.moveStart;
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const routesRef = useRef(routes);
  routesRef.current = routes;

  // (There used to be a velocity-driven CSS blur on the shadow canvas here. A full-screen
  // blur that changes every frame was the single biggest cost of scrubbing, so it's gone.)
  // Street heat fades in once the worker delivers.
  const heatOpacity = useTransform(() => (exposure.get() ? 1 : 0));

  // MapLibre is half the app's JS, so it's its own chunk: the UI renders without waiting for it,
  // and the map starts as soon as it lands.
  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};
    loadMaplibre().then((maplibregl) => {
    if (disposed) return;
    const map = new maplibregl.Map({
      container: container.current!,
      center: CITY.center,
      zoom: 15.6,
      minZoom: 13.5,
      maxZoom: 19,
      attributionControl: false,
    });
    map.setStyle(STYLE, { transformStyle: (_, next) => trimStyle(next) });
    map.once("load", () =>
      setTimeout(() => {
        for (const l of map.getStyle()?.layers ?? []) if (l.type === "symbol") map.setLayoutProperty(l.id, "visibility", "visible");
      }, 50),
    );
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "top-right");
    // Compact attribution starts expanded; collapse it to the (i) button.
    // MapLibre shows the credits expanded until the first interaction. Keep the text hidden
    // (it was also the page's late "largest paint") until someone actually opens it.
    map.once("load", () =>
      map.getContainer().querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show"),
    );
    const onAttribClick = (e: MouseEvent) => {
      if (!(e.target as Element).closest?.(".maplibregl-ctrl-attrib-button")) return;
      requestAnimationFrame(() => {
        const open = !!map.getContainer().querySelector(".maplibregl-compact-show");
        map.getContainer().classList.toggle("attrib-open", open);
      });
    };
    map.getContainer().addEventListener("click", onAttribClick);

    const shadows = new ShadowLayer(map, shadowCanvas.current!, CITY.lat);
    const heat = new HeatLayer(map, heatCanvas.current!);

    const subs = [
      sunPos.on("change", (s) => shadows.setSun(s)),
      timeOfDay.on("change", (t) => heat.setTime(t)),
      buildings.on("change", (b) => b && shadows.setBuildings(b)),
      trees.on("change", (t) => t && shadows.setTrees(t, transmittance(localMinutesToDate(sunRef.current.day, 720)))),
      exposure.on("change", (d) => heat.setData(d)),
    ];
    shadows.setSun(sunPos.get());
    heat.setTime(timeOfDay.get());
    const b = buildings.get();
    if (b) shadows.setBuildings(b);
    const tr = trees.get();
    if (tr) shadows.setTrees(tr, transmittance(localMinutesToDate(sunRef.current.day, 720)));
    shadowsRef.current = shadows;
    heat.setData(exposure.get());

    const onRotate = () => mapBearing.set(map.getBearing());
    map.on("rotate", onRotate);

    // ── Routes, start pin, walking dog ──
    const ov = new RouteOverlay(map, overlaySvg.current!);
    // The overlay sits above the map, so wheel/trackpad zoom over a route line or the start pin
    // would otherwise go nowhere. Hand it to the map as if it landed there.
    const svgEl = overlaySvg.current!;
    const forwardWheel = (e: WheelEvent) => {
      e.preventDefault();
      map.getCanvasContainer().dispatchEvent(new WheelEvent("wheel", e));
    };
    svgEl.addEventListener("wheel", forwardWheel, { passive: false });
    overlay.current = ov;
    ov.setStart(start.get());
    ov.onRouteClick = (id) => select(routesRef.current.find((r) => r.id === id) ?? null);
    ov.onRouteHover = (id) => setHoverRef.current(id);
    ov.onAdjust = (grab, drop) => adjustRef.current(grab, drop);
    // Dropped start pin → snap to the middle of the nearest street piece and re-plan loops there.
    ov.onStartDrop = (drop) => {
      const ex = exposure.get();
      let to = drop;
      if (ex) {
        const p = nearestPiece(ex, drop);
        to = [(ex.pieces[4 * p] + ex.pieces[4 * p + 2]) / 2, (ex.pieces[4 * p + 1] + ex.pieces[4 * p + 3]) / 2];
      }
      moveStartRef.current(to);
      return to;
    };
    subs.push(start.on("change", (p) => ov.setStart(p)));
    subs.push(
      walkProgress.on("change", (p) => {
        const r = selectedRef.current;
        // The camera holds still during a preview (the whole route is framed when it starts):
        // the dog walks and the shadows sweep across a map that isn't moving under them.
        ov.setWalk(r, p, playingRef.current);
      }),
    );
    // A map tap closes the paw-test card if it's open, otherwise closes an open loop.
    const onClick = (e: MapMouseEvent) => {
      const c = map.getContainer();
      if (c.dataset.inspectorOpen) { c.dispatchEvent(new CustomEvent("pawpath:close-inspector")); return; }
      if ((e.originalEvent.target as Element).closest?.(".route-group, .start-g")) return;
      tapRef.current();
    };
    map.on("click", onClick);
    mapMV.set(map);
    if (import.meta.env.DEV) { // for automated checks
      (window as unknown as { __pawpathMap: unknown }).__pawpathMap = map;
      (window as unknown as { __pawpathOverlay: unknown }).__pawpathOverlay = ov;
    }

    cleanup = () => {
      subs.forEach((u) => u());
      map.off("rotate", onRotate);
      map.off("click", onClick);
      svgEl.removeEventListener("wheel", forwardWheel);
      ov.destroy();
      overlay.current = null;
      mapMV.set(null);
      shadows.destroy();
      shadowsRef.current = null;
      heat.destroy();
      map.remove();
    };
    });
    return () => {
      disposed = true;
      cleanup();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeOfDay, sunPos, mapBearing, buildings, trees, exposure]);

  // Another day → the trees' leaf cover for that date (without rebuilding the map).
  useEffect(() => {
    const tr = trees.get();
    if (tr && shadowsRef.current) shadowsRef.current.setTrees(tr, transmittance(localMinutesToDate(sun.day, 720)));
  }, [sun, trees]);

  // Route set / selection → overlay (React renders here only when routes or selection change).
  useEffect(() => {
    overlay.current?.setRoutes(routes, selected?.id ?? null);
  }, [routes, selected]);

  // A matched drawing can be grabbed and dragged onto the right path (not while the pen is
  // down — then a drag draws — and not mid-preview).
  // Hovering a list card or a line on the map emphasises that loop (and morphs between them).
  const hoverId = mode !== "draw" ? walks.hoverId : null;
  useEffect(() => overlay.current?.setHover(hoverId), [hoverId]);

  // Start pin: draggable in loops mode; in draw mode it only marks a drawn walk's start.
  const startMode = mode === "loops" ? (playing ? "static" : "drag") : selected?.id === "drawn" ? "static" : "hidden";
  useEffect(() => {
    overlay.current?.setStartMode(startMode);
    if (startMode === "drag") overlay.current?.introduceStart();
  }, [startMode]);

  const draggable = mode === "draw" && selected?.id === "drawn" && !walks.pen && !playing;
  useEffect(() => overlay.current?.setDraggable(draggable ? "drawn" : null), [draggable, routes]);

  // Drawn line: cleared with the stroke; when its matched route arrives, the ink snaps onto it.
  const selectedId = selected?.id;
  useEffect(() => {
    if (!stroke) overlay.current?.setInk(null);
  }, [stroke]);
  useEffect(() => {
    const r = selectedRef.current;
    if (mode === "draw" && r && selectedId === "drawn") overlay.current?.snapInk(r);
  }, [selectedId, mode]);

  // Chart scrubber → probe dot on the map.
  useEffect(
    () =>
      probe.on("change", (d) => {
        const r = selectedRef.current;
        if (!r || d < 0) return overlay.current?.setProbe(null);
        const { at } = RouteOverlay.along(r, d);
        const seg = r.profile.find((_, i) => d <= (r.cum[i + 1] ?? Infinity)) ?? r.profile[r.profile.length - 1];
        overlay.current?.setProbe(at, tempColor(seg.T));
      }),
    [probe],
  );

  useEffect(() => {
    overlay.current?.setWalk(selected, walkProgress.get(), false);
    if (!playing) overlay.current?.clearPaws();
  }, [selected, playing, walkProgress]);

  // Selecting a walk flies the camera to frame it — a Motion spring on a plain camera
  // object, applied with jumpTo each frame, so it's interruptible and velocity-continuous.
  // Starting a preview frames the whole route the same way (drawn walks included).
  const [frameReq, setFrameReq] = useState(0);
  useEffect(() => {
    if (!playing) return;
    if (!window.matchMedia(SIDE_QUERY).matches) {
      // phones: get the card out of the way first, then frame once its padding has settled
      tuckSheet();
      const t = window.setTimeout(() => setFrameReq((n) => n + 1), 550);
      return () => clearTimeout(t);
    }
    setFrameReq((n) => n + 1);
  }, [playing]);
  useEffect(() => {
    const map = mapMV.get();
    const selected = selectedRef.current;
    // A drawn walk is already where you drew it — don't yank the camera mid-snap (but do
    // frame it for a preview).
    if (!map || !selected || (selected.id === "drawn" && !playingRef.current)) return;
    const lngs = selected.coords.map((c) => c[0]), lats = selected.coords.map((c) => c[1]);
    const target = map.cameraForBounds(
      [[Math.min(...lngs), Math.min(...lats)], [Math.max(...lngs), Math.max(...lats)]],
      { padding: { top: 70, bottom: 20, left: 20, right: 20 }, maxZoom: 17 },
    );
    if (!target?.center) return;
    const c = map.getCenter();
    const tc = target.center as LngLat;
    const from = { lng: c.lng, lat: c.lat, zoom: map.getZoom() };
    const controls = animate(from, { lng: tc.lng, lat: tc.lat, zoom: target.zoom ?? map.getZoom() }, {
      type: "spring",
      stiffness: 90,
      damping: 20,
      onUpdate: () => map.jumpTo({ center: [from.lng, from.lat], zoom: from.zoom }),
    });
    const cancel = () => controls.stop();
    map.once("dragstart", cancel);
    map.once("wheel", cancel);
    return () => {
      controls.stop();
      map.off("dragstart", cancel);
      map.off("wheel", cancel);
    };
  }, [selectedId, mapMV, frameReq]);

  return (
    <div className="map-root">
      <div ref={container} className="map" />
      <canvas ref={shadowCanvas} className="shadow-canvas" />
      <motion.canvas
        ref={heatCanvas}
        className="heat-canvas"
        initial={false}
        style={{ opacity: heatOpacity }}
      />
      <svg ref={overlaySvg} className="route-overlay" />
      <DrawSurface overlay={overlay} />
    </div>
  );
}
