import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { animate, useMotionValue, useTransform, type MotionValue } from "motion/react";
import { CITY } from "../lib/time";
import type { Route } from "../lib/routing";
import { useTime } from "./time";
import { useData } from "./data";
import { deformStroke } from "../lib/stroke";

/**
 * Walk planning state.
 *
 * Modes:
 *   loops — suggested loops from the start pin (drag the pin to move it)
 *   draw  — drag a line on the map from start to finish; the worker matches it to the
 *           nearest sidewalks / paths / roads (end near the start = a loop)
 *   saved — your saved walks, each re-scored for the current time like the loops
 *
 * A walk's progress is a pure function of the global clock — p = (timeOfDay − depart) / duration —
 * so "Preview" just animates timeOfDay, and grabbing the dial takes over / scrubs the walk.
 */
export type WalkMode = "loops" | "draw" | "saved";

/** A saved walk is kept as its shape (lng/lat), not graph ids, and re-matched to the streets when
 *  shown — so it survives data updates (new area, re-fetched paths). */
export interface Favorite {
  id: string;
  name: string;
  coords: [number, number][];
  /** recommended walks (public/data/recommended.json) carry a one-line description */
  blurb?: string;
}
const FAV_KEY = "pawpath.favorites";
const loadFavorites = (): Favorite[] => {
  if (typeof localStorage === "undefined") return [];
  try {
    const v = JSON.parse(localStorage.getItem(FAV_KEY) ?? "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};

interface WalksCtx {
  mode: WalkMode;
  setMode: (m: WalkMode) => void;
  start: MotionValue<[number, number]>;
  /** the hand-drawn line (lng/lat), null until something's drawn */
  stroke: [number, number][] | null;
  /** tolerance: metres of finger slop at the zoom it was drawn at */
  setStroke: (s: [number, number][] | null, tolerance?: number) => void;
  /** drag the matched route from `grab` to `drop` to nudge it onto the right path */
  adjust: (grab: [number, number], drop: [number, number]) => void;
  /** draw mode: map drags draw (true) or pan (false) */
  pen: boolean;
  setPen: (v: boolean) => void;
  /** last drawing couldn't be matched (it's been discarded; shown until the next one) */
  matchFailed: boolean;
  /** map tap: in loops mode, closes an open walk */
  tap: () => void;
  /** the start pin was dragged to p */
  moveStart: (p: [number, number]) => void;
  minutes: number;
  setMinutes: (m: number) => void;
  routes: Route[];
  loading: boolean;
  selected: Route | null;
  select: (r: Route | null) => void;
  /** loop under the mouse (list card or map line) — they highlight together */
  hoverId: string | null;
  setHover: (id: string | null) => void;
  /** re-score the selected route leaving at `t`, and move the clock there */
  goAt: (t: number) => void;
  walkProgress: MotionValue<number>;
  /** metres along the selected route being inspected via the chart scrubber (−1 = none) */
  probe: MotionValue<number>;
  playing: boolean;
  play: () => void;
  stop: () => void;
  reverse: () => void;
  /** preview playback speed multiplier */
  speed: number;
  setSpeed: (s: number) => void;
  favorites: Favorite[];
  /** walks everyone sees, shipped with the app */
  recommended: Favorite[];
  /** the saved walk this route is, if any */
  favoriteOf: (r: Route) => Favorite | null;
  saveFavorite: (r: Route, name: string) => void;
  removeFavorite: (id: string) => void;
}

const Ctx = createContext<WalksCtx | null>(null);
export const DURATIONS = [15, 30, 45];

export function WalksProvider({ children }: { children: ReactNode }) {
  const { timeOfDay, sun } = useTime();
  const { exposure, requestRoutes, requestMatch, requestRescore } = useData();
  const start = useMotionValue<[number, number]>(CITY.center);
  const [mode, setModeState] = useState<WalkMode>("loops");
  const [stroke, setStrokeState] = useState<[number, number][] | null>(null);
  const [pen, setPen] = useState(true);
  const [matchFailed, setMatchFailed] = useState(false);
  // Finishing a line hands the map back for panning; clearing it picks the pen back up.
  const tolerance = useRef(20);
  const pins = useRef<number[]>([]);
  const strokeRef = useRef<[number, number][] | null>(null);
  strokeRef.current = stroke;
  const setStroke = useCallback((s: [number, number][] | null, tol?: number) => {
    if (tol) tolerance.current = tol;
    pins.current = [];
    setStrokeState(s);
    setPen(!s);
    setMatchFailed(false);
  }, []);
  const [favorites, setFavorites] = useState<Favorite[]>(loadFavorites);
  const storeFavorites = useCallback((f: Favorite[]) => {
    setFavorites(f);
    try { localStorage.setItem(FAV_KEY, JSON.stringify(f)); } catch { /* private mode: keep in memory */ }
  }, []);
  const [recommended, setRecommended] = useState<Favorite[]>([]);
  useEffect(() => {
    fetch(`${import.meta.env.BASE_URL}data/recommended.json`)
      .then((r) => r.json())
      .then((d: { walks: Favorite[] }) => setRecommended(d.walks))
      .catch(() => {});
  }, []);
  const recommendedRef = useRef(recommended);
  recommendedRef.current = recommended;
  const favoritesRef = useRef(favorites);
  favoritesRef.current = favorites;
  const favoriteOf = useCallback(
    (r: Route) => favorites.find((f) => f.id === r.id || sameCoords(f.coords, r.coords)) ?? null,
    [favorites],
  );
  const saveFavorite = useCallback(
    (r: Route, name: string) => {
      const coords = r.coords.map(([x, y]) => [+x.toFixed(6), +y.toFixed(6)] as [number, number]);
      const f = { id: `fav-${Date.now().toString(36)}`, name: name.trim() || r.title, coords };
      storeFavorites([...favoritesRef.current, f]);
    },
    [storeFavorites],
  );
  const removeFavorite = useCallback(
    (id: string) => storeFavorites(favoritesRef.current.filter((f) => f.id !== id)),
    [storeFavorites],
  );
  const [minutes, setMinutes] = useState(30);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Route | null>(null);
  const [hoverId, setHover] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const selectedRef = useRef<Route | null>(null);
  const playToken = useRef(0);
  const requestSeq = useRef(0);
  const probe = useMotionValue(-1);

  const walkProgress = useTransform(() => {
    const r = selectedRef.current;
    const t = timeOfDay.get();
    return r ? (t - r.depart) / r.minutes : -1;
  });

  const stop = useCallback(() => {
    playToken.current++;
    timeOfDay.stop();
    setPlaying(false);
  }, [timeOfDay]);

  const select = useCallback(
    (r: Route | null) => {
      // closing, or switching straight to another loop, ends any preview in progress
      if (!r || (selectedRef.current && r.id !== selectedRef.current.id)) stop();
      selectedRef.current = r;
      setSelected(r);
    },
    [stop],
  );

  // Walks you've turned around stay turned around: re-planning (new time, new day) or
  // re-matching a drawn line hands back the planner's direction, so flip those again.
  const dirRef = useRef(new Map<string, string>());
  const orient = useCallback(
    (rs: Route[], depart: number) =>
      Promise.all(
        rs.map(async (r) => {
          const want = dirRef.current.get(edgeSig(r));
          if (!want || want === dirOf(r)) return r;
          return (await requestRescore({ id: r.id, title: r.title, edges: [...r.edges].reverse(), nodes: [...r.nodes].reverse(), depart })) ?? r;
        }),
      ),
    [requestRescore],
  );

  const refresh = useCallback(async () => {
    if (!exposure.get()) return;
    const seq = ++requestSeq.current;
    const depart = Math.round(timeOfDay.get());
    if (mode === "loops") {
      if (selectedRef.current) return; // don't swap loops out from under an open detail
      setLoading(true);
      const rs = await orient(await requestRoutes({ start: start.get(), depart, minutes }), depart);
      if (seq !== requestSeq.current) return;
      // A re-plan (new time, "Best", "Now") often finds the very same loops. Keep their identity
      // (id, and the old object when nothing changed) so cards, the map lines and thumbnails see
      // "same route" instead of morphing a loop into an identical copy of itself.
      setRoutes((prev) =>
        rs.map((r) => {
          const same = prev.find((p) => sameEdges(p.edges, r.edges));
          return same ? { ...r, id: same.id, coords: same.coords } : r;
        }),
      );
      setLoading(false);
      return;
    }
    if (mode === "saved") {
      if (selectedRef.current) return;
      // recommended first, then yours
      const favs = [...recommendedRef.current, ...favoritesRef.current];
      if (!favs.length) { setRoutes([]); setLoading(false); return; }
      setLoading(true);
      const matched = await Promise.all(
        favs.map((f) => requestMatch({ id: f.id, stroke: f.coords, tolerance: 10, depart }).then((r) => r && { ...r, title: f.name })),
      );
      if (seq !== requestSeq.current) return;
      const rs = await orient(matched.filter((r): r is Route => !!r), depart);
      if (seq !== requestSeq.current) return;
      setRoutes((prev) =>
        rs.map((r) => {
          const same = prev.find((p) => p.id === r.id && sameEdges(p.edges, r.edges));
          return same ? { ...r, coords: same.coords } : r;
        }),
      );
      setLoading(false);
      return;
    }
    if (!stroke) {
      setRoutes([]);
      select(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    // stable id: the open detail updates in place when re-scored for a new time
    const m = await requestMatch({ id: "drawn", stroke, tolerance: tolerance.current, pins: pins.current, depart });
    const r = m && (await orient([m], depart))[0];
    if (seq !== requestSeq.current) return;
    setLoading(false);
    if (!r) {
      // Nothing usable: drop the line and hand the pen straight back for another go.
      setStrokeState(null);
      setPen(true);
      setMatchFailed(true);
      setRoutes([]);
      select(null);
      return;
    }
    setRoutes(r ? [r] : []);
    select(r);
    if (r) start.set(r.coords[0]); // the walk starts where you started drawing
  }, [exposure, timeOfDay, mode, requestRoutes, start, minutes, stroke, requestMatch, select, favorites, recommended, orient]);

  // Recompute when inputs change, data lands, or the clock *settles* (debounced) — never
  // mid-scrub, never mid-preview.
  useEffect(() => {
    refresh();
    let timer = 0;
    const settle = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (playToken.current && playingRef.current) return;
        refresh();
      }, 450);
    };
    const subs = [
      timeOfDay.on("change", settle),
      start.on("change", () => mode === "loops" && settle()),
      exposure.on("change", () => refresh()),
    ];
    return () => {
      clearTimeout(timer);
      subs.forEach((u) => u());
    };
  }, [refresh, timeOfDay, start, exposure, mode]);

  const playingRef = useRef(playing);
  playingRef.current = playing;

  const setMode = useCallback(
    (m: WalkMode) => {
      stop();
      select(null);
      setRoutes([]);
      setStroke(null);
      setModeState(m);
    },
    [stop, select, setStroke],
  );

  const adjust = useCallback((grab: [number, number], drop: [number, number]) => {
    const s = strokeRef.current;
    if (!s) return;
    const next = deformStroke(s, grab, drop);
    pins.current = [...new Set([...pins.current, next.pin])];
    setStrokeState(next.stroke); // keeps the pen down-state as is (panning) and re-matches
  }, []);

  // Tapping the map in loops mode just closes an open walk; the start moves by dragging its pin.
  const tap = useCallback(() => {
    if (mode !== "draw") select(null);
  }, [mode, select]);
  const moveStart = useCallback(
    (p: [number, number]) => {
      select(null);
      start.set(p);
    },
    [select, start],
  );

  const goAt = useCallback(
    async (t: number) => {
      const r = selectedRef.current;
      if (!r) return;
      stop();
      const next = await requestRescore({ id: r.id, title: r.title, edges: r.edges, nodes: r.nodes, depart: t });
      if (!next) return;
      setRoutes((rs) => rs.map((x) => (x.id === next.id ? next : x)));
      select(next);
      animate(timeOfDay, t, { type: "spring", stiffness: 160, damping: 26 });
    },
    [requestRescore, select, stop, timeOfDay],
  );

  /** Walk the selected route the other way round (re-scored: you meet each stretch at a different time). */
  const reverse = useCallback(async () => {
    const r = selectedRef.current;
    if (!r) return;
    stop();
    const next = await requestRescore({ id: r.id, title: r.title, edges: [...r.edges].reverse(), nodes: [...r.nodes].reverse(), depart: r.depart });
    if (!next) return;
    dirRef.current.set(edgeSig(next), dirOf(next));
    setRoutes((rs) => rs.map((x) => (x.id === next.id ? next : x)));
    select(next);
    if (mode === "draw") start.set(next.coords[0]);
  }, [requestRescore, select, stop, mode, start]);

  const [speed, setSpeedState] = useState(1);
  const speedRef = useRef(1);
  const play = useCallback(() => {
    const r = selectedRef.current;
    if (!r) return;
    const token = ++playToken.current;
    setPlaying(true);
    const end = Math.min(r.depart + r.minutes, sun.sunset + 60);
    const run = () => {
      if (token !== playToken.current) return;
      // base length for the whole walk at 1×, scaled to what's left (so a speed change mid-walk
      // carries on from where the dog is)
      const full = Math.min(Math.max(r.minutes / 3.5, 6), 13) / speedRef.current;
      const left = (end - timeOfDay.get()) / Math.max(end - r.depart, 1);
      animate(timeOfDay, end, {
        duration: full * Math.min(Math.max(left, 0.02), 1),
        ease: "linear",
        onComplete: () => token === playToken.current && setPlaying(false),
        onStop: () => token === playToken.current && setPlaying(false),
      });
    };
    const t = timeOfDay.get();
    if (Math.abs(t - r.depart) > 0.5 && t < end - 0.5 && t > r.depart) run();
    else
      animate(timeOfDay, r.depart, {
        type: "spring",
        stiffness: 200,
        damping: 30,
        onComplete: run,
        onStop: () => token === playToken.current && setPlaying(false),
      });
  }, [sun.sunset, timeOfDay]);
  const setSpeed = useCallback(
    (s: number) => {
      speedRef.current = s;
      setSpeedState(s);
      if (playingRef.current) play(); // re-time the rest of the walk at the new speed
    },
    [play],
  );

  const value = useMemo(
    () => ({
      mode, setMode, start, stroke, setStroke, adjust, pen, setPen, matchFailed, tap, moveStart, minutes, setMinutes, routes, loading, selected, select, hoverId, setHover, goAt,
      walkProgress, probe, playing, play, stop, reverse, speed, setSpeed, favorites, recommended, favoriteOf, saveFavorite, removeFavorite}),
    [mode, setMode, start, stroke, setStroke, adjust, pen, matchFailed, tap, moveStart, minutes, routes, loading, selected, select, hoverId, goAt, walkProgress, probe, playing, play, stop, reverse, speed, setSpeed, favorites, recommended, favoriteOf, saveFavorite, removeFavorite],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWalks() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWalks outside WalksProvider");
  return v;
}

const sameEdges = (a: number[], b: number[]) => a.length === b.length && a.every((e, i) => e === b[i]);

const sameCoords = (a: [number, number][], b: [number, number][]) =>
  a.length === b.length && a.every((p, i) => Math.abs(p[0] - b[i][0]) < 1e-5 && Math.abs(p[1] - b[i][1]) < 1e-5);

/** the set of streets a walk uses, whichever way round */
const edgeSig = (r: Route) => [...r.edges].sort((a, b) => a - b).join(",");
/** which way round: the first step */
const dirOf = (r: Route) => `${r.nodes[0]}>${r.nodes[1]}`;
