import { motion, useTransform, type MotionValue } from "motion/react";
import type { ReactNode } from "react";
import { useTime } from "../state/time";
import { useData } from "../state/data";
import { seriesAt } from "../lib/exposure";
import { weatherAt } from "../lib/weather";
import { tempColor } from "../lib/colors";
import { DurationRoller, NumberRoller } from "./Roller";
import { DEG, toDisplay } from "../lib/units";

/**
 * Live readouts that roll as you scrub. Every value is a pure function of (timeOfDay, data)
 * via auto-tracking useTransform — no React state, no re-renders, even when data arrives.
 */
export function SunStats() {
  const { timeOfDay, sun } = useTime();
  const { exposure, weather } = useData();

  const air = useTransform(() => {
    const w = weather.get();
    return w ? weatherAt(w, timeOfDay.get()).air : 0;
  });
  const sunny = useTransform(() => {
    const e = exposure.get();
    if (!e) return 0;
    const t = timeOfDay.get();
    const v = seriesAt(e, e.meanSun, t);
    // Nothing in sun (dusk): "sunny pavement" is just pavement.
    return Number.isFinite(v) ? v : seriesAt(e, e.meanShade, t);
  });
  const shaded = useTransform(() => {
    const e = exposure.get();
    return e ? seriesAt(e, e.meanShade, timeOfDay.get()) : 0;
  });
  const sunnyColor = useTransform(sunny, tempColor);
  const shadedColor = useTransform(shaded, tempColor);
  // Model values are °C; rollers show display units (Fahrenheit by default).
  const sunnyD = useTransform(sunny, toDisplay);
  const shadedD = useTransform(shaded, toDisplay);
  const airD = useTransform(air, toDisplay);
  const ready = useTransform((): number => (exposure.get() ? 1 : 0.35));
  const daylightLeft = useTransform(timeOfDay, (t) => Math.max(0, sun.sunset - t));

  return (
    <dl className="stats">
      {/* one "Pavement" group: sun and shade side by side read as the comparison they are */}
      <Stat label="Sidewalk" opacity={ready} className="stat-pavement">
        <span className="pave">
          <motion.i className="swatch" style={{ background: sunnyColor }} />
          <NumberRoller value={sunnyD} digits={3} signed suffix={DEG} />
          <small>sun</small>
        </span>
        <span className="pave">
          <motion.i className="swatch" style={{ background: shadedColor }} />
          <NumberRoller value={shadedD} digits={3} signed suffix={DEG} />
          <small>shade</small>
        </span>
      </Stat>
      <Stat label="Air">
        <NumberRoller value={airD} digits={3} signed suffix={DEG} />
      </Stat>
      <Stat label="Daylight">
        <DurationRoller minutes={daylightLeft} />
      </Stat>
    </dl>
  );
}

function Stat({
  label,
  color,
  opacity,
  className,
  children,
}: {
  label: string;
  color?: MotionValue<string>;
  opacity?: MotionValue<number>;
  className?: string;
  children: ReactNode;
}) {
  return (
    <motion.div style={{ opacity }} className={className}>
      <dt>
        {color && <motion.i className="swatch" style={{ background: color }} />}
        {label}
      </dt>
      <dd>{children}</dd>
    </motion.div>
  );
}
