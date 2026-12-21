/** Mounting for the script-tag entry (`script.tsx`): reads the tag and renders the widget. */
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

/** Renders the widget into its own element at the end of the body, replacing any earlier mount.
 * Called before the body exists (a blocking script in the head), it waits for DOMContentLoaded. */
export function mount(options: ScriptOptions) {
  if (!options?.projectId) throw new Error('CRRT: mount() needs a projectId.')
  if (!document.body) {
    document.addEventListener('DOMContentLoaded', () => mount(options), { once: true })
    return
  }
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

/** Mounts from the script tag's attributes. */
export function mountFromScript(script: Element | null) {
  const options = readScriptOptions(script)
  if (!options) {
    if (script) console.warn('CRRT: add data-project="<your project key>" to the CRRT script tag.')
    return
  }
  mount(options)
}
