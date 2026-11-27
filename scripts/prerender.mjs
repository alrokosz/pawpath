// Replaces the hand-written skeleton in dist/index.html with the real app's first frame,
// rendered by React at build time (src/entry-server.tsx → dist-ssr/).
// Run after `vite build` and `vite build --ssr src/entry-server.tsx --outDir dist-ssr`.
import { readFile, rm, writeFile } from "node:fs/promises";

const BASE = process.env.PAWPATH_BASE ?? "/"; // same as vite.config.ts

const { render } = await import(new URL("../dist-ssr/entry-server.js", import.meta.url));
const html = render();
const file = new URL("../dist/index.html", import.meta.url);
const page = await readFile(file, "utf8");
const out = page.replace(/<div id="root"><!--app-->[\s\S]*?<!--\/app--><\/div>/, `<div id="root" data-prerender>${html}</div>`);
if (out === page) throw new Error("prerender: skeleton markers not found in dist/index.html");

// The first frame is pure HTML + CSS, so let it paint before the app's JS even starts: swap the
// entry <script src> for a loader that requests it once the browser reports the first paint
// (two frames later, so the paint is really on screen), with a short fallback for tabs that
// open in the background and don't paint. Otherwise the JS download and evaluation compete
// with — and on slow phones delay — that first paint.
const entry = /<script type="module" crossorigin src="([^"]+)"><\/script>/;
const m = out.match(entry);
if (!m) throw new Error("prerender: entry script not found");
const final = out.replace(
  entry,
  `<script type="module">
let started = false;
const go = () => {
  if (started) return;
  started = true;
  const json = (u) => fetch(u).then((r) => r.json());
  window.__pawpathData = { streets: json("${BASE}data/north-loop-streets.json"), buildings: json("${BASE}data/north-loop-buildings.json"), trees: json("${BASE}data/north-loop-trees.json") };
  import(${JSON.stringify(m[1])});
};
// Taps before the app has taken over can't do anything yet: say so (cleared when React mounts).
const root = document.getElementById("root");
root.addEventListener("pointerdown", () => root.hasAttribute("data-prerender") && root.setAttribute("data-waking", ""), true);
const afterPaint = () => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(go)));
try {
  new PerformanceObserver((list) => {
    if (list.getEntriesByName("first-contentful-paint").length) afterPaint();
  }).observe({ type: "paint", buffered: true });
} catch { afterPaint(); }
setTimeout(go, 600);
</script>`,
);
await writeFile(file, final);
await rm(new URL("../dist-ssr", import.meta.url), { recursive: true, force: true });
console.log(`prerendered ${(html.length / 1024).toFixed(1)} KB of HTML into dist/index.html`);
