import { useRef, type ComponentProps } from 'react'
import { DocumentReader } from './DocumentReader'
import { LoginPage } from '../components/LoginPage'
import { route } from '../lib/routes'
/** Starts over when a signed-in reader leaves, so an unsent note never reaches the next one. A guest signing in keeps theirs. */
function ReaderForPerson(props: ComponentProps<typeof DocumentReader>) {
  const reader = useRef({ userId: props.userId, visit: 0 })
  const { userId, visit } = reader.current
  if (userId !== props.userId) reader.current = { userId: props.userId, visit: userId ? visit + 1 : visit }
  return <DocumentReader key={reader.current.visit} {...props} />
}
export function documentRoute(pathname: string, apiBase: string, session: string | null = null, userId: string | null = null, authorName = '') {
  const login = pathname.match(/^\/doc\/([0-9a-f-]{36})\/login$/i)
  if (login) return <LoginPage continuationPath={route(`/doc/${login[1]}`)} />
  const match = pathname.match(/^\/doc\/([0-9a-f-]{36})$/i)
  return match ? <ReaderForPerson key={match[1]} apiBase={apiBase} shareKey={match[1]} session={session} userId={userId} authorName={authorName} /> : null
}
