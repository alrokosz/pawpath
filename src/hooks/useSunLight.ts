import { useTransform, type MotionValue } from "motion/react";
import { useTime } from "../state/time";
import { skyColor, sunBoxShadow } from "../lib/light";

/** A box-shadow MotionValue cast by the real sun for an element floating `elevation` px up. */
export function useSunShadow(elevation: number): MotionValue<string> {
  const { sunPos, mapBearing } = useTime();
  return useTransform(() => sunBoxShadow(sunPos.get(), mapBearing.get(), elevation));
}

export function useSkyColor(): MotionValue<string> {
  const { sunPos } = useTime();
  return useTransform(sunPos, skyColor);
}
