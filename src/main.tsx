import { Profiler, StrictMode, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// The root may hold the build-time prerender (scripts/prerender.mjs). We mount fresh over it
// rather than hydrating: the prerender's clock, sun and readings are from build time and would
// never match, and React swaps identical-looking markup in a single commit (no blank frame).
const root = document.getElementById('root')!
/** Drops the prerender flag in the same commit that replaces the prerendered markup. */
function Mounted() {
  useLayoutEffect(() => { root.removeAttribute('data-prerender'); root.removeAttribute('data-waking') }, [])
  return null
}
createRoot(root).render(
  <StrictMode>
    {/* Dev-only commit counter: proves scrubbing the dial causes zero React commits.
        Read it in the console with `__commits`. */}
    <Profiler id="app" onRender={() => { (window as any).__commits = ((window as any).__commits ?? 0) + 1 }}>
      <App />
      <Mounted />
    </Profiler>
  </StrictMode>,
)
