import { tempColor } from "./colors";

/** One-line, plain-language read of the moment for a dog walker. */
export function verdict(sunny: number, shaded: number, shadeFraction: number): { text: string; color: string } {
  const hottest = Number.isNaN(sunny) ? shaded : Math.max(sunny, shaded);
  const coldest = Number.isNaN(sunny) ? shaded : Math.min(sunny, shaded);
  if (hottest >= 52) return { text: "Sunny sidewalks can burn paws — stay in shade", color: tempColor(hottest) };
  if (hottest >= 43) return { text: "Sunny sidewalks are hot — prefer shade", color: tempColor(hottest) };
  if (coldest < -10) return { text: "Painfully cold sidewalks — keep it short", color: tempColor(coldest) };
  if (shaded < 0 && sunny >= 0 && shadeFraction < 0.98)
    return { text: "Sun's above freezing; shade may be icy", color: tempColor(shaded) };
  if (coldest < 0) return { text: "Below freezing — watch for ice & salt", color: tempColor(coldest) };
  return { text: "Comfortable for paws", color: tempColor(Number.isNaN(sunny) ? shaded : sunny) };
}
