// Fetches North Loop (Minneapolis) building footprints + heights from OSM via Overpass
// and writes a compact JSON file the app loads at runtime.
// Usage: node scripts/fetch-buildings.mjs
import { writeFile } from "node:fs/promises";
import { BBOX, overpass } from "./overpass.mjs";
import { inArea } from "./area.mjs";

const query = `[out:json][timeout:180];way["building"](${BBOX.join(",")});out geom tags;`;

const LEVEL_HEIGHT = 3.6; // m per storey (warehouse conversions run tall)
const DEFAULT_HEIGHT = 12; // m, when OSM has no height info

function parseHeight(tags) {
  const h = parseFloat(tags.height ?? tags["building:height"]);
  if (Number.isFinite(h) && h > 0) return { h, src: "height" };
  const lv = parseFloat(tags["building:levels"]);
  if (Number.isFinite(lv) && lv > 0) return { h: lv * LEVEL_HEIGHT + 1, src: "levels" };
  if (["garage", "garages", "shed", "kiosk", "roof"].includes(tags.building)) return { h: 4, src: "type" };
  return { h: DEFAULT_HEIGHT, src: "default" };
}

const json = await overpass(query);

const counts = { height: 0, levels: 0, type: 0, default: 0 };
const buildings = [];
for (const el of json.elements) {
  if (el.type !== "way" || !el.geometry || el.geometry.length < 4) continue;
  const { h, src } = parseHeight(el.tags ?? {});
  counts[src]++;
  const ring = el.geometry.map((p) => [+p.lon.toFixed(6), +p.lat.toFixed(6)]);
  if (!ring.some(inArea)) continue;
  buildings.push({ id: el.id, h: +h.toFixed(1), ring });
}

await writeFile(
  new URL("../public/data/north-loop-buildings.json", import.meta.url),
  JSON.stringify({ bbox: BBOX, fetched: new Date().toISOString(), buildings })
);
console.log(`wrote ${buildings.length} buildings; height sources:`, counts);
