import { useId, useRef } from "react";
import {
  motion,
  useMotionValueEvent,
  useReducedMotion,
  useSpring,
  useTransform,
  useVelocity,
  type MotionValue,
} from "motion/react";

/*
 * Odometer-style rolling numbers that never re-render React.
 *
 * Each column is a vertical strip of cells translated by a continuous `pos` MotionValue.
 * Positions are derived with real odometer carry: the tens wheel only turns while the ones
 * wheel passes 9→0, so scrubbing backwards rolls every wheel backwards — direction-awareness
 * falls out of the maths instead of being bolted on with enter/exit animations
 * (AnimatePresence would need a React render per digit change and break the zero-commit scrub).
 */

const mod = (x: number, n: number) => ((x % n) + n) % n;

/** Continuous wheel position for decimal place `p` (0 = ones) of value `v`, with carry. */
export function placePos(v: number, p: number, base = 10) {
  const unit = 10 ** p;
  if (p === 0) return mod(v, base);
  const lower = mod(v, unit);
  return mod(Math.floor(v / unit), base) + Math.max(0, lower - (unit - 1));
}

const DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0"];

interface ColumnProps {
  pos: MotionValue<number>;
  /** Cells top→bottom. Repeat the first cell at the end so wrap-around rolls smoothly. */
  cells: string[];
  /** Optional 0–1 visibility (used to collapse leading zeros). */
  presence?: MotionValue<number>;
}

export function RollColumn({ pos, cells, presence, charW = 1 }: ColumnProps & { charW?: number }) {
  const filterId = `roll-blur-${useId().replace(/[^a-zA-Z0-9-]/g, "")}`;
  const blurRef = useRef<SVGFEGaussianBlurElement>(null);
  const stripRef = useRef<HTMLSpanElement>(null);

  const y = useTransform(pos, (p) => `${(-p / cells.length) * 100}%`);

  // Column width tracks the cells it's between, so "9" → "10" widens smoothly (cells are
  // measured in `ch`; with tabular figures every digit is exactly 1ch wide).
  const width = useTransform(() => {
    const raw = pos.get();
    const p = Number.isFinite(raw) ? Math.min(Math.max(raw, 0), cells.length - 1) : 0;
    const i = Math.floor(p);
    const a = cells[i].length;
    const b = (cells[i + 1] ?? cells[i]).length;
    const w = a + (b - a) * (p - i);
    return `${w * charW * (presence ? presence.get() : 1)}ch`;
  });
  const opacity = useTransform(() => (presence ? presence.get() : 1));

  // Vertical-only motion blur (feGaussianBlur stdDeviation="0 σ"), driven by wheel speed.
  // Applied only while moving so digits are pixel-crisp at rest.
  const velocity = useVelocity(pos);
  useMotionValueEvent(velocity, "change", (v) => {
    const sigma = Math.min(Math.max((Math.abs(v) - 6) * 0.05, 0), 2.6);
    blurRef.current?.setAttribute("stdDeviation", `0 ${sigma.toFixed(2)}`);
    if (stripRef.current) stripRef.current.style.filter = sigma > 0.05 ? `url(#${filterId})` : "none";
  });

  return (
    <motion.span className="roll-col" style={{ width, opacity }} aria-hidden>
      <svg width="0" height="0" className="roll-filter">
        <filter id={filterId} x="0" y="-20%" width="100%" height="140%">
          <feGaussianBlur ref={blurRef} stdDeviation="0 0" />
        </filter>
      </svg>
      <motion.span ref={stripRef} className="roll-strip" style={{ y }}>
        {cells.map((c, i) => (
          <span key={i} className="roll-cell">
            {c}
          </span>
        ))}
      </motion.span>
    </motion.span>
  );
}

/**
 * Follow `source` through a spring of its rounded value: wheels land exactly on a digit at
 * rest and visibly roll through the intermediate values while it changes. Reduced motion →
 * no spring, digits just switch.
 */
function useRollingValue(source: MotionValue<number>, scale = 1) {
  const reduce = useReducedMotion();
  // Non-finite input (e.g. "no sunlit streets" at dusk) holds at 0 rather than poisoning the spring.
  const target = useTransform(source, (v) => (Number.isFinite(v) ? Math.round(v * scale) : 0));
  const sprung = useSpring(target, { stiffness: 520, damping: 46, restDelta: 0.001 });
  return reduce ? target : sprung;
}

// ── Concrete rollers ──

const HOURS = ["12", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"];
const MIN_TENS = ["0", "1", "2", "3", "4", "5", "0"];
const MERIDIEM = ["am", "pm", "am"];

/** "10:52 am" from minutes since midnight. */
export function TimeRoller({ minutes, className }: { minutes: MotionValue<number>; className?: string }) {
  const m = useRollingValue(minutes);
  const ones = useTransform(m, (v) => placePos(v, 0));
  const tens = useTransform(m, (v) => mod(Math.floor(v / 10), 6) + Math.max(0, mod(v, 10) - 9));
  const hour = useTransform(m, (v) => mod(Math.floor(v / 60), 12) + Math.max(0, mod(v, 60) - 59));
  const ampm = useTransform(m, (v) => mod(Math.floor(v / 720), 2) + Math.max(0, mod(v, 720) - 719));
  return (
    <span className={`roller ${className ?? ""}`}>
      <RollColumn pos={hour} cells={HOURS} />
      <span className="roll-sep">:</span>
      <RollColumn pos={tens} cells={MIN_TENS} />
      <RollColumn pos={ones} cells={DIGITS} />
      <span className="roll-gap" />
      {/* letters aren't tabular like digits — "m" is much wider than 1ch */}
      <RollColumn pos={ampm} cells={MERIDIEM} charW={1.45} />
    </span>
  );
}

/**
 * A decimal number with `digits` total places, `decimals` of them after the point.
 * Leading zeros collapse away (width + opacity), so 9 → 10 makes room smoothly.
 */
export function NumberRoller({
  value,
  digits,
  decimals = 0,
  suffix,
  className,
  signed = false,
}: {
  value: MotionValue<number>;
  digits: number;
  decimals?: number;
  suffix?: string;
  className?: string;
  /** Show a minus sign that fades/collapses in below zero. Wheels roll on |v|, so crossing
   *  zero rolls down to 0 and back up — like a thermometer, not a jump from −1 to 1. */
  signed?: boolean;
}) {
  const raw = useRollingValue(value, 10 ** decimals);
  const v = useTransform(raw, (x) => (signed ? Math.abs(x) : x));
  const minus = useTransform(raw, (x) => Math.min(Math.max(-x, 0), 1));
  const minusWidth = useTransform(minus, (m) => `${m * 0.6}em`);
  const places = Array.from({ length: digits }, (_, i) => digits - 1 - i); // high → low
  return (
    <span className={`roller ${className ?? ""}`}>
      {signed && (
        <motion.span className="roll-minus" style={{ opacity: minus, width: minusWidth }} aria-hidden>
          −
        </motion.span>
      )}
      {places.map((p) => (
        <span key={p} className="roll-group">
          <Place v={v} p={p} leading={p > decimals} />
          {decimals > 0 && p === decimals && <span className="roll-sep">.</span>}
        </span>
      ))}
      {suffix && <span className={suffix.startsWith("°") ? "roll-deg" : "roll-suffix"}>{suffix}</span>}
    </span>
  );
}

function Place({ v, p, leading }: { v: MotionValue<number>; p: number; leading: boolean }) {
  const pos = useTransform(v, (x) => placePos(x, p));
  // A leading place fades/collapses in as the value crosses 10^p (e.g. 9.x → 10).
  const presence = useTransform(v, (x) => Math.min(Math.max(x - (10 ** p - 1), 0), 1));
  return <RollColumn pos={pos} cells={DIGITS} presence={leading ? presence : undefined} />;
}

/** "5h 43m" from a duration in minutes. */
export function DurationRoller({ minutes, className }: { minutes: MotionValue<number>; className?: string }) {
  const m = useRollingValue(minutes);
  const hoursV = useTransform(m, (v) => Math.floor(v / 60) + Math.max(0, mod(v, 60) - 59));
  const hOnes = useTransform(hoursV, (h) => placePos(h, 0));
  const hTens = useTransform(hoursV, (h) => placePos(h, 1));
  const hTensPresence = useTransform(hoursV, (h) => Math.min(Math.max(h - 9, 0), 1));
  const tens = useTransform(m, (v) => mod(Math.floor(v / 10), 6) + Math.max(0, mod(v, 10) - 9));
  const ones = useTransform(m, (v) => placePos(v, 0));
  return (
    <span className={`roller ${className ?? ""}`}>
      <RollColumn pos={hTens} cells={DIGITS} presence={hTensPresence} />
      <RollColumn pos={hOnes} cells={DIGITS} />
      <span className="roll-suffix">h</span>
      <span className="roll-gap" />
      <RollColumn pos={tens} cells={MIN_TENS} />
      <RollColumn pos={ones} cells={DIGITS} />
      <span className="roll-suffix">m</span>
    </span>
  );
}
