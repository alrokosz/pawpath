import { useEffect, useState } from "react";
import { MotionConfig, motion } from "motion/react";
import { MapView } from "./components/MapView";
import { SunDial } from "./components/SunDial";
import { SunStats } from "./components/SunStats";
import { TimeProvider } from "./state/time";
import { DataProvider } from "./state/data";
import { MapProvider } from "./state/map";
import { WalksProvider, useWalks } from "./state/walks";
import { DogProvider } from "./state/dog";
import { DogBadge } from "./components/DogAvatar";
import { PawInspector } from "./components/PawInspector";
import { Sheet, SIDE_QUERY, useMediaQuery } from "./components/Sheet";
import { Walks } from "./components/Walks";
import { CITY } from "./lib/time";
import { useSunShadow } from "./hooks/useSunLight";
import { LEGEND_STOPS } from "./lib/colors";
import { fmtTemp } from "./lib/units";

export default function App() {
  return (
    <MotionConfig reducedMotion="user">
      <MapProvider>
        <TimeProvider>
          <DataProvider>
            <DogProvider>
              <WalksProvider>
                <Shell />
              </WalksProvider>
            </DogProvider>
          </DataProvider>
        </TimeProvider>
      </MapProvider>
    </MotionConfig>
  );
}

function Shell() {
  // Floating UI is lit by the same sun as the map: shadows fall parallel to the building
  // shadows, stretch as the sun drops, and fade out once everything is in shade.
  const headerShadow = useSunShadow(10);
  const [expanded, setExpanded] = useState(false);
  const side = useMediaQuery(SIDE_QUERY);
  const { selected, mode } = useWalks();
  // A route becoming available (picked, or a drawn line matched) opens the sheet to its detail —
  // except a drawing on a phone: you're still working on the map, so the card stays tucked
  // (swipe it up for the details).
  const selectedId = selected?.id;
  useEffect(() => {
    if (selectedId && (side || mode !== "draw")) setExpanded(true);
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <main className="app">
      <MapView />
      <motion.header className="top" style={{ boxShadow: headerShadow }}>
        <div className="top-row">
          <div>
            <h1>Pawpath</h1>
            <p>{CITY.name}</p>
          </div>
        </div>
        <DogBadge />
        <Legend />
        <div className="paw-dock">
          <span id="paw-dock-slot" className="paw-dock-slot" aria-hidden />
          <span>Drag the pin onto a street to paw-test it</span>
        </div>
      </motion.header>
      <PawInspector />
      <Sheet
        expanded={expanded}
        onExpandedChange={setExpanded}
        // Phones: the collapsed sheet is just the dial + the Walks row, so most of the map
        // stays visible; the stats ride in the expandable part. Side panel: everything shows.
        head={
          <>
            <SunDial />
            {side && <SunStats />}
          </>
        }
        body={(grab) => (
          <Walks grab={grab} expanded={expanded} setExpanded={setExpanded} underHead={!side && <SunStats />} />
        )}
      />
    </main>
  );
}

const LEGEND_MIN = -15;
const LEGEND_MAX = 55;

/** Pavement temperature scale; tick marks sit on the paw-safety thresholds. */
function Legend() {
  const pct = (t: number) => ((t - LEGEND_MIN) / (LEGEND_MAX - LEGEND_MIN)) * 100;
  const gradient = `linear-gradient(to right, ${LEGEND_STOPS.filter(([t]) => t <= LEGEND_MAX)
    .map(([t, [r, g, b]]) => `rgb(${r},${g},${b}) ${pct(t).toFixed(1)}%`)
    .join(", ")})`;
  return (
    <div className="legend" aria-label="Pavement temperature color scale">
      <div className="legend-bar" style={{ background: gradient }} />
      <div className="legend-ticks">
        {[0, 52].map((t) => (
          <span key={t} style={{ left: `${pct(t)}%` }}>{fmtTemp(t)}</span>
        ))}
      </div>
    </div>
  );
}
