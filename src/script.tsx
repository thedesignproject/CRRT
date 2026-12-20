/**
 * Script-tag entry for sites not built with React (Astro, Webflow, WordPress, static HTML).
 * The `crrt.js` bundle carries its own React, so a page only needs:
 *
 *   <script src="https://cdn.jsdelivr.net/npm/@thedesignproject/crrt/dist/crrt.js" data-project="proj_…" defer></script>
 *
 * It mounts once the page has a body. `window.CRRT.mount()` and `window.CRRT.unmount()`
 * cover pages that set the project at runtime.
 */
import { createRoot, type Root } from 'react-dom/client'
import { FeedbackWidget } from './components/FeedbackWidget'
import type { FeedbackWidgetProps } from './components/FeedbackWidget/types'

export type ScriptOptions = Pick<FeedbackWidgetProps, 'projectId' | 'apiBase' | 'theme' | 'disabled'>

const THEMES = ['light', 'dark', 'system'] as const

let root: Root | null = null
let host: HTMLElement | null = null

/** Reads `data-project`, `data-api-base`, `data-theme` and `data-disabled` from the script tag. */
export function readScriptOptions(script: Element | null): ScriptOptions | null {
  const projectId = script?.getAttribute('data-project')?.trim()
  if (!script || !projectId) return null
  const options: ScriptOptions = { projectId }
  const apiBase = script.getAttribute('data-api-base')?.trim()
  if (apiBase) options.apiBase = apiBase
  const theme = script.getAttribute('data-theme')
  if (THEMES.includes(theme as (typeof THEMES)[number])) options.theme = theme as ScriptOptions['theme']
  const disabled = script.getAttribute('data-disabled')
  if (disabled !== null && disabled !== 'false') options.disabled = true
  return options
}

/** Renders the widget into its own element at the end of the body, replacing any earlier mount. */
export function mount(options: ScriptOptions) {
  if (!options?.projectId) throw new Error('CRRT: mount() needs a projectId.')
  unmount()
  host = document.createElement('div')
  host.setAttribute('data-crrt-root', '')
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(<FeedbackWidget {...options} />)
}

export function unmount() {
  root?.unmount()
  host?.remove()
  root = null
  host = null
}

/** Mounts from the script tag's attributes, waiting for the body when the script runs in the head. */
export function mountFromScript(script: Element | null, doc: Document = document) {
  const options = readScriptOptions(script)
  if (!options) {
    if (script) console.warn('CRRT: add data-project="<your project key>" to the CRRT script tag.')
    return
  }
  if (doc.body) mount(options)
  else doc.addEventListener('DOMContentLoaded', () => mount(options), { once: true })
}

// Only ever runs as a browser <script>, so document always exists here.
mountFromScript(document.currentScript)
