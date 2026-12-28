import { useLayoutEffect, useRef } from 'react'

/** Turns false in the same update that removes the component, so an answer that comes later can stop there. */
export function useMounted() {
  const mounted = useRef(true)
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  return mounted
}
