import { useEffect, useMemo, useRef, useState } from "react";
import {
  AnimatePresence,
  animate,
  motion,
  useMotionTemplate,
  useTransform,
  useVelocity,
  useMotionValueEvent,
  type AnimationPlaybackControls,
} from "motion/react";
import { formatMinutes, sunDay } from "../lib/time";
import { velocityOf } from "../lib/motion";
import {
  addDays,
  dayKey,
  nowMinutes,
  sameDay,
  useTime,
  type Day,
} from "../state/time";
import { TimeRoller } from "./Roller";
import { useData } from "../state/data";
import { bestWindows, seriesAt, type Window } from "../lib/exposure";
import { verdict } from "../lib/verdict";
import { comfortSeries } from "../lib/exposure";
import { useSunShadow } from "../hooks/useSunLight";
import { SIDE_QUERY, useMediaQuery } from "./Sheet";

const W = 360;
const PAD_X = 22;
// Full dial (side panel) vs. the flatter one on phones, where the sheet has to leave the
// map visible: same width, ~30% less height.
const GEOM = {
  full: { H: 118, BASE_Y: 98, ARC_H: 72 }, // BASE_Y = horizon line, ARC_H = room for the arc
  compact: { H: 84, BASE_Y: 66, ARC_H: 46 },
};
const SNAP = 15; // minutes
const MAGNET = 35; // minutes — how close a flick must land to a best window to be pulled in

/**
 * Drag the sun along today's real solar path. The arc's shape is computed from SunCalc
 * for this date and city, so in November it's low and short; in June it's tall and wide.
 *
 * Release behaviour is inertial: the sun coasts with your flick velocity and settles on
 * a 15-minute mark (Motion `inertia` + `modifyTarget`). Every input — tap, drag, flick,
 * keyboard, "Now" — animates the same MotionValue, so they interrupt each other cleanly
 * and velocity is preserved across hand-offs.
 */
export function SunDial() {
  const { timeOfDay, sun, isToday, today, setDay } = useTime();
  const { H, BASE_Y, ARC_H } =
    GEOM[useMediaQuery(SIDE_QUERY) ? "full" : "compact"];
  const svgRef = useRef<SVGSVGElement>(null);
  const controls = useRef<AnimationPlaybackControls | null>(null);

  const span = sun.sunset - sun.sunrise;
  // Fit today's arc with headroom; floor at 30° so a winter sun still reads as low.
  const altScale =
    ARC_H / Math.max(sun.maxAltitude * 1.1, 30 * (Math.PI / 180));
  const xOf = (t: number) =>
    PAD_X + ((t - sun.sunrise) / span) * (W - PAD_X * 2);
  const yOfAlt = (a: number) => BASE_Y - Math.max(a, 0) * altScale;
  const tOfX = (x: number) =>
    sun.sunrise + ((x - PAD_X) / (W - PAD_X * 2)) * span;

  const altitudeAt = useMemo(() => {
    const s = sun.samples;
    return (t: number) => {
      const step = s.length > 1 ? s[1].t - s[0].t : 1;
      const i = Math.max(
        0,
        Math.min(s.length - 2, Math.floor((t - s[0].t) / step)),
      );
      const a = s[i],
        b = s[i + 1] ?? a;
      const k = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);
      return (
        a.altitude + (b.altitude - a.altitude) * Math.min(Math.max(k, 0), 1)
      );
    };
  }, [sun]);

  // A fixed number of points, so a different day's arc has the same shape of path data and the
  // arc can morph between days instead of jumping.
  const pathD = useMemo(
    () =>
      Array.from({ length: 64 }, (_, i) => sun.sunrise + (span * i) / 63)
        .map(
          (t, i) =>
            `${i ? "L" : "M"}${xOf(t).toFixed(1)},${yOfAlt(altitudeAt(t)).toFixed(1)}`,
        )
        .join(" "),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sun],
  );

  const segmentD = (from: number, to: number) => {
    const pts = sun.samples.filter((p) => p.t >= from && p.t <= to);
    return pts
      .map(
        (p, i) =>
          `${i ? "L" : "M"}${xOf(p.t).toFixed(1)},${yOfAlt(p.altitude).toFixed(1)}`,
      )
      .join(" ");
  };

  // ── Derived motion values (no React state anywhere below) ──
  const sunX = useTransform(timeOfDay, xOf);
  const sunY = useTransform(timeOfDay, (t) => yOfAlt(altitudeAt(t)));
  const velocity = useVelocity(timeOfDay);
  // The sun glyph stretches along its direction of travel when flicked.
  const stretch = useTransform(
    velocity,
    (v) => 1 + Math.min(Math.abs(v) / 900, 0.7),
  );
  const squash = useTransform(stretch, (s) => 1 / Math.sqrt(s));
  const glowR = useTransform(sunY, [BASE_Y, BASE_Y - ARC_H * 0.5], [10, 18]);
  const travelled = useTransform(sunX, (x) => Math.max(0, x - PAD_X + 1));
  const label = useTransform(timeOfDay, formatMinutes);
  const ariaText = useMotionTemplate`${label}`;
  const nowShadow = useSunShadow(4);

  // ── Data-driven parts: best windows + verdict ──
  const { exposure, weather, progress } = useData();
  const [windows, setWindows] = useState<Window[]>([]);
  const windowsRef = useRef<Window[]>([]);
  const applyExposure = () => {
    const e = exposure.get(),
      w = weather.get();
    // Same rule as the route planner, for any breed: pavement closest to ~60 °F.
    const next =
      e && w ? bestWindows(e, comfortSeries(e), sun.sunrise, sun.sunset) : [];
    windowsRef.current = next;
    setWindows(next); // renders when data lands — never during scrubbing
  };
  useMotionValueEvent(exposure, "change", applyExposure);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(applyExposure, []);

  const verdictState = useTransform(() => {
    const e = exposure.get();
    if (!e)
      return { text: "Modeling sidewalk temperatures…", color: "#b8bdc9" };
    const t = timeOfDay.get();
    return verdict(
      seriesAt(e, e.meanSun, t),
      seriesAt(e, e.meanShade, t),
      seriesAt(e, e.shadeFraction, t),
    );
  });
  const verdictText = useTransform(verdictState, (v) => v.text);
  const verdictColor = useTransform(verdictState, (v) => v.color);
  const progressOpacity = useTransform(progress, [0, 0.98, 1], [1, 1, 0]);
  const bestWindow = windows.reduce<Window | null>(
    (a, w) => (!a || w.end - w.start > a.end - a.start ? w : a),
    null,
  );

  // Keep ARIA in sync without re-rendering.
  useEffect(
    () =>
      ariaText.on("change", (v) => {
        svgRef.current?.setAttribute("aria-valuetext", v);
        svgRef.current?.setAttribute(
          "aria-valuenow",
          String(Math.round(timeOfDay.get())),
        );
      }),
    [ariaText, timeOfDay],
  );

  const clamp = (t: number) => Math.min(Math.max(t, sun.sunrise), sun.sunset);
  const snap = (t: number) => clamp(Math.round(t / SNAP) * SNAP);

  /**
   * Inertia `modifyTarget`: where a flick would naturally come to rest, nudged into the
   * nearest best-walking window if it lands just outside one. Motion recomputes the
   * deceleration curve so the sun glides *into* the window rather than snapping after.
   */
  const magnetic = (target: number) => {
    const t = snap(target);
    let best: number | null = null;
    let bestDist = MAGNET;
    for (const w of windowsRef.current) {
      if (t >= w.start && t <= w.end) return t;
      const toStart = Math.abs(t - w.start);
      const toEnd = Math.abs(t - w.end);
      if (toStart < bestDist) {
        bestDist = toStart;
        best = Math.ceil(w.start / SNAP) * SNAP;
      }
      if (toEnd < bestDist) {
        bestDist = toEnd;
        best = Math.floor(w.end / SNAP) * SNAP;
      }
    }
    return best ?? t;
  };

  const springTo = (t: number) => {
    controls.current?.stop();
    controls.current = animate(timeOfDay, clamp(t), {
      type: "spring",
      stiffness: 260,
      damping: 32,
      velocity: velocityOf(timeOfDay), // hand-off keeps momentum
    });
  };

  // ── Pointer handling ──
  const drag = useRef<{ moved: boolean; startX: number } | null>(null);

  const pointerToT = (clientX: number) => {
    const r = svgRef.current!.getBoundingClientRect();
    return tOfX(((clientX - r.left) / r.width) * W);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    controls.current?.stop();
    drag.current = { moved: false, startX: e.clientX };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag.current) return;
    if (!drag.current.moved && Math.abs(e.clientX - drag.current.startX) < 3)
      return;
    drag.current.moved = true;
    // Chase the finger with a very stiff spring rather than setting the value directly:
    // the sun glides onto the finger instead of teleporting, still tracks ~1:1, and the
    // MotionValue accumulates a smooth velocity for the inertial release.
    controls.current?.stop();
    controls.current = animate(timeOfDay, clamp(pointerToT(e.clientX)), {
      type: "spring",
      stiffness: 1400,
      damping: 80,
      velocity: velocityOf(timeOfDay),
    });
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (!d.moved) {
      springTo(snap(pointerToT(e.clientX))); // tap: glide there
      return;
    }
    controls.current = animate(timeOfDay, timeOfDay.get(), {
      type: "inertia",
      velocity: velocityOf(timeOfDay),
      power: 0.12,
      timeConstant: 220,
      restDelta: 0.5,
      modifyTarget: magnetic,
      min: sun.sunrise,
      max: sun.sunset,
      bounceStiffness: 400,
      bounceDamping: 32,
    });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const cur = snap(timeOfDay.get());
    const map: Record<string, number> = {
      ArrowRight: cur + SNAP,
      ArrowUp: cur + SNAP,
      ArrowLeft: cur - SNAP,
      ArrowDown: cur - SNAP,
      PageUp: cur + 60,
      PageDown: cur - 60,
      Home: sun.sunrise,
      End: sun.sunset,
    };
    if (e.key in map) {
      e.preventDefault();
      springTo(map[e.key]);
    }
  };

  return (
    <div className="dial">
      <DayStrip />
      <div className="dial-head">
        <TimeRoller minutes={timeOfDay} className="dial-time" />
        <span className="dial-actions">
          <AnimatePresence>
            {bestWindow && (
              <motion.button
                key="best"
                className="dial-best"
                initial={{ opacity: 0, scale: 0.8, filter: "blur(4px)" }}
                animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
                transition={{
                  type: "spring",
                  stiffness: 380,
                  damping: 26,
                  delay: 0.5,
                }}
                whileTap={{ scale: 0.94 }}
                onClick={() =>
                  springTo(Math.round(bestWindow.peak / SNAP) * SNAP)
                }
              >
                Best {formatMinutes(bestWindow.start).replace(/ (am|pm)$/, "")}–
                {formatMinutes(bestWindow.end)}
              </motion.button>
            )}
          </AnimatePresence>
          <motion.button
            className="dial-now"
            style={{ boxShadow: nowShadow }}
            whileTap={{ scale: 0.94 }}
            onClick={() => {
              if (!isToday) setDay(today);
              springTo(nowMinutes(sunDay(today)));
            }}
          >
            Now
          </motion.button>
        </span>
      </div>
      <p className="verdict">
        <motion.i
          className="verdict-dot"
          style={{ background: verdictColor }}
        />
        <motion.span>{verdictText}</motion.span>
      </p>
      <motion.div
        className="progress"
        style={{ scaleX: progress, opacity: progressOpacity }}
      />

      <svg
        ref={svgRef}
        className="dial-svg"
        viewBox={`0 0 ${W} ${H}`}
        role="slider"
        tabIndex={0}
        aria-label="Time of day"
        aria-valuemin={Math.round(sun.sunrise)}
        aria-valuemax={Math.round(sun.sunset)}
        aria-valuenow={Math.round(timeOfDay.get())}
        aria-valuetext={formatMinutes(timeOfDay.get())}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onKeyDown={onKeyDown}
      >
        <defs>
          <radialGradient id="sunGlow">
            <stop offset="0%" stopColor="#ffd36b" stopOpacity="0.9" />
            <stop offset="100%" stopColor="#ffb02e" stopOpacity="0" />
          </radialGradient>
          <clipPath id="travelled">
            <motion.rect x={PAD_X - 1} y={0} height={H} width={travelled} />
          </clipPath>
        </defs>

        <line
          x1={PAD_X - 10}
          x2={W - PAD_X + 10}
          y1={BASE_Y}
          y2={BASE_Y}
          className="dial-horizon"
        />
        <line
          x1={xOf(sun.solarNoon)}
          x2={xOf(sun.solarNoon)}
          y1={BASE_Y}
          y2={BASE_Y + 6}
          className="dial-tick"
        />

        {windows.map((w) => (
          <motion.path
            key={`${w.start}-${w.end}`}
            d={segmentD(w.start, w.end)}
            className="dial-window"
            initial={{ pathLength: 0, opacity: 0 }}
            animate={{ pathLength: 1, opacity: 1 }}
            transition={{
              pathLength: { duration: 0.9, ease: [0.22, 1, 0.36, 1] },
              opacity: { duration: 0.2 },
            }}
          />
        ))}
        <motion.path
          initial={false}
          animate={{ d: pathD }}
          transition={ARC_MORPH}
          className="dial-path"
        />
        <motion.path
          initial={false}
          animate={{ d: pathD }}
          transition={ARC_MORPH}
          className="dial-path-lit"
          clipPath="url(#travelled)"
        />

        <motion.g style={{ x: sunX, y: sunY }}>
          <motion.circle r={glowR} fill="url(#sunGlow)" />
          <motion.ellipse
            rx={8}
            ry={8}
            className="dial-sun"
            style={{ scaleX: stretch, scaleY: squash }}
          />
        </motion.g>

        <text x={PAD_X} y={H - 4} className="dial-label" textAnchor="start">
          {formatMinutes(sun.sunrise)}
        </text>
        <text
          x={xOf(sun.solarNoon)}
          y={H - 4}
          className="dial-label"
          textAnchor="middle"
        >
          noon {formatMinutes(sun.solarNoon)}
        </text>
        <text x={W - PAD_X} y={H - 4} className="dial-label" textAnchor="end">
          {formatMinutes(sun.sunset)}
        </text>
      </svg>
    </div>
  );
}

const ARC_MORPH = { type: "spring", stiffness: 170, damping: 24 } as const;

/**
 * Which day you're planning for: today or the next few. Changing day redraws
 * the sun arc (it morphs), the leaf cover, and that day's forecast — the map keeps showing the
 * old day until the new one is computed.
 */
function DayStrip() {
  const { day, today, setDay } = useTime();
  const { weather } = useData();
  const [estimate, setEstimate] = useState(
    () => weather.get()?.source === "estimate",
  );
  useMotionValueEvent(weather, "change", (w) =>
    setEstimate(w?.source === "estimate"),
  );
  const strip = useRef<HTMLDivElement>(null);
  // keep the picked day in view (horizontal only — never scroll the sheet)
  useEffect(() => {
    const s = strip.current,
      on = s?.querySelector<HTMLElement>(".chip.on");
    if (!s || !on) return;
    const left = on.offsetLeft,
      right = left + on.offsetWidth; // (the strip is the offsetParent)
    if (left < s.scrollLeft) s.scrollTo({ left: left - 8, behavior: "smooth" });
    else if (right > s.scrollLeft + s.clientWidth)
      s.scrollTo({ left: right - s.clientWidth + 8, behavior: "smooth" });
  }, [day]);
  // the next few days: as far as a forecast is worth planning around
  const days = Array.from({ length: 5 }, (_, i) => addDays(today, i));
  const label = (d: Day, i: number) =>
    i === 0
      ? "Today"
      : i === 1
        ? "Tmrw"
        : new Date(Date.UTC(d.y, d.m - 1, d.d)).toLocaleDateString("en-US", {
            weekday: "short",
            timeZone: "UTC",
          });
  return (
    <div className="day-strip-wrap">
      <div
        ref={strip}
        className="chips day-strip"
        role="radiogroup"
        aria-label="Day"
      >
        {days.map((d, i) => {
          const on = sameDay(d, day);
          return (
            <button
              key={dayKey(d)}
              role="radio"
              aria-checked={on}
              className={`chip ${on ? "on" : ""}`}
              onClick={() => setDay(d)}
            >
              {on && (
                <motion.span
                  layoutId="pill-day"
                  className="chip-pill"
                  transition={{ type: "spring", stiffness: 420, damping: 38 }}
                />
              )}
              <span className="chip-label">{label(d, i)}</span>
            </button>
          );
        })}
      </div>
      <AnimatePresence initial={false}>
        {estimate && (
          <motion.p
            className="day-note"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
          >
            Forecast unavailable: using typical weather for the month
          </motion.p>
        )}
      </AnimatePresence>
    </div>
  );
}
