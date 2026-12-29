// First, so nothing else sees a provider result in the address.
import './lib/connection-link'
import React from 'react'
import ReactDOM from 'react-dom/client'
import { App } from './App'
import '../google-analytics'
import '../posthog'
import '../speed-insights'
import tokensRaw from '../../branding/crrt/tokens.css?raw'
import './globals.css'
import '@fontsource-variable/figtree/wght.css'
import '@fontsource/inter-tight/latin-400.css'
import '@fontsource/inter-tight/latin-500.css'
import '@fontsource/inter-tight/latin-600.css'
import '@fontsource/inter-tight/latin-700.css'
import '@fontsource/jetbrains-mono/latin-400.css'
import '@fontsource/jetbrains-mono/latin-500.css'
import '@fontsource/vt323/latin.css'
import { applyDashboardTheme, getDashboardTheme } from './lib/theme'

const style = document.createElement('style')
style.textContent = tokensRaw
document.head.prepend(style)
applyDashboardTheme(getDashboardTheme())
// Design system lens (Alt+Shift+L): development only, production builds drop it.
if (import.meta.env.DEV) import('../../packages/ui/.storybook/ds-lens/app.js').then((m) => m.enableDsLens({ storybookUrl: 'http://localhost:6007' }))

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
)
