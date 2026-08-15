import { tuckSheet } from "./Sheet";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, LayoutGroup, animate, motion, useMotionValue, useTransform, useReducedMotion } from "motion/react";
import { alignRoutes, morphAt, type MorphPair, type Pt } from "../lib/morph";
import { DURATIONS, useWalks, type WalkMode } from "../state/walks";
import type { Route } from "../lib/routing";
import { tempColor } from "../lib/colors";
import { formatMinutes } from "../lib/time";
import { DEG, fmtTemp, toDisplay, UNIT } from "../lib/units";
import { NumberRoller } from "./Roller";

const spring = { type: "spring", stiffness: 420, damping: 38 } as const;
const MODES: { id: WalkMode; label: string }[] = [
  { id: "loops", label: "Loops" },
  { id: "draw", label: "Draw" },
  { id: "saved", label: "Saved" },
];

export function Walks({
  grab,
  expanded,
  setExpanded,
  underHead,
}: {
  grab: (e: React.PointerEvent) => void;
  expanded: boolean;
  setExpanded: (v: boolean) => void;
  /** shown just under the Walks row (phones put the pavement/air stats here) */
  underHead?: React.ReactNode;
}) {
  const w = useWalks();
  const { routes, loading, mode, selected, select } = w;

  const sub =
    mode === "loops" ? (loading ? "Planning…" : routes.length ? `${routes.length} loops · drag the start pin to move it` : "No loops found")
    : mode === "saved" ? (loading && !routes.length ? "Scoring walks for now…" : `${w.recommended.length} recommended · ${w.favorites.length} yours`)
    : w.stroke ? (loading ? "Matching to sidewalks…" : "Off a bit? Drag the line onto the right path")
    : w.matchFailed ? "Couldn't match — draw again"
    : "Drag on the map, start to finish";

  return (
    <div className="walks">
      <div
        className="walks-head"
        onPointerDown={(e) => !(e.target as Element).closest("button") && grab(e)}
        onClick={(e) => !(e.target as Element).closest("button") && setExpanded(!expanded)}
      >
        <div className="walks-title">
          <strong>Walks</strong>
          <span className="walks-sub">{sub}</span>
        </div>
        <Segmented
          id="mode"
          options={MODES}
          value={mode}
          onChange={(m) => {
            w.setMode(m);
            // Collapse so the map is free to tap for A→B / drawing; loops shows its list.
            setExpanded(m !== "draw");
            if (m === "draw") tuckSheet();
          }}
        />
      </div>
      {underHead}

      <LayoutGroup>
        <AnimatePresence mode="popLayout" initial={false}>
          {(mode === "loops" || mode === "saved") && !selected && (
            <motion.div key="list" exit={{ opacity: 0, transition: { duration: 0.12 } }}>
              {mode === "loops" && (
                <div className="walks-controls">
                  <Segmented
                    id="dur"
                    options={DURATIONS.map((d) => ({ id: d, label: `${d} min` }))}
                    value={w.minutes}
                    onChange={(d) => w.setMinutes(d)}
                  />
                </div>
              )}
              <ul className="route-list">
                <AnimatePresence mode="popLayout">
                  {routes.flatMap((r, i) => [
                    ...(mode === "saved" && (i === 0 ? r.id.startsWith("rec-") : r.id.startsWith("fav-") && routes[i - 1].id.startsWith("rec-"))
                      ? [<motion.li key={`h-${r.id.slice(0, 3)}`} layout className="list-heading" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                          {r.id.startsWith("rec-") ? "Recommended" : "Your saved walks"}
                        </motion.li>]
                      : []),
                    <RouteCard
                      key={r.id}
                      route={r}
                      index={i}
                      hover={w.hoverId === r.id}
                      onHover={(h) => w.setHover(h ? r.id : null)}
                      onOpen={() => { w.setHover(null); select(r); }}
                    />,
                  ])}
                  {mode === "saved" && !w.favorites.length && (
                    <motion.li key="yours-empty" layout className="walks-empty" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                      <span className="list-heading">Your saved walks</span>
                      Open any loop, or draw the walk you usually do, and tap <b>☆</b> to save it here.
                    </motion.li>
                  )}
                </AnimatePresence>
              </ul>
            </motion.div>
          )}

          {selected ? (
            <Detail
              // Loops keep one mounted detail as you page between them, so it updates in place
              // (numbers roll, bars spring, thumbnail and map line morph) instead of remounting.
              key={mode !== "draw" ? "loop-detail" : selected.id}
              route={selected}
              onBack={() => select(null)}
              drawn={mode === "draw"}
            />
          ) : mode === "draw" ? (
            w.matchFailed ? (
              <motion.p key="nomatch" className="walks-empty nomatch" initial={{ opacity: 0, x: 0 }} animate={{ opacity: 1, x: [0, -8, 7, -5, 3, 0] }} exit={{ opacity: 0 }} transition={{ duration: 0.45 }}>
                That line was too short to match to any sidewalks — it's been cleared. Drag a longer line
                along the streets you want to walk.
              </motion.p>
            ) : (
              <motion.p key={`empty-${mode}`} className="walks-empty" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                Put the pen down where the walk starts and drag to where it ends — it doesn't need to be
                neat. The line snaps to the closest sidewalks, paths and roads. Finish near the start
                for a loop. Made a mess? Press <kbd>Esc</kbd> or <b>✕ Clear</b> on the map.
              </motion.p>
            )
          ) : null}
        </AnimatePresence>
      </LayoutGroup>
    </div>
  );
}

/** Segmented control with a springy shared-layout pill. */
function Segmented<T extends string | number>({
  id, options, value, onChange,
}: { id: string; options: { id: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="chips" role="radiogroup">
      {options.map((o) => (
        <button key={String(o.id)} role="radio" aria-checked={value === o.id} className={`chip ${value === o.id ? "on" : ""}`} onClick={() => onChange(o.id)}>
          {value === o.id && <motion.span layoutId={`pill-${id}`} className="chip-pill" transition={spring} />}
          <span className="chip-label">{o.label}</span>
        </button>
      ))}
    </div>
  );
}

function RouteCard({ route, index, hover, onHover, onOpen }: { route: Route; index: number; hover: boolean; onHover: (h: boolean) => void; onOpen: () => void }) {
  return (
    <motion.li
      layout
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0, transition: { ...spring, delay: index * 0.06 } }}
      exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.15 } }}
    >
      <motion.button
        layoutId={`card-${route.id}`}
        className={`route-card ${hover ? "is-hover" : ""}`}
        style={{ borderRadius: 16 }}
        onClick={onOpen}
        onPointerEnter={(e) => e.pointerType === "mouse" && onHover(true)}
        onPointerLeave={(e) => e.pointerType === "mouse" && onHover(false)}
        whileTap={{ scale: 0.98 }}
        transition={spring}
      >
        <Thumb route={route} id={route.id} size={46} />
        <motion.div layoutId={`text-${route.id}`} className="route-text" transition={spring}>
          <span className="route-name">{route.title}</span>
          <span className="route-meta">
            {Math.round(route.minutes)} min · {(route.lengthM / 1000).toFixed(1)} km · {Math.round(route.sunShare * 100)}% sunny
          </span>
        </motion.div>
        <TempRange route={route} />
      </motion.button>
    </motion.li>
  );
}

function TempRange({ route }: { route: Route }) {
  return (
    <span className="temp-range">
      <i style={{ background: tempColor(route.minTemp) }} />
      {Math.round(toDisplay(route.minTemp))}–{Math.round(toDisplay(route.maxTemp))}{DEG}
      <i style={{ background: tempColor(route.maxTemp) }} />
    </span>
  );
}

/** Route outline normalised into the 100×100 thumbnail box. */
function thumbShape(pts: Pt[]) {
  const xs = pts.map((c) => c[0] * Math.cos((c[1] * Math.PI) / 180));
  const ys = pts.map((c) => -c[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const span = Math.max(maxX - minX, maxY - minY) || 1;
  const ox = (span - (maxX - minX)) / 2, oy = (span - (maxY - minY)) / 2;
  const X = (i: number) => 6 + ((xs[i] - minX + ox) / span) * 88, Y = (i: number) => 6 + ((ys[i] - minY + oy) / span) * 88;
  return { d: xs.map((_, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${Y(i).toFixed(1)}`).join(""), sx: X(0), sy: Y(0) };
}

/** Mini route. When its route changes (paging between loops, or a re-plan), it morphs the
 *  same way the map line does — shared streets hold still, detours swing across. */
function Thumb({ route, id, size }: { route: Route; id: string; size: number }) {
  const reduce = useReducedMotion();
  const first = thumbShape(route.coords);
  const d = useMotionValue(first.d), sx = useMotionValue(first.sx), sy = useMotionValue(first.sy);
  const shown = useRef<Pt[]>(route.coords);
  useLayoutEffect(() => {
    const from = shown.current;
    const to = route.coords;
    if (from === to || (from.length === to.length && from.every((p, i) => p[0] === to[i][0] && p[1] === to[i][1]))) {
      shown.current = to;
      return;
    }
    const apply = (pts: Pt[]) => {
      shown.current = pts;
      const s = thumbShape(pts);
      d.set(s.d); sx.set(s.sx); sy.set(s.sy);
    };
    if (reduce) return apply(to);
    const pair: MorphPair = alignRoutes(from, to);
    const clock = { t: 0 };
    const ctl = animate(clock, { t: 1 }, {
      duration: 0.8, ease: "linear",
      onUpdate: () => apply(morphAt(pair, clock.t)),
      onComplete: () => apply(to),
    });
    return () => ctl.stop();
  }, [route.coords, reduce, d, sx, sy]);
  return (
    <motion.svg layoutId={`thumb-${id}`} className="thumb" viewBox="0 0 100 100" style={{ width: size, height: size, borderRadius: 12 }} transition={spring}>
      <motion.path d={d} className="thumb-path" />
      <motion.circle cx={sx} cy={sy} r="6" className="thumb-start" />
    </motion.svg>
  );
}

/** Profile segment at distance d along a route. */
const segAt = (r: Route, d: number) => r.profile.find((_, i) => d <= (r.cum[i + 1] ?? Infinity)) ?? r.profile[r.profile.length - 1];

function Detail({ route, onBack, drawn }: { route: Route; onBack: () => void; drawn: boolean }) {
  const { playing, play, stop, probe, goAt, routes, select } = useWalks();
  const idx = drawn ? -1 : routes.findIndex((r) => r.id === route.id);
  const page = (step: number) => select(routes[(idx + step + routes.length) % routes.length]);
  const atBest = Math.abs(route.depart - route.bestDepart) < 10;

  // Readout: route averages, or — while scrubbing the chart — the exact spot. Values roll.
  const sidewalk = useTransform(probe, (d) => toDisplay(d < 0 ? route.meanTemp : segAt(route, d).T));
  const road = useTransform(probe, (d) => toDisplay(d < 0 ? route.meanRoadTemp : segAt(route, d).roadT));
  const where = useTransform(probe, (d) => {
    if (d < 0) return "Average for this walk";
    const s = segAt(route, d);
    return `${s.name ?? "Path"} · ${(d / 1000).toFixed(2)} km · ${s.lit > 0.5 ? "sun" : "shade"}`;
  });

  return (
    <motion.div layoutId={`card-${route.id}`} className="route-detail" style={{ borderRadius: 20 }} transition={spring}>
      <div className="detail-top">
        {!drawn && (
          <motion.button className="back" onClick={onBack} aria-label="Back" whileTap={{ scale: 0.9 }}>←</motion.button>
        )}
        <Thumb route={route} id={route.id} size={56} />
        <motion.div layoutId={`text-${route.id}`} className="route-text" transition={spring}>
          <span className="route-name">{route.title}</span>
          <span className="route-meta">
            Leave {formatMinutes(route.depart)} · {Math.round(route.minutes)} min · {(route.lengthM / 1000).toFixed(1)} km
          </span>
        </motion.div>
        {!route.id.startsWith("rec-") && <SaveStar route={route} />}
        {idx >= 0 && routes.length > 1 && (
          <span className="loop-pager" aria-label={`Loop ${idx + 1} of ${routes.length}`}>
            <motion.button whileTap={{ scale: 0.88 }} onClick={() => page(-1)} aria-label="Previous loop">‹</motion.button>
            <span>{idx + 1}/{routes.length}</span>
            <motion.button whileTap={{ scale: 0.88 }} onClick={() => page(1)} aria-label="Next loop">›</motion.button>
          </span>
        )}
      </div>

      <SaveForm route={route} />
      <Blurb id={route.id} />
      <motion.div
        className="detail-body"
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0, transition: { delay: 0.12, ...spring } }}
        exit={{ opacity: 0, transition: { duration: 0.1 } }}
      >
        <div className="readout">
          <motion.span className="readout-where">{where}</motion.span>
          <span className="readout-vals">
            <span className="rv"><small>Sidewalk</small><NumberRoller value={sidewalk} digits={3} signed suffix={DEG} /></span>
            <span className="rv"><small>Road</small><NumberRoller value={road} digits={3} signed suffix={DEG} /></span>
          </span>
        </div>
        <Profile route={route} />

        <div className="when">
          <div className="when-head">
            <strong>When to go</strong>
            <span>closest to 60°F underfoot · tap a time</span>
          </div>
          <DepartChart route={route} onPick={goAt} />
          <div className="detail-actions">
            {atBest ? (
              <span className="detail-facts best-now">✓ Leaving at the best time</span>
            ) : (
              <motion.button className="ghost-btn" whileTap={{ scale: 0.96 }} onClick={() => goAt(route.bestDepart)}>
                Leave at {formatMinutes(route.bestDepart)} instead
              </motion.button>
            )}
            <span className="preview-group">
              <ReverseButton />
              <SpeedButton />
              <motion.button className="preview-btn" whileTap={{ scale: 0.95 }} onClick={playing ? stop : play}>
                {playing ? "Pause" : "Preview walk"}
              </motion.button>
            </span>
          </div>
        </div>
      </motion.div>
    </motion.div>
  );
}

const PW = 300, PH = 70;

/**
 * Pavement temperature along the walk at the time you'd reach each stretch:
 * bars = sidewalk, dashed line = road. Drag across it to read any point (probe dot on map).
 */
function Profile({ route }: { route: Route }) {
  const { walkProgress, probe } = useWalks();
  const svgRef = useRef<SVGSVGElement>(null);
  const all = route.profile.flatMap((p) => [p.T, p.roadT]);
  const lo = Math.min(-3, Math.floor(Math.min(...all)) - 2);
  const hi = Math.max(20, Math.ceil(Math.max(...all)) + 2);
  const yOf = (T: number) => PH - 12 - ((T - lo) / (hi - lo)) * (PH - 18);
  const zeroY = yOf(0);
  const bars = useMemo(() => {
    let prev = 0;
    return route.profile.map((p, i) => {
      const end = route.cum[i + 1] ?? route.lengthM;
      const x = (prev / route.lengthM) * PW;
      const w = Math.max(((end - prev) / route.lengthM) * PW, 0.6);
      prev = end;
      return { x, w, ...p };
    });
  }, [route]);
  const roadD = bars.map((b, i) => `${i ? "L" : "M"}${(b.x + b.w / 2).toFixed(1)},${yOf(b.roadT).toFixed(1)}`).join("");
  const markerX = useTransform(walkProgress, (p) => Math.min(Math.max(p, 0), 1) * PW);
  const markerOpacity = useTransform(walkProgress, (p) => (p >= 0 && p <= 1 ? 1 : 0));
  const probeX = useTransform(probe, (d) => (d < 0 ? 0 : (d / route.lengthM) * PW));
  const probeOpacity = useTransform(probe, (d) => (d < 0 ? 0 : 1));

  const scrub = (e: React.PointerEvent) => {
    const r = svgRef.current!.getBoundingClientRect();
    probe.set(Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1) * route.lengthM);
  };

  return (
    <svg
      ref={svgRef}
      className="profile"
      viewBox={`0 0 ${PW} ${PH}`}
      preserveAspectRatio="none"
      aria-label="Pavement temperature along the walk; drag to inspect"
      onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); scrub(e); }}
      onPointerMove={(e) => e.buttons && scrub(e)}
      onPointerUp={() => probe.set(-1)}
      onPointerCancel={() => probe.set(-1)}
    >
      {bars.map((b, i) => {
        const y = Math.min(yOf(b.T), zeroY);
        const h = Math.max(Math.abs(yOf(b.T) - zeroY), 1);
        return <rect key={i} x={b.x} y={y} width={b.w + 0.3} height={h} fill={tempColor(b.T)} />;
      })}
      {bars.map((b, i) => (b.lit > 0.5 ? <rect key={`s${i}`} x={b.x} y={PH - 5} width={b.w + 0.3} height={3} className="profile-sun" /> : null))}
      <path d={roadD} className="profile-road" />
      <line x1={0} x2={PW} y1={zeroY} y2={zeroY} className="profile-zero" />
      <text x={2} y={zeroY - 3} className="profile-label">{UNIT === "F" ? "32°F" : "0°C"}</text>
      <motion.line y1={0} y2={PH} className="profile-marker" style={{ x: markerX, opacity: markerOpacity }} />
      <motion.line y1={0} y2={PH} className="profile-probe" style={{ x: probeX, opacity: probeOpacity }} />
    </svg>
  );
}

const DW = 300, DH = 54;

/**
 * This exact route scored for every departure time. Bar height = how close the pavement along
 * the way is to ~60 °F, colour = average pavement temperature.
 */
function DepartChart({ route, onPick }: { route: Route; onPick: (t: number) => void }) {
  const data = route.byDeparture;
  if (!data.length) return null;
  const t0 = data[0].t, t1 = data[data.length - 1].t;
  const bw = DW / data.length;
  const xOf = (t: number) => ((t - t0) / Math.max(t1 - t0, 1)) * (DW - bw);
  const best = data.find((d) => d.t === route.bestDepart) ?? data[0];
  return (
    <div className="depart">
      <svg viewBox={`0 0 ${DW} ${DH + 14}`} className="depart-svg" preserveAspectRatio="none">
        {data.map((d, i) => {
          const h = Math.max(d.comfort, 0.04) * DH;
          const isBest = d.t === best.t;
          return (
            <motion.rect
              key={d.t}
              x={xOf(d.t) + 0.6}
              width={bw - 1.2}
              rx={1.5}
              initial={{ height: 0, y: DH }}
              animate={{ height: h, y: DH - h }}
              transition={{ type: "spring", stiffness: 300, damping: 26, delay: i * 0.008 }}
              fill={tempColor(d.meanT)}
              opacity={isBest ? 1 : 0.55}
              className="depart-bar"
              onClick={() => onPick(d.t)}
            >
              <title>{`${formatMinutes(d.t)} · comfort ${Math.round(d.comfort * 100)}% · sidewalk ${fmtTemp(d.meanT)}`}</title>
            </motion.rect>
          );
        })}
        <motion.rect
          className="depart-now"
          y={0}
          width={1.5}
          height={DH}
          animate={{ x: xOf(Math.min(Math.max(route.depart, t0), t1)) + bw / 2 }}
          transition={spring}
        />
        <text x={0} y={DH + 11} className="depart-axis">{formatMinutes(t0)}</text>
        <text x={DW} y={DH + 11} className="depart-axis" textAnchor="end">{formatMinutes(t1)}</text>
      </svg>
      <motion.span
        className="depart-best"
        animate={{ left: `${((xOf(best.t) + bw / 2) / DW) * 100}%` }}
        transition={spring}
      >
        Best {formatMinutes(best.t)}
      </motion.span>
    </div>
  );
}

/** ☆ / ★ in the detail header. Saving asks for a name first (SaveForm); un-saving is instant. */
function SaveStar({ route }: { route: Route }) {
  const { favoriteOf, removeFavorite, mode, select } = useWalks();
  const fav = favoriteOf(route);
  return (
    <motion.button
      className={`save-star ${fav ? "is-saved" : ""}`}
      whileTap={{ scale: 0.85 }}
      aria-label={fav ? `Remove “${fav.name}” from saved walks` : "Save this walk"}
      aria-pressed={!!fav}
      onClick={() => {
        if (fav) {
          removeFavorite(fav.id);
          if (mode === "saved") select(null); // it's no longer in this list
        } else window.dispatchEvent(new CustomEvent("pawpath:save-walk", { detail: route.id }));
      }}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={fav ? "on" : "off"}
          initial={{ scale: 0.3, rotate: -40, opacity: 0 }}
          animate={{ scale: 1, rotate: 0, opacity: 1 }}
          exit={{ scale: 0.3, opacity: 0 }}
          transition={{ type: "spring", stiffness: 520, damping: 22 }}
        >
          {fav ? "★" : "☆"}
        </motion.span>
      </AnimatePresence>
    </motion.button>
  );
}

/** Name-it row that slides open under the detail header when ☆ is tapped. */
function SaveForm({ route }: { route: Route }) {
  const { saveFavorite } = useWalks();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(route.title);
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent).detail !== route.id) return;
      setName(route.title);
      setOpen(true);
    };
    window.addEventListener("pawpath:save-walk", on);
    return () => window.removeEventListener("pawpath:save-walk", on);
  }, [route.id, route.title]);
  useEffect(() => setOpen(false), [route.id]);
  const save = () => {
    saveFavorite(route, name);
    setOpen(false);
  };
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.form
          className="save-form"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ type: "spring", stiffness: 420, damping: 36 }}
          onSubmit={(e) => { e.preventDefault(); save(); }}
        >
          <div className="save-form-row">
            <input
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              onFocus={(e) => e.target.select()}
              onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
              aria-label="Name this walk"
              maxLength={48}
            />
            <button type="button" className="ghost-btn" onClick={() => setOpen(false)}>Cancel</button>
            <button type="submit" className="preview-btn">Save</button>
          </div>
        </motion.form>
      )}
    </AnimatePresence>
  );
}

/** A recommended walk's description, under its header. */
function Blurb({ id }: { id: string }) {
  const { recommended } = useWalks();
  const text = recommended.find((r) => r.id === id)?.blurb;
  return text ? <p className="rec-blurb">{text}</p> : null;
}

const SPEEDS = [0.5, 1, 2, 4];
/** Tap to cycle preview speed. The label rolls in the direction of the change. */
function SpeedButton() {
  const { speed, setSpeed } = useWalks();
  const i = SPEEDS.indexOf(speed);
  const next = SPEEDS[(i + 1) % SPEEDS.length];
  const dir = next > speed ? 1 : -1;
  return (
    <motion.button
      className="speed-btn"
      whileTap={{ scale: 0.9 }}
      onClick={() => setSpeed(next)}
      aria-label={`Preview speed ${speed}×, tap for ${next}×`}
      title="Preview speed"
    >
      <AnimatePresence mode="popLayout" initial={false} custom={dir}>
        <motion.span
          key={speed}
          custom={dir}
          variants={{
            enter: (d: number) => ({ y: d * 14, opacity: 0 }),
            center: { y: 0, opacity: 1 },
            exit: (d: number) => ({ y: d * -14, opacity: 0 }),
          }}
          initial="enter"
          animate="center"
          exit="exit"
          transition={{ type: "spring", stiffness: 520, damping: 34 }}
        >
          {speed === 0.5 ? "½" : speed}×
        </motion.span>
      </AnimatePresence>
    </motion.button>
  );
}

/** Walk it the other way round. The icon spins half a turn each time, like the chevrons on the map. */
function ReverseButton() {
  const { reverse, selected } = useWalks();
  const [turns, setTurns] = useState(0);
  useEffect(() => setTurns(0), [selected?.id]);
  return (
    <motion.button
      className="speed-btn reverse-btn"
      whileTap={{ scale: 0.9 }}
      onClick={() => { setTurns((t) => t + 1); reverse(); }}
      aria-label="Walk it the other way"
      title="Walk it the other way"
    >
      <motion.span animate={{ rotate: turns * 180 }} transition={{ type: "spring", stiffness: 300, damping: 20 }}>⇄</motion.span>
    </motion.button>
  );
}
