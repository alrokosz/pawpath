import { CITY, type SunDay } from "./time";
import type { WeatherAt } from "./thermal";

/** Hourly weather for one local day, sampled at local minutes-since-midnight. */
export interface DayWeather {
  source: "open-meteo" | "estimate";
  /** local minutes for each sample of air/wind/cloud/snow (instantaneous values) */
  t: number[];
  air: number[];
  wind: number[];
  cloud: number[];
  snow: number[];
  /** local minutes for radiation samples — Open-Meteo radiation is the mean over the
   *  PRECEDING hour, so we centre each value 30 min earlier */
  tRad: number[];
  direct: number[];
  diffuse: number[];
}

function lerpSeries(ts: number[], vs: number[], t: number) {
  if (t <= ts[0]) return vs[0];
  for (let i = 1; i < ts.length; i++) {
    if (t <= ts[i]) {
      const k = (t - ts[i - 1]) / (ts[i] - ts[i - 1]);
      return vs[i - 1] + (vs[i] - vs[i - 1]) * k;
    }
  }
  return vs[vs.length - 1];
}

export function weatherAt(w: DayWeather, t: number): WeatherAt {
  return {
    air: lerpSeries(w.t, w.air, t),
    wind: lerpSeries(w.t, w.wind, t),
    cloud: lerpSeries(w.t, w.cloud, t),
    snow: lerpSeries(w.t, w.snow, t),
    direct: Math.max(0, lerpSeries(w.tRad, w.direct, t)),
    diffuse: Math.max(0, lerpSeries(w.tRad, w.diffuse, t)),
  };
}

export async function loadWeather(sun: SunDay): Promise<DayWeather> {
  const { y, m, d } = sun.day;
  const date = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const cacheKey = `pawpath:weather:${date}`;
  const cached = sessionStorage.getItem(cacheKey);
  if (cached) return JSON.parse(cached);

  try {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${CITY.lat}&longitude=${CITY.lng}` +
      `&hourly=temperature_2m,direct_radiation,diffuse_radiation,wind_speed_10m,cloud_cover,snow_depth` +
      `&timezone=${encodeURIComponent(CITY.timeZone)}&start_date=${date}&end_date=${date}&wind_speed_unit=ms`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(String(res.status));
    const h = (await res.json()).hourly;
    const t = (h.time as string[]).map((s) => {
      const [hh, mm] = s.slice(11).split(":").map(Number);
      return hh * 60 + mm;
    });
    const w: DayWeather = {
      source: "open-meteo",
      t,
      air: h.temperature_2m,
      wind: h.wind_speed_10m,
      cloud: (h.cloud_cover as number[]).map((c) => c / 100),
      snow: h.snow_depth,
      tRad: t.map((x) => x - 30),
      direct: h.direct_radiation,
      diffuse: h.diffuse_radiation,
    };
    sessionStorage.setItem(cacheKey, JSON.stringify(w));
    return w;
  } catch {
    return estimateWeather(sun);
  }
}

// Minneapolis monthly normal high / low air temperature, °C (NOAA 1991–2020, rounded).
const NORMALS: [number, number][] = [
  [-5, -14], [-2, -12], [5, -5], [14, 2], [21, 9], [26, 15],
  [29, 18], [27, 17], [22, 12], [14, 4], [5, -3], [-3, -11],
];

/** No forecast (offline, or a date too far out): a clear day at the month's normal temperatures. */
function estimateWeather(sun: SunDay): DayWeather {
  const t = Array.from({ length: 25 }, (_, i) => i * 60);
  const [hi, lo] = NORMALS[sun.day.m - 1];
  // warmest mid-afternoon, coldest around dawn
  const air = t.map((x) => (hi + lo) / 2 + ((hi - lo) / 2) * Math.sin(((x - 9 * 60) / (24 * 60)) * 2 * Math.PI));
  const alt = (x: number) => {
    const s = sun.samples;
    if (x < s[0].t || x > s[s.length - 1].t) return 0;
    return s[Math.min(s.length - 1, Math.round((x - s[0].t) / (s[1].t - s[0].t)))].altitude;
  };
  return {
    source: "estimate",
    t,
    air,
    wind: t.map(() => 2),
    cloud: t.map(() => 0.1),
    snow: t.map(() => 0),
    tRad: t,
    direct: t.map((x) => 900 * Math.max(0, Math.sin(alt(x))) * 0.85),
    diffuse: t.map((x) => 110 * Math.max(0, Math.sin(alt(x)))),
  };
}
