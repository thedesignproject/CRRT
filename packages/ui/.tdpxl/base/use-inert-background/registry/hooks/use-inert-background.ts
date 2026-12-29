"use client"

import { useLayoutEffect } from "react"

// Radix marks modal background with data-aria-hidden. Pair that semantic
// exclusion with native inert so hidden controls cannot receive DOM focus.
const owners = new Set<symbol>()
const previous = new Map<HTMLElement, boolean>()
let observer: MutationObserver | undefined

function syncBackground() {
  const hidden = new Set(document.querySelectorAll<HTMLElement>('[data-aria-hidden="true"][aria-hidden="true"]'))
  for (const [element, inert] of previous) {
    if (!hidden.has(element) || !owners.size) {
      element.inert = inert
      previous.delete(element)
    }
  }
  if (!owners.size) return
  for (const element of hidden) {
    if (!previous.has(element)) previous.set(element, element.inert)
    element.inert = true
  }
}

/** Complements Radix modal hiding; leaves consumer-owned inert state intact. */
export function useInertBackground() {
  useLayoutEffect(() => {
    const owner = Symbol()
    owners.add(owner)
    if (!observer) {
      observer = new MutationObserver(syncBackground)
      observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-hidden", "data-aria-hidden"] })
    }
    syncBackground()
    return () => {
      owners.delete(owner)
      if (!owners.size) {
        observer?.disconnect()
        observer = undefined
      }
      syncBackground()
    }
  }, [])
}
