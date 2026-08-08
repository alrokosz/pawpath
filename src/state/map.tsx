import { createContext, useContext, type ReactNode } from "react";
import { useMotionValue, type MotionValue } from "motion/react";
import type { Map as MlMap } from "maplibre-gl";

/** The live MapLibre instance, published as a MotionValue so non-map UI (the sheet,
 *  route selection) can drive the camera imperatively without prop-drilling or renders. */
const Ctx = createContext<MotionValue<MlMap | null> | null>(null);

export function MapProvider({ children }: { children: ReactNode }) {
  const map = useMotionValue<MlMap | null>(null);
  return <Ctx.Provider value={map}>{children}</Ctx.Provider>;
}

export function useMap() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useMap outside MapProvider");
  return v;
}
