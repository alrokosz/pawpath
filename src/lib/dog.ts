// Dog profiles: how each breed experiences the conditions, and how it is drawn.
//
// Two separate comforts, because they're physically different:
//   • PAW comfort — pavement temperature on the pads. Same physics for every dog.
//   • BODY comfort — how the whole dog feels: air temperature plus solar gain on the coat.
//     This is where breeds differ (a Husky at −10 °C is fine; a Chihuahua is shivering).
// Overall comfort = the worse of the two.

import { pawComfort } from "./thermal";

export type BreedId = "chihuahua" | "pug" | "lab" | "husky";

export interface DogShape {
  bodyL: number; bodyH: number; legLen: number; legW: number;
  headR: number; snoutL: number; snoutH: number;
  earL: number; earW: number; earFlop: number; // 0 = upright, 1 = hanging
  tailL: number; tailCurl: number; tailW: number;
  muzzleDark: number; // 0 = light muzzle, 1 = black mask (pug)
  faceMask: number; // 0..1 light face mask (husky)
  // colours as rgb components so they interpolate during the morph
  coatR: number; coatG: number; coatB: number;
  darkR: number; darkG: number; darkB: number; // ears / snout / markings
  lightR: number; lightG: number; lightB: number; // belly / face
}

export interface DogProfile {
  id: BreedId;
  name: string;
  blurb: string;
  /** comfortable "feels-like" range for the body, °C */
  comfy: [number, number];
  /** how strongly sun warms the coat (dark/dense coats absorb more) */
  solarGain: number;
  shape: DogShape;
}

const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
function colours(coat: string, dark: string, light: string) {
  const [coatR, coatG, coatB] = rgb(coat), [darkR, darkG, darkB] = rgb(dark), [lightR, lightG, lightB] = rgb(light);
  return { coatR, coatG, coatB, darkR, darkG, darkB, lightR, lightG, lightB };
}

export const DOGS: Record<BreedId, DogProfile> = {
  chihuahua: {
    id: "chihuahua",
    name: "Chihuahua",
    blurb: "Tiny, thin coat — feels the cold",
    comfy: [10, 29],
    solarGain: 0.9,
    shape: {
      bodyL: 30, bodyH: 17, legLen: 15, legW: 4, headR: 11.5, snoutL: 5, snoutH: 6,
      earL: 15, earW: 11, earFlop: 0.05, tailL: 15, tailCurl: 0.55, tailW: 3, muzzleDark: 0.15, faceMask: 0.3,
      ...colours("#d9a066", "#a8703f", "#f2dcc0"),
    },
  },
  pug: {
    id: "pug",
    name: "Pug",
    blurb: "Flat face — overheats easily",
    comfy: [5, 23],
    solarGain: 1,
    shape: {
      bodyL: 36, bodyH: 22, legLen: 12, legW: 6, headR: 12.5, snoutL: 3, snoutH: 9,
      earL: 8, earW: 8, earFlop: 0.85, tailL: 9, tailCurl: 1, tailW: 4.5, muzzleDark: 1, faceMask: 0,
      ...colours("#dcbf95", "#2f2a28", "#ead7b8"),
    },
  },
  lab: {
    id: "lab",
    name: "Labrador",
    blurb: "All-rounder — happy most days",
    comfy: [-6, 26],
    solarGain: 0.8,
    shape: {
      bodyL: 46, bodyH: 22, legLen: 18, legW: 6, headR: 11, snoutL: 12, snoutH: 8,
      earL: 13, earW: 9, earFlop: 1, tailL: 22, tailCurl: 0.1, tailW: 5, muzzleDark: 0.1, faceMask: 0,
      ...colours("#e2b56b", "#c08d45", "#f1d6a3"),
    },
  },
  husky: {
    id: "husky",
    name: "Husky",
    blurb: "Double coat — loves the cold",
    comfy: [-25, 17],
    solarGain: 1.1,
    shape: {
      bodyL: 46, bodyH: 24, legLen: 18, legW: 6.5, headR: 12, snoutL: 11, snoutH: 8,
      earL: 13, earW: 10, earFlop: 0, tailL: 22, tailCurl: 0.85, tailW: 7, muzzleDark: 0, faceMask: 1,
      ...colours("#7f8a99", "#4c5563", "#f1f3f6"),
    },
  },
};

export const DOG_LIST = Object.values(DOGS);

/** Air temperature adjusted for sun on the coat (~1 °C per 100 W/m² direct, scaled by coat). */
export function feelsLike(air: number, direct: number, lit: number, dog: ComfortParams) {
  return air + lit * (direct / 100) * dog.solarGain;
}

/** 0..1 body comfort: 1 inside the comfy range, fading to 0 15 °C below / 10 °C above it. */
export function bodyComfort(feels: number, dog: ComfortParams) {
  const [lo, hi] = dog.comfy;
  if (feels < lo) return Math.max(0, 1 - (lo - feels) / 15);
  if (feels > hi) return Math.max(0, 1 - (feels - hi) / 10);
  return 1;
}

export function overallComfort(pavement: number, air: number, direct: number, lit: number, dog: ComfortParams) {
  return Math.min(pawComfort(pavement), bodyComfort(feelsLike(air, direct, lit, dog), dog));
}

/** Plain-data version of a profile that can be posted to the worker. */
export interface ComfortParams {
  comfy: [number, number];
  solarGain: number;
}
export const comfortParams = (d: DogProfile): ComfortParams => ({ comfy: d.comfy, solarGain: d.solarGain });

export interface DogState {
  cold: number; // 0..1
  heat: number; // 0..1
  sorePaws: number; // 0..1 (pavement hot or icy)
  happy: number; // 0..1
  mood: string;
}

export function dogState(pavement: number, air: number, direct: number, lit: number, dog: ComfortParams): DogState {
  const feels = feelsLike(air, direct, lit, dog);
  const [lo, hi] = dog.comfy;
  const cold = Math.min(Math.max((lo - feels) / 15, 0), 1);
  const heat = Math.min(Math.max((feels - hi) / 10, 0), 1);
  const sorePaws = 1 - pawComfort(pavement);
  const happy = Math.min(pawComfort(pavement), bodyComfort(feels, dog));
  const mood =
    heat > 0.6 ? "is overheating" :
    cold > 0.6 ? "is shivering" :
    sorePaws > 0.4 && pavement > 30 ? "has hot paws" :
    sorePaws > 0.4 ? "has icy paws" :
    heat > 0.2 ? "is panting" :
    cold > 0.2 ? "is chilly" :
    "is happy";
  return { cold, heat, sorePaws, happy, mood };
}
