import React from 'react'
import ReactDOM from 'react-dom/client'
import { loadLandingApp } from './loadLandingApp'
import '../google-analytics'
import '../posthog'
import '../speed-insights'
import '@fontsource-variable/figtree/wght.css'
import '@fontsource/vt323/latin.css'
import '../../src/design-system/styles.css'
import './landing-shell.css'

// Design system lens (Alt+Shift+L) with the landing library's components: development only, production builds drop it.
if (import.meta.env.DEV) void Promise.all([import('../../packages/ui/.storybook/ds-lens/app.js'), import('../../packages/ui/.storybook/ds-lens/components.landing.json')]).then(([lens, list]) => lens.enableDsLens({ components: list.default }))

void loadLandingApp(window.location.pathname).then(app => {
  const root = document.getElementById('root')!
  const content = <React.StrictMode>{app}</React.StrictMode>
  if (root.querySelector('.resources-shell')) ReactDOM.hydrateRoot(root, content)
  else ReactDOM.createRoot(root).render(content)
})
