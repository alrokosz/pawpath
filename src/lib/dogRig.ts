// Pure geometry for the procedural dog: (shape params, pose) → SVG attributes.
// Every path keeps the same command structure for every breed, so interpolating the
// numeric shape params (during a breed change) morphs the drawing continuously.

import type { DogShape } from "./dog";

export interface Pose {
  breath: number; // -1..1
  breathAmp: number; // ~0.5 calm … 2 panting
  shiverX: number; // px
  headTilt: number; // deg, + = nose down
  earOffset: number; // deg of extra ear swing (secondary motion)
  tailAngle: number; // deg, 180 = straight back, >180 raised, <180 tucked
  tongue: number; // 0..1
  blink: number; // 0 open … 1 closed
  legLift: [number, number, number, number]; // px, front-near, front-far, back-near, back-far
}

export const NEUTRAL_POSE: Pose = {
  breath: 0, breathAmp: 1, shiverX: 0, headTilt: 0, earOffset: 0, tailAngle: 210,
  tongue: 0, blink: 0, legLift: [0, 0, 0, 0],
};

export const GROUND = 76;

const f = (n: number) => n.toFixed(2);
const rad = (d: number) => (d * Math.PI) / 180;
const col = (r: number, g: number, b: number) => `rgb(${r | 0},${g | 0},${b | 0})`;
const mixc = (a: number[], b: number[], k: number) => col(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k);

export interface DogGeometry {
  body: string; belly: string;
  legs: { x1: number; y1: number; x2: number; y2: number; far: boolean }[];
  headTransform: string;
  head: { cx: number; cy: number; r: number };
  face: { cx: number; cy: number; rx: number; ry: number; opacity: number };
  ear: string;
  snout: { cx: number; cy: number; rx: number; ry: number };
  nose: { cx: number; cy: number };
  tongue: { cx: number; cy: number; ry: number };
  eye: { cx: number; cy: number; ry: number };
  tail: string;
  /** where breath vapour leaves, in svg coords (head rotation applied) */
  nosePoint: [number, number];
  colors: { coat: string; dark: string; light: string; muzzle: string; farLeg: string };
  rootTransform: string;
}

export function dogGeometry(s: DogShape, p: Pose): DogGeometry {
  const coat = [s.coatR, s.coatG, s.coatB], dark = [s.darkR, s.darkG, s.darkB], light = [s.lightR, s.lightG, s.lightB];
  const cx = 46;
  const cy = GROUND - s.legLen - s.bodyH / 2 + 4;
  const rx = (s.bodyL / 2) * (1 + 0.008 * p.breath * p.breathAmp);
  const ry = (s.bodyH / 2) * (1 + 0.045 * p.breath * p.breathAmp);
  const body = `M${f(cx - rx)},${f(cy)} a${f(rx)},${f(ry)} 0 1,0 ${f(2 * rx)},0 a${f(rx)},${f(ry)} 0 1,0 ${f(-2 * rx)},0 Z`;
  const brx = rx * 0.66, bry = ry * 0.45, bcy = cy + ry * 0.45;
  const belly = `M${f(cx - brx)},${f(bcy)} a${f(brx)},${f(bry)} 0 1,0 ${f(2 * brx)},0 a${f(brx)},${f(bry)} 0 1,0 ${f(-2 * brx)},0 Z`;

  const frontX = cx + s.bodyL / 2 - s.legW * 1.3;
  const backX = cx - s.bodyL / 2 + s.legW * 1.3;
  const top = cy + s.bodyH * 0.15;
  const leg = (x: number, lift: number, far: boolean) => ({ x1: x, y1: top, x2: x + (far ? 2.5 : 0), y2: GROUND - lift - s.legW / 2, far });
  const legs = [
    leg(backX + 3, p.legLift[3], true), leg(frontX + 3, p.legLift[1], true),
    leg(backX, p.legLift[2], false), leg(frontX, p.legLift[0], false),
  ];

  // Head pivots at the neck.
  const neckX = cx + s.bodyL / 2 - 4, neckY = cy - s.bodyH * 0.25;
  const hx = cx + s.bodyL / 2 - 1 + s.headR * 0.45;
  const hy = cy - s.bodyH / 2 - s.headR * 0.3 + p.breath * p.breathAmp * 0.35;
  const headTransform = `rotate(${f(p.headTilt)} ${f(neckX)} ${f(neckY)})`;

  // Ear: a leaf shape from the back of the skull; flop swings it from pricked to hanging.
  const earA = rad(-100 + 215 * s.earFlop + p.earOffset * (0.35 + s.earFlop));
  const bx = hx - s.headR * 0.2, by = hy - s.headR * 0.72;
  const dx = Math.cos(earA), dy = Math.sin(earA), nx = -dy, ny = dx;
  const tipX = bx + dx * s.earL, tipY = by + dy * s.earL;
  const b1x = bx + nx * s.earW / 2, b1y = by + ny * s.earW / 2, b2x = bx - nx * s.earW / 2, b2y = by - ny * s.earW / 2;
  const ear = `M${f(b1x)},${f(b1y)} Q${f(b1x + dx * s.earL * 0.75)},${f(b1y + dy * s.earL * 0.75)} ${f(tipX)},${f(tipY)} Q${f(b2x + dx * s.earL * 0.75)},${f(b2y + dy * s.earL * 0.75)} ${f(b2x)},${f(b2y)} Z`;

  const scx = hx + s.headR * 0.7 + s.snoutL * 0.45, scy = hy + s.headR * 0.32;
  const srx = s.snoutL * 0.55 + 3.2, sry = s.snoutH / 2;
  const nose = { cx: scx + srx - 1.6, cy: scy - sry * 0.45 };

  // Tail: quadratic stroke from the rump; curl bends it up over the back.
  const ta = rad(p.tailAngle);
  const tdx = Math.cos(ta), tdy = Math.sin(ta);
  const tpx = -tdy, tpy = tdx; // perpendicular, bending up and over the back
  const tbx = cx - s.bodyL / 2 + 3, tby = cy - s.bodyH * 0.22;
  const L = s.tailL;
  const tail = `M${f(tbx)},${f(tby)} Q${f(tbx + tdx * L * 0.55 + tpx * s.tailCurl * L * 0.55)},${f(tby + tdy * L * 0.55 + tpy * s.tailCurl * L * 0.55)} ${f(tbx + tdx * L * (1 - 0.4 * s.tailCurl) + tpx * s.tailCurl * L * 1.0)},${f(tby + tdy * L * (1 - 0.4 * s.tailCurl) + tpy * s.tailCurl * L * 1.0)}`;

  // Nose position after head rotation (for vapour puffs).
  const th = rad(p.headTilt);
  const nxr = neckX + (nose.cx - neckX) * Math.cos(th) - (nose.cy - neckY) * Math.sin(th);
  const nyr = neckY + (nose.cx - neckX) * Math.sin(th) + (nose.cy - neckY) * Math.cos(th);

  return {
    body, belly, legs, headTransform,
    head: { cx: hx, cy: hy, r: s.headR },
    face: { cx: hx + s.headR * 0.25, cy: hy + s.headR * 0.38, rx: s.headR * 0.8, ry: s.headR * 0.55, opacity: s.faceMask },
    ear,
    snout: { cx: scx, cy: scy, rx: srx, ry: sry },
    nose,
    tongue: { cx: scx - 0.5, cy: scy + sry * 0.85, ry: p.tongue * (3.5 + 1.2 * p.breath) },
    eye: { cx: hx + s.headR * 0.38, cy: hy - s.headR * 0.12, ry: 2.1 * (1 - p.blink * 0.9) },
    tail,
    nosePoint: [nxr, nyr],
    colors: {
      coat: col(coat[0], coat[1], coat[2]),
      dark: col(dark[0], dark[1], dark[2]),
      light: col(light[0], light[1], light[2]),
      muzzle: mixc(light, dark, s.muzzleDark),
      farLeg: mixc(coat, dark, 0.35),
    },
    rootTransform: `translate(${f(p.shiverX)},0)`,
  };
}
