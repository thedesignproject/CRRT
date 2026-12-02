import { layoutViewportOrigin } from '../../lib/layoutViewport'

export function elementOffset(rect: DOMRect, clientX: number, clientY: number) {
  const clamp = (value: number) => Math.max(0, Math.min(1, value))
  return {
    elementX: rect.width ? clamp((clientX - rect.left) / rect.width) : .5,
    elementY: rect.height ? clamp((clientY - rect.top) / rect.height) : .5,
  }
}

export function findPinElement(selector: string) {
  try { return document.querySelector(selector) } catch { return null }
}

function clipsOverflow(value: string) {
  return value !== '' && value !== 'visible'
}

type ClipBox = { clipsX: boolean; clipsY: boolean; left: number; top: number; right: number; bottom: number } | null
// Ancestor clip boxes for one layout pass; pins in the same render share them.
export type ClipCache = Map<Element, ClipBox>

// Any containment on html or body (contain, container-type, content-visibility) keeps body's overflow on body.
function uncontained({ contain, containerType, contentVisibility }: CSSStyleDeclaration) {
  return (!contain || contain === 'none') && (!containerType || containerType === 'normal')
    && (!contentVisibility || contentVisibility === 'visible')
}

function clipBox(parent: Element): ClipBox {
  const root = document.documentElement
  const style = getComputedStyle(parent)
  // The root's overflow, and body's while the root's is visible, applies to the viewport rather than clipping a box.
  if (parent === root) return null
  if (parent === document.body) {
    const rootStyle = getComputedStyle(root)
    if (!clipsOverflow(rootStyle.overflowX) && !clipsOverflow(rootStyle.overflowY) && uncontained(rootStyle) && uncontained(style)) return null
  }
  const { overflowX, overflowY } = style
  const clipsX = clipsOverflow(overflowX)
  const clipsY = clipsOverflow(overflowY)
  if (!clipsX && !clipsY) return null
  const bounds = parent.getBoundingClientRect()
  const left = bounds.left + parent.clientLeft
  const top = bounds.top + parent.clientTop
  return { clipsX, clipsY, left, top, right: left + parent.clientWidth, bottom: top + parent.clientHeight }
}

export function pinTargetVisible(element: Element, { fixedX, fixedY }: { fixedX: number; fixedY: number }, cache: ClipCache = new Map()) {
  const rect = element.getBoundingClientRect()
  if (!rect.width && !rect.height) return false
  // Closed <details> content keeps a box but is skipped by the browser; checkVisibility sees that.
  if (element.checkVisibility?.() === false) return false
  const style = getComputedStyle(element)
  if (style.visibility === 'hidden' || style.visibility === 'collapse') return false

  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    let box = cache.get(parent)
    if (box === undefined) cache.set(parent, box = clipBox(parent))
    if (!box) continue
    const { clipsX, clipsY, left, top, right, bottom } = box
    if ((clipsX && (fixedX < left || fixedX >= right || rect.right <= left || rect.left >= right))
      || (clipsY && (fixedY < top || fixedY >= bottom || rect.bottom <= top || rect.top >= bottom))) {
      // Positioned descendants can escape an ancestor's overflow clip.
      return document.elementsFromPoint(fixedX, fixedY).some(hit => element.contains(hit))
    }
  }
  return true
}

export function toPagePercent(pageX: number, pageY: number) {
  const { scrollWidth, scrollHeight } = document.documentElement
  return {
    x: (pageX / scrollWidth) * 100,
    y: (pageY / scrollHeight) * 100,
  }
}

export function clientToPagePercent(clientX: number, clientY: number) {
  const origin = layoutViewportOrigin()
  return toPagePercent(clientX + origin.x, clientY + origin.y)
}

export function fromPagePercent(x: number, y: number) {
  const { scrollWidth, scrollHeight } = document.documentElement
  if (x > 100 || y > 100) {
    return { pageX: x, pageY: y }
  }
  return {
    pageX: (x / 100) * scrollWidth,
    pageY: (y / 100) * scrollHeight,
  }
}

export function fromPagePercentFixed(x: number, y: number) {
  const { pageX, pageY } = fromPagePercent(x, y)
  const origin = layoutViewportOrigin()
  return { fixedX: pageX - origin.x, fixedY: pageY - origin.y }
}
