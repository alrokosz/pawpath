import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { animate, useMotionValue, useTransform, type MotionValue } from "motion/react";
import {
  cityToday,
  dateToLocalMinutes,
  localMinutesToDate,
  sunAt,
  sunDay,
  type SunDay,
  type SunState,
} from "../lib/time";

/**
 * The single source of truth for "what time is it in the app".
 * Every visual — map shadows, the dial, readouts — subscribes to this MotionValue
 * directly, so scrubbing updates the whole world without a single React re-render.
 */
interface TimeCtx {
  timeOfDay: MotionValue<number>; // minutes since local midnight
  sun: SunDay;
  /** the calendar day being looked at (the city's local date) */
  day: Day;
  isToday: boolean;
  today: Day;
  /** look at another day; the clock keeps its time of day, clamped into that day's daylight */
  setDay: (d: Day) => void;
  /** Sun position derived from timeOfDay — computed once per frame, shared by every consumer. */
  sunPos: MotionValue<SunState>;
  /** Map bearing in degrees (written by MapView), so screen-space light can follow map rotation. */
  mapBearing: MotionValue<number>;
}

export type Day = { y: number; m: number; d: number };
export const sameDay = (a: Day, b: Day) => a.y === b.y && a.m === b.m && a.d === b.d;
/** day + n calendar days */
export const addDays = (d: Day, n: number): Day => {
  const t = new Date(Date.UTC(d.y, d.m - 1, d.d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};
export const dayKey = (d: Day) => `${d.y}-${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}`;

const Ctx = createContext<TimeCtx | null>(null);

export function TimeProvider({ children }: { children: ReactNode }) {
  const [today] = useState(cityToday);
  const [day, setDayState] = useState<Day>(today);
  const sun = useMemo(() => sunDay(day), [day]);
  const [initial] = useState(() => {
    const now = dateToLocalMinutes(new Date());
    return now > sun.sunrise && now < sun.sunset ? now : sun.solarNoon;
  });
  const timeOfDay = useMotionValue(initial);
  const setDay = useCallback(
    (d: Day) => {
      setDayState(d);
      const s = sunDay(d);
      const t = timeOfDay.get();
      const clamped = Math.min(Math.max(t, s.sunrise + 1), s.sunset - 1);
      if (Math.abs(clamped - t) > 0.5) animate(timeOfDay, clamped, { type: "spring", stiffness: 160, damping: 26 });
    },
    [timeOfDay],
  );
  const sunPos = useTransform(timeOfDay, (t) => sunAt(localMinutesToDate(sun.day, t)));
  const mapBearing = useMotionValue(0);
  const value = useMemo(
    () => ({ timeOfDay, sun, sunPos, mapBearing, day, isToday: sameDay(day, today), today, setDay }),
    [timeOfDay, sun, sunPos, mapBearing, day, today, setDay],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTime() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useTime outside TimeProvider");
  return v;
}

export function nowMinutes(sun: SunDay) {
  const n = dateToLocalMinutes(new Date());
  return Math.min(Math.max(n, sun.sunrise), sun.sunset);
}
