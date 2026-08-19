import { useEffect, useMemo, useRef, useState } from "react";
import {
  AnimatePresence,
  animate,
  motion,
  useAnimationFrame,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
  useVelocity,
  type MotionValue,
} from "motion/react";
import { useDog } from "../state/dog";
import { useTime } from "../state/time";
import { useData } from "../state/data";
import { useWalks } from "../state/walks";
import { DOG_LIST, dogState, type DogProfile, type DogShape, type DogState } from "../lib/dog";
import { dogGeometry, GROUND, NEUTRAL_POSE, type Pose } from "../lib/dogRig";
import { nearestPiece, pieceAt } from "../lib/exposure";
import { weatherAt } from "../lib/weather";
import { castShadow } from "../lib/light";

interface Conditions { T: number; air: number; direct: number; lit: number }

/**
 * Where is the dog, and what is it standing on? At the start pin normally; during a walk
 * preview, on whichever stretch of the route it has reached — so the avatar shivers in
 * shade and perks up in sun *as it walks*.
 */
function useDogConditions(): MotionValue<Conditions | null> {
  const { timeOfDay } = useTime();
  const { exposure, weather } = useData();
  const { start, walkProgress, selected } = useWalks();
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const piece = useTransform(() => {
    const e = exposure.get();
    return e ? nearestPiece(e, start.get()) : -1;
  });
  return useTransform((): Conditions | null => {
    const e = exposure.get(), w = weather.get(), p = piece.get();
    if (!e || !w || p < 0) return null;
    const t = timeOfDay.get();
    const wa = weatherAt(w, t);
    const r = selectedRef.current;
    const wp = walkProgress.get();
    if (r && wp >= 0 && wp <= 1) {
      const d = wp * r.lengthM;
      const seg = r.profile.find((_, i) => d <= (r.cum[i + 1] ?? Infinity)) ?? r.profile[r.profile.length - 1];
      return { T: seg.T, air: wa.air, direct: wa.direct, lit: seg.lit };
    }
    const { T, lit } = pieceAt(e, p, t);
    return { T, air: wa.air, direct: wa.direct, lit };
  });
}

/** The live dog's state + mood sentence, shared by the avatar and its caption. */
export function useDogState(): MotionValue<DogState | null> {
  const { dog } = useDog();
  const dogRef = useRef(dog);
  dogRef.current = dog;
  const conditions = useDogConditions();
  return useTransform(() => {
    const c = conditions.get();
    return c ? dogState(c.T, c.air, c.direct, c.lit, dogRef.current) : null;
  });
}

const PUFFS = 4;

export function DogAvatar({
  state,
  size = 64,
  onClick,
}: {
  state: MotionValue<DogState | null>;
  size?: number;
  onClick?: () => void;
}) {
  const { dog } = useDog();
  const { timeOfDay, sunPos, mapBearing } = useTime();
  const { weather } = useData();
  const reduce = useReducedMotion();

  // ── Secondary motion: the dog glances as the sun is flicked across the sky; its ears
  //    follow the head through a second, looser spring, so they lag and overshoot. ──
  const velocity = useVelocity(timeOfDay);
  const look = useTransform(velocity, (v) => Math.max(-14, Math.min(14, -v / 22)));
  const headSpring = useSpring(look, { stiffness: 170, damping: 13 });
  const earSpring = useSpring(headSpring, { stiffness: 90, damping: 5 });
  const hop = useMotionValue(0);

  // ── Breed morph: spring the numeric shape params; geometry is regenerated each frame. ──
  const shape = useRef<DogShape>({ ...dog.shape });
  const firstDog = useRef(true);
  useEffect(() => {
    if (firstDog.current) {
      firstDog.current = false;
      return;
    }
    const morph = animate(shape.current, { ...dog.shape }, reduce ? { duration: 0 } : { type: "spring", stiffness: 140, damping: 14 });
    // A little hop while it changes — the moment reads as "new dog!", not a crossfade.
    if (!reduce) animate(hop, [0, -9, 0], { duration: 0.45, ease: ["easeOut", "easeIn"] });
    return () => morph.stop();
  }, [dog, reduce, hop]);

  // Element refs, written directly every frame (no React renders).
  const r = {
    root: useRef<SVGGElement>(null), body: useRef<SVGPathElement>(null), belly: useRef<SVGPathElement>(null),
    legs: [useRef<SVGLineElement>(null), useRef<SVGLineElement>(null), useRef<SVGLineElement>(null), useRef<SVGLineElement>(null)],
    head: useRef<SVGGElement>(null), skull: useRef<SVGCircleElement>(null), face: useRef<SVGEllipseElement>(null),
    ear: useRef<SVGPathElement>(null), snout: useRef<SVGEllipseElement>(null), nose: useRef<SVGCircleElement>(null),
    tongue: useRef<SVGEllipseElement>(null), eye: useRef<SVGEllipseElement>(null), tail: useRef<SVGPathElement>(null),
    shadow: useRef<SVGEllipseElement>(null),
    puffs: Array.from({ length: PUFFS }, () => useRef<SVGCircleElement>(null)),
  };

  const sim = useRef({
    phase: 0, tongue: 0, tailBase: 210, nextBlink: 2, blinkT: -1,
    puffs: Array.from({ length: PUFFS }, () => ({ age: 9, x: 0, y: 0 })), puffIdx: 0, lastExhale: false,
  });

  useAnimationFrame((ms, delta) => {
    const t = ms / 1000;
    const dt = Math.min(delta / 1000, 0.05);
    const st = state.get();
    const S = sim.current;
    const cold = st?.cold ?? 0, heat = st?.heat ?? 0, sore = st?.sorePaws ?? 0, happy = st?.happy ?? 0.8;
    const k = reduce ? 0.25 : 1;

    // Breathing: calm → panting with heat; a little faster when cold too.
    const freq = 0.32 + 2.6 * heat + 0.25 * cold;
    S.phase += 2 * Math.PI * freq * dt;
    const breath = Math.sin(S.phase);
    const breathAmp = (0.7 + 1.5 * heat) * k;

    // Tongue eases out when hot (exponential smoothing so it doesn't flick in and out).
    S.tongue += ((heat > 0.12 ? Math.min(heat * 1.8, 1) : 0) - S.tongue) * Math.min(dt * 4, 1);

    // Shiver: two incommensurate high-frequency sines ≈ noise, scaled by cold.
    const shiverX = reduce ? 0 : cold * 1.3 * (Math.sin(t * 71) + Math.sin(t * 53.7)) * 0.5;

    // Tail: raised & wagging when happy; tucked when cold or paws hurt.
    const tuck = Math.max(cold, sore * 0.7);
    S.tailBase += (208 - 70 * tuck - S.tailBase) * Math.min(dt * 3, 1);
    const wag = Math.sin(t * (1.4 + 4 * happy) * Math.PI) * (4 + 16 * happy * (1 - tuck)) * k;

    // Blink every few seconds.
    if (S.blinkT < 0 && t > S.nextBlink) S.blinkT = 0;
    let blink = 0;
    if (S.blinkT >= 0) {
      S.blinkT += dt;
      blink = Math.sin(Math.min(S.blinkT / 0.16, 1) * Math.PI);
      if (S.blinkT > 0.16) { S.blinkT = -1; S.nextBlink = t + 2.2 + Math.random() * 3.5; }
    }

    // Sore paws (hot or icy pavement): alternate lifting feet.
    const lift = (i: number) => (reduce ? 0 : sore * 4.5 * Math.max(0, Math.sin(t * 4.2 + (i * Math.PI) / 2)) ** 3);

    const pose: Pose = {
      breath, breathAmp, shiverX,
      headTilt: headSpring.get() + cold * 7 + Math.sin(t * 0.45) * 1.5 * k,
      earOffset: (earSpring.get() - headSpring.get()) * 2.2 + breath * heat * 4,
      tailAngle: S.tailBase + wag,
      tongue: S.tongue, blink,
      legLift: [lift(0), lift(2), lift(1), lift(3)],
    };
    const g = dogGeometry(shape.current, pose);

    r.root.current?.setAttribute("transform", `translate(${(pose.shiverX).toFixed(2)},${hop.get().toFixed(2)})`);
    r.body.current?.setAttribute("d", g.body);
    r.body.current?.setAttribute("fill", g.colors.coat);
    r.belly.current?.setAttribute("d", g.belly);
    r.belly.current?.setAttribute("fill", g.colors.light);
    g.legs.forEach((l, i) => {
      const el = r.legs[i].current;
      if (!el) return;
      el.setAttribute("x1", l.x1.toFixed(2)); el.setAttribute("y1", l.y1.toFixed(2));
      el.setAttribute("x2", l.x2.toFixed(2)); el.setAttribute("y2", l.y2.toFixed(2));
      el.setAttribute("stroke", l.far ? g.colors.farLeg : g.colors.coat);
      el.setAttribute("stroke-width", shape.current.legW.toFixed(2));
    });
    r.head.current?.setAttribute("transform", g.headTransform);
    const sk = r.skull.current;
    if (sk) { sk.setAttribute("cx", g.head.cx.toFixed(2)); sk.setAttribute("cy", g.head.cy.toFixed(2)); sk.setAttribute("r", g.head.r.toFixed(2)); sk.setAttribute("fill", g.colors.coat); }
    const fc = r.face.current;
    if (fc) { fc.setAttribute("cx", g.face.cx.toFixed(2)); fc.setAttribute("cy", g.face.cy.toFixed(2)); fc.setAttribute("rx", g.face.rx.toFixed(2)); fc.setAttribute("ry", g.face.ry.toFixed(2)); fc.setAttribute("fill", g.colors.light); fc.setAttribute("opacity", g.face.opacity.toFixed(2)); }
    r.ear.current?.setAttribute("d", g.ear);
    r.ear.current?.setAttribute("fill", g.colors.dark);
    const sn = r.snout.current;
    if (sn) { sn.setAttribute("cx", g.snout.cx.toFixed(2)); sn.setAttribute("cy", g.snout.cy.toFixed(2)); sn.setAttribute("rx", g.snout.rx.toFixed(2)); sn.setAttribute("ry", g.snout.ry.toFixed(2)); sn.setAttribute("fill", g.colors.muzzle); }
    r.nose.current?.setAttribute("cx", g.nose.cx.toFixed(2));
    r.nose.current?.setAttribute("cy", g.nose.cy.toFixed(2));
    const tg = r.tongue.current;
    if (tg) { tg.setAttribute("cx", g.tongue.cx.toFixed(2)); tg.setAttribute("cy", (g.tongue.cy + g.tongue.ry * 0.6).toFixed(2)); tg.setAttribute("ry", Math.max(g.tongue.ry, 0).toFixed(2)); }
    const ey = r.eye.current;
    if (ey) { ey.setAttribute("cx", g.eye.cx.toFixed(2)); ey.setAttribute("cy", g.eye.cy.toFixed(2)); ey.setAttribute("ry", g.eye.ry.toFixed(2)); }
    r.tail.current?.setAttribute("d", g.tail);
    r.tail.current?.setAttribute("stroke", g.colors.coat);
    r.tail.current?.setAttribute("stroke-width", shape.current.tailW.toFixed(2));

    // Ground shadow cast by the real sun (same direction as the map's building shadows).
    const cs = castShadow(sunPos.get(), mapBearing.get(), 5);
    const sh = r.shadow.current;
    if (sh) {
      sh.setAttribute("cx", (46 + cs.dx * 0.9).toFixed(2));
      sh.setAttribute("rx", (shape.current.bodyL * 0.55 + Math.abs(cs.dx) * 0.6).toFixed(2));
      sh.setAttribute("opacity", (0.07 + 0.16 * (1 - cs.ambient)).toFixed(3));
    }

    // Breath vapour below ~1 °C air: a puff on each exhale, drifting forward and fading.
    const w = weather.get();
    const air = w ? weatherAt(w, timeOfDay.get()).air : 10;
    const vapour = reduce ? 0 : Math.min(Math.max((1 - air) / 6, 0), 1);
    const exhale = breath < -0.6;
    if (vapour > 0 && exhale && !S.lastExhale) {
      const pf = S.puffs[S.puffIdx++ % PUFFS];
      pf.age = 0; pf.x = g.nosePoint[0] + 2; pf.y = g.nosePoint[1];
    }
    S.lastExhale = exhale;
    S.puffs.forEach((pf, i) => {
      pf.age += dt;
      pf.x += 7 * dt; pf.y -= 2.5 * dt;
      const el = r.puffs[i].current;
      if (!el) return;
      const life = 1 - pf.age / 1.6;
      el.setAttribute("cx", pf.x.toFixed(2)); el.setAttribute("cy", pf.y.toFixed(2));
      el.setAttribute("r", (1.4 + pf.age * 4.5).toFixed(2));
      el.setAttribute("opacity", (Math.max(life, 0) * 0.6 * vapour).toFixed(3));
    });
  });

  return (
    <motion.button className="dog-avatar" onClick={onClick} whileTap={{ scale: 0.93 }} aria-label={`Your dog: ${dog.name}. Change breed`}>
      <svg viewBox="0 0 100 84" width={size} height={(size * 84) / 100} aria-hidden>
        <ellipse ref={r.shadow} cx="46" cy={GROUND + 1.5} rx="20" ry="3" fill="#1b2540" />
        <g ref={r.root}>
          <path ref={r.tail} fill="none" strokeLinecap="round" />
          <line ref={r.legs[0]} strokeLinecap="round" />
          <line ref={r.legs[1]} strokeLinecap="round" />
          <path ref={r.body} />
          <path ref={r.belly} />
          <line ref={r.legs[2]} strokeLinecap="round" />
          <line ref={r.legs[3]} strokeLinecap="round" />
          <g ref={r.head}>
            <circle ref={r.skull} />
            <ellipse ref={r.face} />
            <ellipse ref={r.snout} />
            <ellipse ref={r.tongue} rx="2.6" fill="#ef7b8c" />
            <circle ref={r.nose} r="2.1" fill="#1d1a19" />
            <ellipse ref={r.eye} rx="2.1" fill="#1d1a19" />
            <path ref={r.ear} />
          </g>
          {r.puffs.map((p, i) => (
            <circle key={i} ref={p} fill="#cfd8e6" opacity="0" />
          ))}
        </g>
      </svg>
    </motion.button>
  );
}

/** Static, neutral-pose drawing of a breed (picker thumbnails). */
function DogStill({ profile, size }: { profile: DogProfile; size: number }) {
  const g = useMemo(() => dogGeometry(profile.shape, NEUTRAL_POSE), [profile]);
  return (
    <svg viewBox="0 0 100 84" width={size} height={(size * 84) / 100} aria-hidden>
      <ellipse cx="46" cy={GROUND + 1.5} rx={profile.shape.bodyL * 0.55} ry="3" fill="#1b2540" opacity="0.12" />
      <path d={g.tail} fill="none" stroke={g.colors.coat} strokeWidth={profile.shape.tailW} strokeLinecap="round" />
      {g.legs.map((l, i) => (
        <line key={i} x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} stroke={l.far ? g.colors.farLeg : g.colors.coat} strokeWidth={profile.shape.legW} strokeLinecap="round" />
      ))}
      <path d={g.body} fill={g.colors.coat} />
      <path d={g.belly} fill={g.colors.light} />
      <g transform={g.headTransform}>
        <circle cx={g.head.cx} cy={g.head.cy} r={g.head.r} fill={g.colors.coat} />
        <ellipse cx={g.face.cx} cy={g.face.cy} rx={g.face.rx} ry={g.face.ry} fill={g.colors.light} opacity={g.face.opacity} />
        <ellipse cx={g.snout.cx} cy={g.snout.cy} rx={g.snout.rx} ry={g.snout.ry} fill={g.colors.muzzle} />
        <circle cx={g.nose.cx} cy={g.nose.cy} r="2.1" fill="#1d1a19" />
        <ellipse cx={g.eye.cx} cy={g.eye.cy} rx="2.1" ry={g.eye.ry} fill="#1d1a19" />
        <path d={g.ear} fill={g.colors.dark} />
      </g>
    </svg>
  );
}

/** Header badge: live dog + mood caption + breed picker. */
export function DogBadge() {
  const { dog, setBreed } = useDog();
  const state = useDogState();
  const [open, setOpen] = useState(false);
  const badgeRef = useRef<HTMLDivElement>(null);
  // Close the picker on any press outside it.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => !badgeRef.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [open]);
  const mood = useTransform(state, (s) => (s ? `${dog.name} ${s.mood}` : `${dog.name} is sniffing around…`));

  return (
    <div className="dog-badge" ref={badgeRef}>
      <DogAvatar state={state} onClick={() => setOpen((o) => !o)} />
      <motion.span className="dog-mood">{mood}</motion.span>
      <AnimatePresence>
        {open && (
          <motion.div
            className="dog-picker"
            initial={{ opacity: 0, y: -6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.97, transition: { duration: 0.12 } }}
            transition={{ type: "spring", stiffness: 500, damping: 34 }}
            style={{ transformOrigin: "top left" }}
          >
            {DOG_LIST.map((d, i) => (
              <motion.button
                key={d.id}
                className={`dog-option ${d.id === dog.id ? "on" : ""}`}
                initial={{ opacity: 0, x: -6 }}
                animate={{ opacity: 1, x: 0, transition: { delay: 0.03 * i } }}
                whileTap={{ scale: 0.97 }}
                onClick={() => {
                  setBreed(d.id);
                  setOpen(false);
                }}
              >
                {d.id === dog.id && <motion.span layoutId="dog-option-pill" className="dog-option-pill" />}
                <DogStill profile={d} size={44} />
                <span className="dog-option-text">
                  <strong>{d.name}</strong>
                  <span>{d.blurb}</span>
                </span>
              </motion.button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
