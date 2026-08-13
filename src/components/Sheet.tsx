import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  animate,
  motion,
  useDragControls,
  useMotionTemplate,
  useMotionValue,
  useMotionValueEvent,
  type PanInfo,
} from "motion/react";
import { useMap } from "../state/map";
import { velocityOf } from "../lib/motion";
import { useSkyColor, useSunShadow } from "../hooks/useSunLight";

const PEEK = 58; // px of the body that stays visible when collapsed (the "Walks" row)
/** Wide screens get a docked side panel instead of a bottom sheet (keep in sync with index.css). */
export const SIDE_QUERY = "(min-width: 900px) and (min-height: 560px)";
const SIDE_W = 400, SIDE_GAP = 12;

/** Ask the phone sheet to tuck down out of the way (drawing, adjusting a route on the map). */
export const tuckSheet = () => window.dispatchEvent(new Event("pawpath:tuck"));

export function useMediaQuery(q: string) {
  // (no window when prerendering at build time: render the phone layout; CSS covers desktop)
  const [match, setMatch] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => {
    const mql = window.matchMedia(q);
    const on = () => setMatch(mql.matches);
    mql.addEventListener("change", on);
    return () => mql.removeEventListener("change", on);
  }, [q]);
  return match;
}

/**
 * Phone bottom sheet with three snap points:
 *   min  — just the time + verdict line; the dial tucks below the screen edge. The sheet drops
 *          here by itself when you pan or zoom the map (you're looking at the map, not the card).
 *   rest — dial + the Walks row.
 *   open — everything (loops list, route detail).
 * Dragging is started only from grab areas (via dragControls), so the sun dial never fights it.
 *
 * The map's bottom padding follows the sheet, but only once it settles, and with the camera
 * compensated so the map itself never moves: while you handle the card, the card has focus.
 */
export function Sheet({
  head,
  body,
  expanded,
  onExpandedChange,
}: {
  head: ReactNode;
  body: (grab: (e: React.PointerEvent) => void) => ReactNode;
  expanded: boolean;
  onExpandedChange: (v: boolean) => void;
}) {
  const sheetRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [collapsedY, setCollapsedY] = useState(0);
  /** how far below "rest" the min state sits (px) */
  const [minDrop, setMinDrop] = useState(0);
  const [minimized, setMinimized] = useState(false);
  const y = useMotionValue(0);
  const side = useMediaQuery(SIDE_QUERY);
  const controls = useDragControls();
  const mapMV = useMap();
  const shadow = useSunShadow(18);
  const sky = useSkyColor();
  const background = useMotionTemplate`linear-gradient(to top, color-mix(in oklch, ${sky} 40%, white) 0%, rgba(255,255,255,0.94) 45%)`;
  // Phones: lighter glass at the top so the map shows through behind the dial.
  const glass = useMotionTemplate`linear-gradient(to top, color-mix(in oklch, ${sky} 40%, white) 0%, rgba(255,255,255,0.9) 55%, rgba(255,255,255,0.8) 100%)`;

  // Layout: the phone sheet is anchored by its TOP edge, at the collapsed resting spot, and y
  // pulls it up (0 = collapsed, -collapsedY = fully open). Content arriving later (loops,
  // readings) then grows downward behind the screen edge instead of shoving the sheet's top
  // up — so nothing visibly jumps, and there's no layout shift; opening is transform-only.
  const collapsedRef = useRef(0);
  useLayoutEffect(() => {
    const body = bodyRef.current!, sheet = sheetRef.current!;
    const measure = () => {
      const c = Math.max(0, body.offsetHeight - PEEK);
      collapsedRef.current = c;
      // resting height on screen = everything except the hidden part of the body
      sheet.style.setProperty("--sheet-rest", `${sheet.offsetHeight - c}px`);
      setCollapsedY(c);
      // min: keep everything above the dial (handle, time, verdict) on screen
      const dial = sheet.querySelector<SVGElement>(".dial-svg");
      const keep = dial ? dial.getBoundingClientRect().top - sheet.getBoundingClientRect().top : 90;
      setMinDrop(Math.max(0, sheet.offsetHeight - c - keep - 4));
    };
    measure(); // before the first paint
    const ro = new ResizeObserver(measure);
    ro.observe(body);
    ro.observe(sheet);
    return () => ro.disconnect();
  }, []);

  // Snap to the requested state whenever it (or the measured size) changes.
  const first = useRef(true);
  useLayoutEffect(() => {
    const target = side ? 0 : expanded ? -collapsedY : minimized ? minDrop : 0;
    if (first.current) {
      y.set(target);
      first.current = false;
      return;
    }
    if (y.get() === target) return;
    animate(y, target, { type: "spring", stiffness: 420, damping: 40, velocity: velocityOf(y) });
  }, [expanded, collapsedY, y, side, minimized, minDrop]);

  // Something on the map needs the screen (drawing, adjusting a route): tuck down.
  useEffect(() => {
    if (side) return;
    const onTuck = () => {
      setMinimized(true);
      if (expanded) onExpandedChange(false);
    };
    window.addEventListener("pawpath:tuck", onTuck);
    return () => window.removeEventListener("pawpath:tuck", onTuck);
  });

  // Opening the sheet (e.g. picking Loops) always lifts it out of the min state.
  useEffect(() => {
    if (expanded) setMinimized(false);
  }, [expanded]);

  // You pan or zoom the map → you're looking at the map: tuck the card down.
  useEffect(() => {
    const map = mapMV.get();
    if (!map || side) return;
    const onUser = (e: { originalEvent?: Event }) => {
      if (!e.originalEvent) return; // ignore programmatic camera moves (route framing, playback)
      setMinimized(true);
      if (expanded) onExpandedChange(false);
    };
    map.on("dragstart", onUser);
    map.on("zoomstart", onUser);
    return () => {
      map.off("dragstart", onUser);
      map.off("zoomstart", onUser);
    };
  });

  // Sheet position → map padding, every frame.
  const syncPadding = () => {
    const map = mapMV.get();
    const sheet = sheetRef.current;
    if (!map || !sheet) return;
    if (side) {
      document.documentElement.removeAttribute("data-sheet-tall");
      // Docked on the right: keep routes/the dog centred in the map area left of the panel.
      map.setPadding({ top: 20, bottom: 20, left: 0, right: SIDE_W + SIDE_GAP * 2 });
      return;
    }
    const visible = Math.max(0, sheet.offsetHeight - collapsedRef.current - y.get());
    if (!Number.isFinite(visible)) return;
    document.documentElement.style.setProperty("--sheet-visible", `${visible}px`);
    // a tall sheet (phones) leaves no room for floating map controls
    document.documentElement.toggleAttribute("data-sheet-tall", !side && visible > window.innerHeight * 0.55);
    // Map padding only once the sheet has come to rest (see applyPadding).
    clearTimeout(settle.current);
    settle.current = window.setTimeout(() => applyPadding(visible), 120);
  };
  const settle = useRef(0);
  /** Set the map's bottom padding without moving the map: re-centre on whatever is already at
   *  the new padded centre, so the picture stays put and only future framing uses the padding. */
  const applyPadding = (visible: number) => {
    const map = mapMV.get();
    if (!map) return;
    const bottom = Math.round(visible + 12), top = 70;
    const cur = map.getPadding();
    if (Math.abs((cur.bottom ?? 0) - bottom) < 2 && cur.top === top) return;
    if (map.isMoving()) return void (settle.current = window.setTimeout(() => applyPadding(visible), 120));
    const { clientWidth: w, clientHeight: h } = map.getContainer();
    const center = map.unproject([w / 2, (top + h - bottom) / 2]);
    map.jumpTo({ center, padding: { top, bottom, left: 0, right: 0 } });
  };
  useMotionValueEvent(y, "change", syncPadding);
  useMotionValueEvent(mapMV, "change", syncPadding);
  useEffect(syncPadding, [side]); // eslint-disable-line react-hooks/exhaustive-deps

  const dragFrom = useRef(0);
  const onDragEnd = (_: unknown, info: PanInfo) => {
    // Project where a flick would carry the sheet, then pick the nearer snap point.
    const vy = Number.isFinite(info.velocity.y) ? info.velocity.y : 0;
    const snaps = [-collapsedY, 0, minDrop].filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => a - b);
    // A flick always moves one stop in its direction, from wherever the drag started, so a
    // short swipe on the handle is enough. Slow drags settle on the nearest stop.
    const FLICK = 250; // px/s
    let pick: number;
    if (Math.abs(vy) > FLICK) {
      const from = dragFrom.current;
      const i = snaps.reduce((best, v, k) => (Math.abs(v - from) < Math.abs(snaps[best] - from) ? k : best), 0);
      pick = snaps[Math.min(Math.max(i + (vy < 0 ? -1 : 1), 0), snaps.length - 1)];
    } else {
      const at = y.get();
      pick = snaps.reduce((a, b) => (Math.abs(b - at) < Math.abs(a - at) ? b : a));
    }
    const open = pick === -collapsedY, min = pick === minDrop && minDrop > 0;
    if (open === expanded && min === minimized) {
      animate(y, pick, { type: "spring", stiffness: 420, damping: 40, velocity: vy });
    }
    setMinimized(min);
    onExpandedChange(open);
  };

  return (
    <motion.section
      ref={sheetRef}
      className={`panel ${side ? "side" : "sheet"}`}
      style={{ y, boxShadow: shadow, background: side ? background : glass }}
      drag={side ? false : "y"}
      dragListener={false}
      dragControls={controls}
      dragConstraints={{ top: -collapsedY, bottom: minDrop }}
      dragElastic={{ top: 0.06, bottom: 0.25 }}
      dragMomentum={false}
      // the stop the card is *at* (its state), not its pixel position, which may be mid-spring or
      // mid-resize when a quick second swipe starts
      onDragStart={() => (dragFrom.current = expanded ? -collapsedY : minimized ? minDrop : 0)}
      onDragEnd={onDragEnd}
      // Tucked down: touching the visible strip brings the dial back (and the touch still
      // reaches whatever it hit — e.g. the Now button).
      onPointerDownCapture={(e) =>
        minimized && !side && !(e.target as Element).closest(".sheet-grab, .walks-head") && setMinimized(false)
      }
    >
      {!side && (
        <div className="sheet-grab" onPointerDown={(e) => controls.start(e)}>
          <span className="sheet-handle" />
        </div>
      )}
      {head}
      <div ref={bodyRef} className="sheet-body">
        {body((e) => !side && controls.start(e))}
      </div>
    </motion.section>
  );
}
