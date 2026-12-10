import { useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { MarketingPage } from './MarketingPage'
import { EasterEgg } from './components/EasterEgg'
import { useScrollProgress } from './lib/useScrollProgress'
import { DocsApp } from './docs/DocsApp'
import { ProductAuditWorkspace } from './product-audit/ProductAuditWorkspace'
import { PrivacyPage } from './legal/PrivacyPage'
import { SupportPage } from './legal/SupportPage'
import { TermsPage } from './legal/TermsPage'
import { AppsumoPage } from './legal/AppsumoPage'
import { ThemeProvider } from '../../src/design-system'
import { ResourcesPage } from './resources/ResourcesPage'
import { ResourceTool } from './resources/ResourceTool'
import { ExtendedResourceTools } from './resources/ExtendedResourceTools'
import { isCoreTool } from './resources/model'
import { ResourceArticle } from './resources/ResourceArticle'
import { ResourcesIndex } from './resources/ResourcesIndex'
import { readResourceData } from './resources/readResourceData'
import './globals.css'
import './marketing-polish.css'

import { FeedbackWidget } from '@widget/components/FeedbackWidget'
import { supabase } from './lib/supabase'
import { createDemoComments } from './lib/demoComments'
import type { PersonalComments } from '../../src/components/FeedbackWidget/types'

export function App() {
  return <ThemeProvider storageKey="crrt-landing-theme" defaultTheme="light"><RoutedApp /></ThemeProvider>
}

function RoutedApp() {
  const apiBase = import.meta.env.VITE_API_BASE ?? '/api'
  const [demoComments] = useState(createDemoComments)

  // /docs/* shows the docs surface. Anything else renders the marketing site.
  // SSR-safe: location is read only after mount.
  const initialPath = typeof window === 'undefined' ? '/' : window.location.pathname
  const publicPath = initialPath.replace(/\/+$/, '')
  const isDocs = initialPath.startsWith('/docs')
  const isAudit = initialPath.startsWith('/audit/')

  useScrollProgress()

  if (publicPath === '/resources' || publicPath.startsWith('/resources/')) {
    const article = readResourceData(initialPath)
    return <ResourcesPage pathname={initialPath} article={article}>{publicPath === '/resources' ? <ResourcesIndex /> : article && <ResourceArticle resource={article} tool={article.tool && (isCoreTool(article.tool) ? <ResourceTool kind={article.tool} /> : <ExtendedResourceTools kind={article.tool} config={article.toolConfig} />)} />}</ResourcesPage>
  }

  if (publicPath === '/privacy') {
    return <PrivacyPage />
  }

  if (publicPath === '/support') {
    return <SupportPage />
  }

  if (publicPath === '/terms') {
    return <TermsPage />
  }

  if (publicPath === '/appsumo') {
    return <AppsumoPage />
  }

  const projectId = 'crrt-landing-demo'

  if (isDocs) {
    return (
      <>
        <DocsApp initialPath={initialPath} />
        <FeedbackWidget apiBase={apiBase} projectId={projectId} personalComments={demoComments} />
      </>
    )
  }

  if (isAudit) {
    return <ProductAuditWorkspace />
  }

  return <MarketingSite apiBase={apiBase} projectId={projectId} demoComments={demoComments} />
}

function MarketingSite({
  apiBase,
  projectId,
  demoComments,
}: {
  apiBase: string
  projectId: string
  demoComments: PersonalComments
}) {
  const [session, setSession] = useState<Session | null>(null)

  useEffect(() => {
    const authClient = supabase
    /* v8 ignore next -- production builds always configure Supabase */
    if (!authClient) return

    void authClient.auth.getSession().then(({ data }) => setSession(data.session))
    const { data: subscription } = authClient.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession)
    })
    return () => subscription.subscription.unsubscribe()
  }, [])

  return (
    <>
      <MarketingPage authenticated={Boolean(session)} accessToken={session?.access_token} apiBase={apiBase} />
      <FeedbackWidget apiBase={apiBase} projectId={projectId} personalComments={demoComments} />
      <EasterEgg />
    </>
  )
}
