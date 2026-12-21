/**
 * Script-tag entry for sites not built with React (Astro, Webflow, WordPress, static HTML).
 * The `crrt.js` bundle carries its own React, so a page only needs:
 *
 *   <script src="https://cdn.jsdelivr.net/npm/@thedesignproject/crrt@0/dist/crrt.js" data-project="proj_…" defer></script>
 *
 * It mounts once the page has a body. `window.CRRT.mount()` and `window.CRRT.unmount()`
 * cover pages that set the project at runtime; they are the bundle's only globals.
 */
import { mount, mountFromScript, unmount } from './script-mount'

// When this file runs again (Astro's data-astro-rerun, or the tag added twice), window.CRRT is
// still the earlier run's API: remove its widget so they don't stack.
;(window as Window & { CRRT?: { unmount?: () => void } }).CRRT?.unmount?.()
// Only ever runs as a browser <script>, so document always exists here.
mountFromScript(document.currentScript)

export { mount, unmount }
