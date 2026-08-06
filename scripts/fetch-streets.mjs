// Fetches walkable ways in the North Loop from OSM via Overpass → public/data/north-loop-streets.json
// Usage: node scripts/fetch-streets.mjs
import { connectGaps } from "./connect-gaps.mjs";
import { BBOX, overpass } from "./overpass.mjs";
import { clipLine } from "./area.mjs";
import { writeFile } from "node:fs/promises";

const WALKABLE = [
  "footway", "pedestrian", "path", "living_street", "residential", "service",
  "tertiary", "secondary", "primary", "unclassified", "cycleway", "steps",
];
const query = `[out:json][timeout:180];
way["highway"~"^(${WALKABLE.join("|")})$"](${BBOX.join(",")});
out geom tags;`;

// What a dog's paws actually touch. Roads without sidewalk tagging are assumed to have
// concrete sidewalks (the norm in Minneapolis); footways default to concrete too.
function surfaceOf(tags) {
  const s = (tags.surface ?? "").toLowerCase();
  if (["asphalt"].includes(s)) return "asphalt";
  if (["concrete", "concrete:plates", "concrete:lanes"].includes(s)) return "concrete";
  if (["paving_stones", "sett", "bricks", "brick", "cobblestone", "unhewn_cobblestone"].includes(s)) return "pavers";
  if (["wood", "metal"].includes(s)) return "deck";
  if (["grass", "dirt", "ground", "earth", "gravel", "fine_gravel", "compacted", "unpaved", "mulch", "woodchips"].includes(s)) return "natural";
  if (["footway", "pedestrian", "steps"].includes(tags.highway)) return "concrete";
  if (tags.highway === "path" || tags.highway === "cycleway") return "asphalt";
  return "concrete"; // street → you'll be on the (concrete) sidewalk
}

const json = await overpass(query);

const counts = {};
const ways = [];
const namedRoads = []; // every named road (kept or not), for naming unnamed sidewalks
for (const el of json.elements) {
  if (el.type !== "way" || !el.geometry || el.geometry.length < 2) continue;
  const tags = el.tags ?? {};
  if (tags.access === "private") continue;
  if (tags.name && !["footway", "path", "steps", "cycleway"].includes(tags.highway)) {
    namedRoads.push({ name: tags.name, line: el.geometry.map((p) => [p.lon, p.lat]) });
  }
  // Where sidewalks are mapped as their own ways, drop the road centreline: the dog walks
  // on the sidewalk, and drawing both would double every street.
  const separate = [tags.sidewalk, tags["sidewalk:both"], tags["sidewalk:left"], tags["sidewalk:right"]]
    .some((v) => v === "separate");
  if (separate && !["footway", "pedestrian", "path", "steps"].includes(tags.highway)) {
    counts.skippedRoadWithSeparateSidewalks = (counts.skippedRoadWithSeparateSidewalks ?? 0) + 1;
    continue;
  }
  if (tags.highway === "service" && ["parking_aisle", "drive-through"].includes(tags.service)) continue;
  const surface = surfaceOf(tags);
  counts[surface] = (counts[surface] ?? 0) + 1;
  ways.push({
    id: el.id,
    kind: tags.highway,
    surface,
    name: tags.name ?? null,
    // Park paths / trails / plazas — not a sidewalk beside traffic. Draw-mode matching
    // prefers these when your line is ambiguous.
    offStreet:
      ["path", "cycleway", "pedestrian", "track", "bridleway"].includes(tags.highway) ||
      (tags.highway === "footway" && !["sidewalk", "crossing", "traffic_island"].includes(tags.footway)),
    line: el.geometry.map((p) => [+p.lon.toFixed(6), +p.lat.toFixed(6)]),
  });
}

// Sidewalks are usually mapped without a name. Borrow the name of the nearest named road
// running alongside (within ~25 m) so routes can be described as "N Washington Ave & …".
const kx = Math.cos((44.99 * Math.PI) / 180) * 111_320, ky = 111_320;
function distToLine([x, y], line) {
  let best = Infinity;
  for (let i = 0; i < line.length - 1; i++) {
    const ax = line[i][0] * kx, ay = line[i][1] * ky, bx = line[i + 1][0] * kx, by = line[i + 1][1] * ky;
    const px = x * kx, py = y * ky;
    const dx = bx - ax, dy = by - ay;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(px - (ax + t * dx), py - (ay + t * dy)));
  }
  return best;
}
let borrowed = 0;
for (const w of ways) {
  if (w.name) continue;
  const mid = w.line[Math.floor(w.line.length / 2)];
  let best = null, bd = 25;
  for (const r of namedRoads) {
    const d = distToLine(mid, r.line);
    if (d < bd) { bd = d; best = r.name; }
  }
  if (best) { w.name = best; borrowed++; }
}
counts.namesBorrowedFromRoads = borrowed;
// Keep only what's inside the walking area (before gap-connecting, so no bridges to nowhere).
const clipped = ways.flatMap((w) => clipLine(w.line).map((line) => ({ ...w, line })));
ways.length = 0;
ways.push(...clipped);
counts.gapConnectors = connectGaps(ways);

await writeFile(
  new URL("../public/data/north-loop-streets.json", import.meta.url),
  JSON.stringify({ bbox: BBOX, fetched: new Date().toISOString(), ways }),
);
console.log(`wrote ${ways.length} ways; surfaces:`, counts);
