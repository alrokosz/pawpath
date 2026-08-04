// Display units. The model runs in °C (physics + weather data); everything shown to the
// user goes through here, so switching units is one line.

export const UNIT: "F" | "C" = "F";

/** °C → display unit. */
export const toDisplay = (c: number) => (UNIT === "F" ? (c * 9) / 5 + 32 : c);

export const DEG = UNIT === "F" ? "°F" : "°C";

/** "34°F" */
export const fmtTemp = (c: number) => `${Math.round(toDisplay(c))}${DEG}`;
