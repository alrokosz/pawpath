import { renderToString } from "react-dom/server";
import App from "./App";

/** Build-time prerender (scripts/prerender.mjs): the app's first frame as static HTML, so real
 *  content paints before any JS has run. The client then mounts fresh over it (main.tsx). */
export function render() {
  return renderToString(<App />);
}
