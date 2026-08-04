import * as SunCalc from "suncalc";

export const CITY = {
  name: "North Loop, Minneapolis",
  center: [-93.2745, 44.9878] as [number, number],
  lat: 44.9878,
  lng: -93.2745,
  timeZone: "America/Chicago",
};

/** UTC offset (minutes) of the city's time zone on a given instant, e.g. -360 for CST. */
// Building an Intl formatter is expensive (it was a visible slice of load time); make each once.
const fmtCache = new Map<string, Intl.DateTimeFormat>();
const fmt = (locale: string, opts: Intl.DateTimeFormatOptions) => {
  const key = locale + JSON.stringify(opts);
  let f = fmtCache.get(key);
  if (!f) fmtCache.set(key, (f = new Intl.DateTimeFormat(locale, opts)));
  return f;
};

function tzOffsetMinutes(at: Date, timeZone: string): number {
  const part = fmt("en-US", { timeZone, timeZoneName: "shortOffset" })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName")!.value; // "GMT-6"
  const m = part.match(/GMT([+-]\d+)(?::(\d+))?/);
  if (!m) return 0;
  const sign = m[1].startsWith("-") ? -1 : 1;
  return parseInt(m[1], 10) * 60 + sign * parseInt(m[2] ?? "0", 10);
}

/** The city's calendar date today, as y/m/d. */
export function cityToday(now = new Date()) {
  const [y, m, d] = fmt("en-CA", { timeZone: CITY.timeZone })
    .format(now)
    .split("-")
    .map(Number);
  return { y, m, d };
}

/** Minutes-since-local-midnight → absolute Date, for the given local calendar day. */
export function localMinutesToDate(day: { y: number; m: number; d: number }, minutes: number): Date {
  const naiveUtc = Date.UTC(day.y, day.m - 1, day.d) + minutes * 60_000;
  const offset = tzOffsetMinutes(new Date(naiveUtc), CITY.timeZone);
  return new Date(naiveUtc - offset * 60_000);
}

export function dateToLocalMinutes(date: Date): number {
  const offset = tzOffsetMinutes(date, CITY.timeZone);
  const local = new Date(date.getTime() + offset * 60_000);
  return local.getUTCHours() * 60 + local.getUTCMinutes() + local.getUTCSeconds() / 60;
}

export function formatMinutes(minutes: number): string {
  const total = Math.round(minutes);
  const h24 = Math.floor(total / 60) % 24;
  const mm = String(total % 60).padStart(2, "0");
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${mm} ${h24 < 12 ? "am" : "pm"}`;
}

export interface SunState {
  /** radians above horizon */
  altitude: number;
  /** radians, compass bearing of the sun: 0 = north, π/2 = east (clockwise) */
  azimuth: number;
}

export function sunAt(date: Date): SunState {
  // suncalc v2 reports degrees, north-based clockwise azimuth.
  const { altitude, azimuth } = SunCalc.getPosition(date, CITY.lat, CITY.lng);
  const rad = Math.PI / 180;
  return { altitude: altitude * rad, azimuth: azimuth * rad };
}

export interface SunDay {
  day: { y: number; m: number; d: number };
  sunrise: number; // local minutes
  sunset: number;
  solarNoon: number;
  /** altitude samples (radians) every `step` minutes from sunrise to sunset */
  samples: { t: number; altitude: number }[];
  maxAltitude: number;
}

export function sunDay(day = cityToday(), step = 5): SunDay {
  const noonish = localMinutesToDate(day, 12 * 60);
  const times = SunCalc.getTimes(noonish, CITY.lat, CITY.lng);
  const sunrise = dateToLocalMinutes(times.sunrise!);
  const sunset = dateToLocalMinutes(times.sunset!);
  const solarNoon = dateToLocalMinutes(times.solarNoon);
  const samples: SunDay["samples"] = [];
  for (let t = sunrise; t <= sunset + 0.001; t += step) {
    samples.push({ t, altitude: sunAt(localMinutesToDate(day, t)).altitude });
  }
  const maxAltitude = sunAt(times.solarNoon).altitude;
  return { day, sunrise, sunset, solarNoon, samples, maxAltitude };
}
