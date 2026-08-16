import { tuckSheet } from "./Sheet";
import { useEffect, useRef, type RefObject } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useMap } from "../state/map";
import { useWalks } from "../state/walks";
import type { RouteOverlay } from "../map/RouteOverlay";

/**
 * Draw mode: a transparent surface over the map that turns a drag into ink. One stroke =
 * one walk: where you put the pen down is the start, where you lift it is the end (finish
 * near the start for a loop). The worker then matches the ink to real sidewalks.
 *
 * The pen/hand toggle lets you pan the map without leaving draw mode; the wheel still zooms.
 */
export function DrawSurface({ overlay }: { overlay: RefObject<RouteOverlay | null> }) {
  const mapMV = useMap();
  const { mode, pen, setPen, stroke, setStroke, select } = useWalks();
  const pts = useRef<[number, number][]>([]);
  const last = useRef<{ x: number; y: number } | null>(null);
  const active = mode === "draw" && pen;

  // Esc: abandon the stroke in progress, or throw away the finished drawing.
  useEffect(() => {
    if (mode !== "draw") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (last.current) {
        last.current = null;
        overlay.current?.setInk(null);
      } else if (stroke) setStroke(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode, stroke, setStroke, overlay]);

  const at = (e: React.PointerEvent): [number, number] => {
    const map = mapMV.get()!;
    const r = map.getContainer().getBoundingClientRect();
    const p = map.unproject([e.clientX - r.left, e.clientY - r.top]);
    return [p.lng, p.lat];
  };

  return (
    <>
      {active && (
        <div
          className="draw-surface"
          onPointerDown={(e) => {
            if (e.button !== 0 || !e.isPrimary) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            tuckSheet();
            select(null);
            pts.current = [at(e)];
            last.current = { x: e.clientX, y: e.clientY };
            overlay.current?.setInk(pts.current);
          }}
          onPointerMove={(e) => {
            if (!last.current || !e.isPrimary) return;
            // getCoalescedEvents gives the full-rate pointer path (smoother ink on fast strokes)
            const evs = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
            for (const ev of evs.length ? evs : [e.nativeEvent]) {
              if (Math.hypot(ev.clientX - last.current.x, ev.clientY - last.current.y) < 4) continue;
              last.current = { x: ev.clientX, y: ev.clientY };
              pts.current.push(at(ev as unknown as React.PointerEvent));
            }
            overlay.current?.setInk([...pts.current]);
          }}
          onPointerUp={() => {
            if (!last.current) return;
            last.current = null;
            if (pts.current.length < 4) return overlay.current?.setInk(null); // a tap, not a line
            overlay.current?.setInkPending();
            // A finger/mouse line is maybe ±12 px off what you meant; in metres that depends on zoom.
            const map = mapMV.get()!;
            const lat = map.getCenter().lat;
            const metresPerPx = (40_075_016.686 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom());
            setStroke(pts.current, metresPerPx * 12);
          }}
          onPointerCancel={() => {
            last.current = null;
            overlay.current?.setInk(null);
          }}
          onWheel={(e) => {
            const map = mapMV.get();
            if (!map) return;
            const r = map.getContainer().getBoundingClientRect();
            const around = map.unproject([e.clientX - r.left, e.clientY - r.top]);
            map.zoomTo(map.getZoom() - e.deltaY * 0.003, { around, duration: 0 });
          }}
        />
      )}

      <AnimatePresence>
        {mode === "draw" && (
          <motion.div
            className="pen-toggle"
            initial={{ opacity: 0, y: -10, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.9 }}
            transition={{ type: "spring", stiffness: 420, damping: 30 }}
          >
            <AnimatePresence mode="wait" initial={false}>
              <motion.span
                key={pen ? "draw" : stroke ? "adjust" : "pan"}
                className="pen-hint"
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.15 }}
              >
                {pen ? "Drag from start to finish" : stroke ? "Drag the route to adjust it" : "Moving the map"}
              </motion.span>
            </AnimatePresence>
            <div className="chips" role="radiogroup" aria-label="Map drag mode">
              {([["draw", "✏️ Draw"], ["pan", "✋ Move"]] as const).map(([id, label]) => {
                const on = (id === "draw") === pen;
                return (
                  <button key={id} role="radio" aria-checked={on} className={`chip ${on ? "on" : ""}`} onClick={() => setPen(id === "draw")}>
                    {on && <motion.span layoutId="pill-pen" className="chip-pill" transition={{ type: "spring", stiffness: 420, damping: 38 }} />}
                    <span className="chip-label">{label}</span>
                  </button>
                );
              })}
              <AnimatePresence>
                {stroke && (
                  <motion.button
                    key="clear"
                    className="chip pen-clear"
                    onClick={() => setStroke(null)}
                    initial={{ opacity: 0, width: 0 }}
                    animate={{ opacity: 1, width: "auto" }}
                    exit={{ opacity: 0, width: 0 }}
                    transition={{ type: "spring", stiffness: 420, damping: 36 }}
                  >
                    <span className="chip-label">✕ Clear</span>
                  </motion.button>
                )}
              </AnimatePresence>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
}
