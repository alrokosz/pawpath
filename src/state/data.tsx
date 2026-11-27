import { createContext, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { useMotionValue, type MotionValue } from "motion/react";
import { CITY, localMinutesToDate, sunAt } from "../lib/time";
import { loadWeather, weatherAt, type DayWeather } from "../lib/weather";
import type { Building } from "../lib/shadows";
import { fromRows, transmittance, type Tree, type TreeRow } from "../lib/trees";
import type { Surface } from "../lib/thermal";
import type { ExposureInput, ExposureResult, WorkerRequest } from "../workers/exposure.worker";
import type { MatchRequest, RescoreRequest, Route, RouteRequest } from "../lib/routing";
import { dayKey, useTime } from "./time";

/**
 * Loads buildings, streets and today's weather, then runs the exposure worker.
 * Results are published as MotionValues rather than React state: consumers subscribe
 * imperatively (map layers) or via useTransform (readouts), so data arriving doesn't
 * re-render the tree either.
 */
interface DataCtx {
  buildings: MotionValue<Building[] | null>;
  trees: MotionValue<Tree[] | null>;
  weather: MotionValue<DayWeather | null>;
  exposure: MotionValue<ExposureResult | null>;
  /** 0..1 worker progress */
  progress: MotionValue<number>;
  /** Ask the worker for loop walks (resolves to [] until exposure is ready). */
  requestRoutes: (req: RouteRequest) => Promise<Route[]>;
  /** Hand-drawn stroke → street-matched route. */
  requestMatch: (req: MatchRequest) => Promise<Route | null>;
  /** Same geometry, different departure time. */
  requestRescore: (req: RescoreRequest) => Promise<Route | null>;
}

const Ctx = createContext<DataCtx | null>(null);
const early =
  typeof window === "undefined"
    ? undefined
    : (window as unknown as { __pawpathData?: { streets: Promise<unknown>; buildings: Promise<unknown>; trees?: Promise<unknown> } }).__pawpathData;
const STEP_MIN = 5;

export function DataProvider({ children }: { children: ReactNode }) {
  const { sun } = useTime();
  const buildings = useMotionValue<Building[] | null>(null);
  const trees = useMotionValue<Tree[] | null>(null);
  const weather = useMotionValue<DayWeather | null>(null);
  const exposure = useMotionValue<ExposureResult | null>(null);
  const progress = useMotionValue(0);
  const workerRef = useRef<Worker | null>(null);
  const pending = useRef(new Map<number, (r: Route[]) => void>());
  const nextId = useRef(1);

  // Static data (buildings, streets, trees) loads once; the worker lives for the session.
  const statics = useRef<Promise<{ b: { buildings: Building[] }; s: { ways: unknown[] }; treeList: Tree[] }> | null>(null);
  const workerReady = useRef(false);
  useEffect(() => {
    const worker = new Worker(new URL("../workers/exposure.worker.ts", import.meta.url), { type: "module" });
    workerRef.current = worker;
    statics.current = Promise.all([
      // The production page's loader starts these right after the first paint, alongside the
      // app's JS (scripts/prerender.mjs); in dev, fetch them here.
      early?.buildings ?? fetch(`${import.meta.env.BASE_URL}data/north-loop-buildings.json`).then((r) => r.json()),
      early?.streets ?? fetch(`${import.meta.env.BASE_URL}data/north-loop-streets.json`).then((r) => r.json()),
      (early?.trees ?? fetch(`${import.meta.env.BASE_URL}data/north-loop-trees.json`).then((r) => r.json())) as Promise<{ trees: TreeRow[] }>,
    ]).then(([b, s, tr]) => {
      const treeList = fromRows(tr.trees);
      buildings.set(b.buildings);
      trees.set(treeList);
      return { b, s, treeList };
    });
    return () => {
      worker.terminate();
      workerRef.current = null;
    };
  }, [buildings, trees]);

  // Per day: weather + the exposure pass. Days already computed are cached, so going back to
  // one is instant. While a new day computes, the previous day's map stays up.
  const cache = useRef(new Map<string, { result: ExposureResult; weather: DayWeather }>());
  useEffect(() => {
    let cancelled = false;
    const key = dayKey(sun.day);
    const worker = workerRef.current!;
    worker.onmessage = (e) => {
      if (e.data.type === "progress") !cancelled && progress.set(e.data.value);
      if (e.data.type === "done") {
        const w = weatherFor.current.get(e.data.key);
        if (w) cache.current.set(e.data.key, { result: e.data.result, weather: w });
        if (e.data.key === dayKey(sunRef.current.day)) {
          workerReady.current = true;
          exposure.set(e.data.result);
        }
      }
      if (e.data.type === "routes") {
        pending.current.get(e.data.id)?.(e.data.routes);
        pending.current.delete(e.data.id);
      }
    };
    const hit = cache.current.get(key);
    if (hit) {
      worker.postMessage({ type: "use", key } satisfies WorkerRequest);
      weather.set(hit.weather);
      exposure.set(hit.result);
      return;
    }
    (async () => {
      const [{ b, s, treeList }, w] = await Promise.all([statics.current!, loadWeather(sun)]);
      if (cancelled) return;
      weatherFor.current.set(key, w);
      weather.set(w);
      progress.set(0);

      // Start before sunrise so the thermal lag has a cold-soaked night state to evolve from.
      const steps: number[] = [];
      for (let t = Math.floor(sun.sunrise / STEP_MIN) * STEP_MIN - 60; t <= sun.sunset + 90; t += STEP_MIN) steps.push(t);

      const input: ExposureInput = {
        center: CITY.center,
        buildings: b.buildings,
        trees: treeList,
        treeT: transmittance(localMinutesToDate(sun.day, 720)),
        ways: (s.ways as { surface: Surface; name: string | null; offStreet?: boolean; line: [number, number][] }[]).map(
          ({ surface, name, offStreet, line }) => ({ surface, name, offStreet: !!offStreet, line }),
        ),
        steps,
        sun: steps.map((t) => sunAt(localMinutesToDate(sun.day, t))),
        weather: steps.map((t) => weatherAt(w, t)),
      };
      worker.postMessage({ type: "compute", key, input } satisfies WorkerRequest);
    })();
    return () => {
      cancelled = true;
    };
  }, [sun, weather, exposure, progress]);
  const sunRef = useRef(sun);
  sunRef.current = sun;
  const weatherFor = useRef(new Map<string, DayWeather>());

  const ask = useCallback(
    (msg: (id: number) => WorkerRequest) => {
      const worker = workerRef.current;
      if (!worker || !workerReady.current) return Promise.resolve([] as Route[]);
      const id = nextId.current++;
      return new Promise<Route[]>((resolve) => {
        pending.current.set(id, resolve);
        worker.postMessage(msg(id));
      });
    },
    [exposure],
  );
  const requestRoutes = useCallback((req: RouteRequest) => ask((id) => ({ type: "routes", id, req })), [ask]);
  const requestMatch = useCallback(
    (req: MatchRequest) => ask((id) => ({ type: "match", id, req })).then((r) => r[0] ?? null),
    [ask],
  );
  const requestRescore = useCallback(
    (req: RescoreRequest) => ask((id) => ({ type: "rescore", id, req })).then((r) => r[0] ?? null),
    [ask],
  );

  // Dev-only hook for poking the pipeline from the console / automated checks.
  useEffect(() => {
    if (import.meta.env.DEV) (window as unknown as { __pawpath: unknown }).__pawpath = { requestRoutes, requestMatch, exposure };
  }, [requestRoutes, exposure]);

  const value = useMemo(
    () => ({ buildings, trees, weather, exposure, progress, requestRoutes, requestMatch, requestRescore }),
    [buildings, trees, weather, exposure, progress, requestRoutes, requestMatch, requestRescore],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useData() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useData outside DataProvider");
  return v;
}
