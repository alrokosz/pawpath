import type { MotionValue } from "motion/react";

/**
 * Velocity for spring hand-offs. getVelocity() can be NaN when two frames share a timestamp;
 * a NaN velocity makes the whole spring NaN (and e.g. pushes the sheet off-screen), so clamp.
 */
export const velocityOf = (v: MotionValue<number>) => {
  const x = v.getVelocity();
  return Number.isFinite(x) ? x : 0;
};
