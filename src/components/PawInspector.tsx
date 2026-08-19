import { LIT } from "../lib/trees";
import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, animate, motion, useMotionValue, useSpring, useTransform, useVelocity } from "motion/react";
import type { Map as MlMap } from "maplibre-gl";
import { useMap } from "../state/map";
import { useData } from "../state/data";
import { useTime } from "../state/time";
import { nearestPiece, pieceAt } from "../lib/exposure";
import { tempColor } from "../lib/colors";
import { SURFACE_LIST, bandOf, type Surface } from "../lib/thermal";
import { DEG, toDisplay, UNIT } from "../lib/units";
import { NumberRoller } from "./Roller";
import type { ExposureResult } from "../workers/exposure.worker";

const SNAP_PX = 40; // a street within this many px of the pin tip gets picked up
const THROW_PX_S = 1600; // released faster than this → it's thrown away, not dropped
const SURFACE_LABEL: Record<Surface, string> = {
  asphalt: "Asphalt", concrete: "Concrete sidewalk", pavers: "Pavers", deck: "Boardwalk", natural: "Grass / path",
};

interface Inspected {
  lngLat: [number, number];
  piece: number;
  /** where the card animates out from, in viewport px */
  origin: { x: number; y: number };
}

type PinState = "docked" | "dragging" | "flying" | "placed";

/**
 * The paw-test pin. It lives in a dock in the header card; drag it onto the map and it reads
 * the pavement under its tip live, snapping to the nearest street. Drop it to open that
 * spot's card; drag it back or flick it away to put it back. Pressing the map itself only
 * ever pans — it never starts a test. All motion is MotionValues; React renders only when
 * the card opens or closes.
 */
export function PawInspector() {
  const mapMV = useMap();
  const { exposure } = useData();
  const { timeOfDay } = useTime();
  const [inspected, setInspected] = useState<Inspected | null>(null);

  // Pin tip position in viewport px.
  const x = useMotionValue(-100), y = useMotionValue(-100);
  // It swings like it's hanging from your finger: tilt follows horizontal velocity.
  const vx = useVelocity(x);
  const tilt = useSpring(useTransform(vx, (v) => Math.max(-28, Math.min(28, -v / 45))), { stiffness: 300, damping: 18 });
  const lift = useMotionValue(0); // 0 docked/placed, 1 held
  const scale = useTransform(lift, [0, 1], [1, 1.12]);
  const shadowOpacity = useTransform(lift, [0, 1], [0, 0.35]);
  // Live reading under the tip (NaN = no street nearby).
  const liveT = useMotionValue(NaN);
  const headColor = useTransform(liveT, (T) => (Number.isFinite(T) ? tempColor(T) : "#1c2233"));
  const label = useTransform(liveT, (T) => (Number.isFinite(T) ? `${Math.round(toDisplay(T))}°` : ""));
  const pawOpacity = useTransform(liveT, (T) => (Number.isFinite(T) ? 0 : 1));
  // Where the reading is coming from (the snapped street point), shown while dragging.
  const snapX = useMotionValue(0), snapY = useMotionValue(0), snapOpacity = useMotionValue(0);

  const st = useRef<{
    state: PinState;
    placed: Inspected | null;
    snap: { piece: number; lngLat: [number, number]; sx: number; sy: number } | null;
    grab: { dx: number; dy: number; id: number } | null;
    /** recent pointer samples, for release velocity */
    trail: { x: number; y: number; t: number }[];
  }>({ state: "docked", placed: null, snap: null, grab: null, trail: [] });
  const pinRef = useRef<HTMLDivElement>(null);

  const dockPoint = () => {
    const slot = document.getElementById("paw-dock-slot")?.getBoundingClientRect();
    // tip sits at the slot's bottom-centre so the head fills the slot
    return slot ? { x: slot.left + slot.width / 2, y: slot.bottom - 1 } : { x: 40, y: 140 };
  };

  const springTo = (to: { x: number; y: number }, opts: { velocity?: { x: number; y: number }; onDone?: () => void } = {}) => {
    const s = { type: "spring" as const, stiffness: 380, damping: 28 };
    animate(x, to.x, { ...s, velocity: opts.velocity?.x ?? 0 });
    animate(y, to.y, { ...s, velocity: opts.velocity?.y ?? 0, onComplete: opts.onDone });
  };

  const dock = (velocity?: { x: number; y: number }) => {
    st.current.state = "flying";
    st.current.placed = null;
    setInspected(null);
    liveT.set(NaN);
    animate(lift, 0, { duration: 0.2 });
    animate(snapOpacity, 0, { duration: 0.15 });
    springTo(dockPoint(), { velocity, onDone: () => { if (st.current.state === "flying") st.current.state = "docked"; } });
  };

  // Read the street under the tip. Returns the snapped street spot, or null if none is close.
  const sense = (tx: number, ty: number) => {
    const map = mapMV.get(), ex = exposure.get();
    if (!map || !ex) return null;
    // only over the map itself — not the header card or the side panel
    const under = document.elementsFromPoint(tx, ty).find((el) => !pinRef.current?.contains(el));
    if (!under?.closest(".map-root")) return null;
    const r = map.getContainer().getBoundingClientRect();
    const ll = map.unproject([tx - r.left, ty - r.top]);
    const p = nearestPiece(ex, [ll.lng, ll.lat]);
    const lngLat: [number, number] = [(ex.pieces[4 * p] + ex.pieces[4 * p + 2]) / 2, (ex.pieces[4 * p + 1] + ex.pieces[4 * p + 3]) / 2];
    const q = map.project(lngLat);
    const sx = r.left + q.x, sy = r.top + q.y;
    if (Math.hypot(sx - tx, sy - ty) > SNAP_PX) return null;
    return { piece: p, lngLat, sx, sy };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (!exposure.get()) return;
    e.preventDefault();
    pinRef.current!.setPointerCapture(e.pointerId);
    st.current.grab = { dx: e.clientX - x.get(), dy: e.clientY - y.get(), id: e.pointerId };
    st.current.trail = [{ x: e.clientX, y: e.clientY, t: e.timeStamp }];
    st.current.state = "dragging";
    x.stop(); y.stop();
    setInspected(null); // picking it back up closes the card; the live reading takes over
    animate(lift, 1, { type: "spring", stiffness: 500, damping: 26 });
    navigator.vibrate?.(8);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const g = st.current.grab;
    if (!g || e.pointerId !== g.id) return;
    const tx = e.clientX - g.dx, ty = e.clientY - g.dy;
    x.set(tx); y.set(ty);
    const tr = st.current.trail;
    tr.push({ x: e.clientX, y: e.clientY, t: e.timeStamp });
    while (tr.length > 2 && e.timeStamp - tr[0].t > 80) tr.shift();
    const snap = sense(tx, ty);
    const had = !!st.current.snap;
    st.current.snap = snap;
    if (snap) {
      liveT.set(pieceAt(exposure.get()!, snap.piece, timeOfDay.get()).T);
      snapX.set(snap.sx); snapY.set(snap.sy);
      if (!had) { animate(snapOpacity, 1, { duration: 0.12 }); navigator.vibrate?.(4); }
    } else if (had) {
      liveT.set(NaN);
      animate(snapOpacity, 0, { duration: 0.12 });
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const g = st.current.grab;
    if (!g || e.pointerId !== g.id) return;
    st.current.grab = null;
    // release velocity over the last ~80ms of pointer movement (px/s)
    const tr = st.current.trail, a = tr[0], b = tr[tr.length - 1];
    const dt = Math.max(b.t - a.t, 1) / 1000;
    const fresh = e.timeStamp - b.t < 60; // a pause before letting go is a drop, not a throw
    const v = fresh ? { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt } : { x: 0, y: 0 };
    const snap = st.current.snap;
    st.current.snap = null;
    // Flicked, or let go away from any street → back to the dock.
    if (!snap || Math.hypot(v.x, v.y) > THROW_PX_S) return dock(v);
    // Dropped on a street: the tip springs onto it and the card opens from there.
    st.current.state = "placed";
    animate(lift, 0, { type: "spring", stiffness: 500, damping: 18 });
    animate(snapOpacity, 0, { duration: 0.2 });
    springTo({ x: snap.sx, y: snap.sy }, { velocity: v });
    const ins = { lngLat: snap.lngLat, piece: snap.piece, origin: { x: snap.sx, y: snap.sy } };
    st.current.placed = ins;
    setInspected(ins);
    navigator.vibrate?.(12);
  };

  useEffect(() => {
    // Park in the dock (and stay there across layout changes).
    const park = () => {
      if (st.current.state !== "docked") return;
      const d = dockPoint();
      x.set(d.x); y.set(d.y);
    };
    park();
    const raf = requestAnimationFrame(park); // after first layout
    window.addEventListener("resize", park);
    // The slot can move without a window resize (header card re-flows, fonts load, breed
    // change): follow it.
    const header = document.getElementById("paw-dock-slot")?.closest(".top");
    const ro = new ResizeObserver(park);
    if (header) ro.observe(header);

    // A placed pin is stuck to its street: follow map moves.
    let map: MlMap | null = null;
    const follow = () => {
      const ins = st.current.placed;
      if (!map || !ins || st.current.state !== "placed") return;
      const r = map.getContainer().getBoundingClientRect();
      const q = map.project(ins.lngLat);
      x.stop(); y.stop();
      x.set(r.left + q.x); y.set(r.top + q.y);
    };
    const close = () => dock();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && st.current.placed) dock(); };
    const attach = (m: MlMap | null) => {
      map = m;
      m?.on("move", follow);
      m?.getContainer().addEventListener("pawpath:close-inspector", close);
    };
    const detach = () => {
      map?.off("move", follow);
      map?.getContainer().removeEventListener("pawpath:close-inspector", close);
    };
    attach(mapMV.get());
    const unsub = mapMV.on("change", (m) => { detach(); attach(m); });
    window.addEventListener("keydown", onKey);

    // Once the data is in, the docked pin gives a little wiggle so you notice it's grabbable.
    const unsubEx = exposure.on("change", (ex) => {
      if (!ex || localStorage.getItem("pawpath.pinUsed") || !pinRef.current) return;
      animate(pinRef.current.querySelector(".paw-pin-body")!, { rotate: [0, -14, 12, -8, 5, 0] }, { duration: 0.9, delay: 0.6 });
    });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", park);
      ro.disconnect();
      window.removeEventListener("keydown", onKey);
      unsub(); unsubEx(); detach();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapMV, exposure]);

  // Map flag while the card is open (a map tap then closes it instead of doing anything else).
  useEffect(() => {
    const m = mapMV.get();
    if (!m) return;
    if (inspected) {
      m.getContainer().dataset.inspectorOpen = "1";
      localStorage.setItem("pawpath.pinUsed", "1");
    } else delete m.getContainer().dataset.inspectorOpen;
  }, [inspected, mapMV]);

  return (
    <>
      {/* where the live reading comes from */}
      <motion.div className="paw-snap" style={{ x: snapX, y: snapY, opacity: snapOpacity, translateX: "-50%", translateY: "-50%" }} aria-hidden />
      <motion.div
        ref={pinRef}
        className="paw-pin"
        style={{ x, y }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        role="button"
        aria-label="Paw-test pin: drag onto a street to check its temperature"
      >
        <motion.span className="paw-pin-shadow" style={{ opacity: shadowOpacity }} />
        <motion.div className="paw-pin-body" style={{ rotate: tilt, scale }}>
          <motion.span className="paw-pin-head" style={{ backgroundColor: headColor }}>
            <motion.span className="paw-pin-paw" style={{ opacity: pawOpacity }}>🐾</motion.span>
            <motion.span className="paw-pin-temp">{label}</motion.span>
          </motion.span>
          <motion.span className="paw-pin-tip" style={{ borderTopColor: headColor }} />
        </motion.div>
      </motion.div>
      <AnimatePresence>
        {inspected && exposure.get() && (
          <InspectorCard key={`${inspected.lngLat.join(",")}`} ins={inspected} exposure={exposure.get()!} onClose={() => dock()} />
        )}
      </AnimatePresence>
    </>
  );
}

const CW = 300, CH = 78;

function InspectorCard({ ins, exposure, onClose }: { ins: Inspected; exposure: ExposureResult; onClose: () => void }) {
  const { timeOfDay, sun } = useTime();
  const nS = exposure.steps.length;
  const surface = SURFACE_LIST[exposure.surface[ins.piece]];

  // Card placement: above the press point if there's room, else below; clamped to the viewport.
  const width = Math.min(340, window.innerWidth - 24);
  const left = Math.min(Math.max(ins.origin.x - width / 2, 12), window.innerWidth - width - 12);
  // (above clears the pin's head, which stands ~44px over its tip, so the pin stays grabbable)
  const above = ins.origin.y > 360;
  const style = above ? { left, width, bottom: window.innerHeight - ins.origin.y + 54 } : { left, width, top: ins.origin.y + 16 };
  const originX = `${ins.origin.x - left}px`;

  // Day series for this spot (display units), daylight window only.
  const series = useMemo(() => {
    const pts: { t: number; T: number; lit: number }[] = [];
    for (let s = 0; s < nS; s++) {
      const t = exposure.steps[s];
      if (t < sun.sunrise - 30 || t > sun.sunset + 60) continue;
      pts.push({ t, T: toDisplay(exposure.temp[ins.piece * nS + s]), lit: exposure.sunlit[ins.piece * nS + s] / LIT });
    }
    return pts;
  }, [exposure, ins.piece, nS, sun]);

  const t0 = series[0].t, t1 = series[series.length - 1].t;
  const freezing = toDisplay(0);
  const lo = Math.min(...series.map((p) => p.T), freezing) - 3;
  const hi = Math.max(...series.map((p) => p.T), freezing) + 3;
  const xOf = (t: number) => ((t - t0) / (t1 - t0)) * CW;
  const yOf = (T: number) => 6 + (1 - (T - lo) / (hi - lo)) * (CH - 18);
  const d = series.map((p, i) => `${i ? "L" : "M"}${xOf(p.t).toFixed(1)},${yOf(p.T).toFixed(1)}`).join("");

  // Live readouts on the shared clock.
  const now = useTransform(timeOfDay, (t) => pieceAt(exposure, ins.piece, t));
  const nowT = useTransform(now, (p) => toDisplay(p.T));
  const dotX = useTransform(timeOfDay, (t) => xOf(Math.min(Math.max(t, t0), t1)));
  const dotY = useTransform(nowT, yOf);
  const dotFill = useTransform(now, (p) => tempColor(p.T));
  const status = useTransform(now, (p) => {
    const b = bandOf(p.T);
    const where = p.lit > 0.5 ? "in sun" : "in shade";
    const band =
      b === "too-hot" ? "Too hot for paws" : b === "hot" ? "Hot — keep it brief" :
      b === "comfortable" ? "Comfortable" : b === "freezing" ? "Below freezing — may be icy" : "Painfully cold";
    return `${band} · ${where}`;
  });
  const roadText = useTransform(timeOfDay, (t): string => {
    if (surface === "asphalt") return "";
    const { i, k } = (() => {
      const s0 = exposure.steps[0], dt = exposure.steps[1] - s0;
      const f = Math.min(Math.max((t - s0) / dt, 0), nS - 1.001);
      return { i: Math.floor(f), k: f - Math.floor(f) };
    })();
    const R = exposure.tempRoad[ins.piece * nS + i] * (1 - k) + exposure.tempRoad[ins.piece * nS + i + 1] * k;
    return `Road next to it: ${Math.round(toDisplay(R))}${DEG}`;
  });
  const handTest = useTransform(now, (p): string =>
    p.T >= 52 ? "7-second hand test: fails fast" :
    p.T >= 43 ? "7-second hand test: borderline" :
    p.T < 0 ? "Hand test: cold to the touch" : "7-second hand test: passes",
  );

  return (
    <motion.div
      className="inspector"
      style={{ ...style, transformOrigin: `${originX} ${above ? "100%" : "0%"}` }}
      initial={{ opacity: 0, scale: 0.4, filter: "blur(6px)" }}
      animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
      exit={{ opacity: 0, scale: 0.6, filter: "blur(4px)", transition: { duration: 0.16 } }}
      transition={{ type: "spring", stiffness: 420, damping: 30 }}
      role="dialog"
      aria-label="Pavement at this spot"
    >
      <div className="insp-head">
        <span className="insp-surface">{SURFACE_LABEL[surface]}</span>
        <button className="insp-close" onClick={onClose} aria-label="Close">×</button>
      </div>
      <div className="insp-temp">
        <NumberRoller value={nowT} digits={3} signed suffix={DEG} className="insp-big" />
        <span className="insp-side">
          <motion.span className="insp-status">{status}</motion.span>
          <motion.span className="insp-road">{roadText}</motion.span>
        </span>
      </div>
      <svg className="insp-chart" viewBox={`0 0 ${CW} ${CH}`} preserveAspectRatio="none">
        {series.map((p, i) =>
          p.lit > 0.5 && i < series.length - 1 ? (
            <rect key={i} x={xOf(p.t)} y={CH - 6} width={xOf(series[i + 1].t) - xOf(p.t) + 0.5} height={4} className="insp-sun" />
          ) : null,
        )}
        <line x1={0} x2={CW} y1={yOf(freezing)} y2={yOf(freezing)} className="insp-freeze" />
        <text x={3} y={yOf(freezing) - 3} className="insp-label">{UNIT === "F" ? "32°F" : "0°C"}</text>
        <motion.path
          d={d}
          className="insp-line"
          initial={{ pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 0.8, ease: [0.22, 1, 0.36, 1], delay: 0.1 }}
        />
        <motion.line y1={0} y2={CH - 8} className="insp-now" style={{ x: dotX }} />
        <motion.circle r={4.5} className="insp-dot" style={{ x: dotX, y: dotY, fill: dotFill }} />
      </svg>
      <p className="insp-note">
        <motion.span>{handTest}</motion.span>. Yellow = in sun; pavement holds heat after the sun moves on.
      </p>
    </motion.div>
  );
}
