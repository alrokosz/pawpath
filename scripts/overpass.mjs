// Shared by the fetch scripts: the area we model, and a patient Overpass client.

// south, west, north, east. North Loop plus everywhere a North Loop dog walk plausibly
// goes: Boom Island, Nicollet Island, both ends of the Plymouth and Hennepin Ave bridges and
// the east-bank river paths. (Ways are joined into a network only if both ends are in here —
// a bridge whose far side is cut off is a bridge to nowhere for the router.)
// Bounding box of the walking area (scripts/area.mjs); results are clipped to the area itself.
export { AREA_BBOX as BBOX } from "./area.mjs";

const ENDPOINTS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"];

export async function overpass(q) {
  let wait = 2000;
  for (let attempt = 0; attempt < 6; attempt++) {
    const url = ENDPOINTS[attempt % ENDPOINTS.length];
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "pawpath-dev-script" },
      body: "data=" + encodeURIComponent(q),
      signal: AbortSignal.timeout(60_000), // a server that never answers shouldn't hang us forever
    }).catch((e) => ({ ok: false, status: String(e) }));
    if (res.ok) {
      const text = await res.text();
      if (text.startsWith("{")) return JSON.parse(text); // overloaded servers sometimes send HTML with 200
    }
    console.warn(`${url} → ${res.status}; retrying in ${wait / 1000}s`);
    await new Promise((r) => setTimeout(r, wait));
    wait *= 2;
  }
  throw new Error("Overpass unavailable");
}
