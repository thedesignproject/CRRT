import { useLayoutEffect, useRef } from 'react'

/**
 * The newest access token, for work that finishes after a token refresh. It is null once the
 * component is gone, so a late answer can tell that nobody is waiting for it any more.
 */
export function useLatestToken(accessToken: string) {
  const token = useRef<string | null>(accessToken)
  useLayoutEffect(() => {
    token.current = accessToken
    return () => { token.current = null }
  }, [accessToken])
  return token
}
