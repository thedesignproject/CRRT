import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { clientToPagePercent, elementOffset, findPinElement, fromPagePercent, fromPagePercentFixed, pinTargetVisible, toPagePercent } from '../components/FeedbackWidget/coords'

// happy-dom's scrollX/scrollY are getters, so tests pin them as own values.
function scrollWindow(x: number, y: number) {
  Object.defineProperty(window, 'scrollX', { configurable: true, value: x })
  Object.defineProperty(window, 'scrollY', { configurable: true, value: y })
}

describe('coords', () => {
  let originalScrollWidth: PropertyDescriptor | undefined
  let originalScrollHeight: PropertyDescriptor | undefined

  beforeEach(() => {
    originalScrollWidth = Object.getOwnPropertyDescriptor(document.documentElement, 'scrollWidth')
    originalScrollHeight = Object.getOwnPropertyDescriptor(document.documentElement, 'scrollHeight')
    Object.defineProperty(document.documentElement, 'scrollWidth', { configurable: true, value: 1000 })
    Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: 2000 })
    scrollWindow(0, 0)
  })

  afterEach(() => {
    if (originalScrollWidth) Object.defineProperty(document.documentElement, 'scrollWidth', originalScrollWidth)
    if (originalScrollHeight) Object.defineProperty(document.documentElement, 'scrollHeight', originalScrollHeight)
    Reflect.deleteProperty(window, 'scrollX')
    Reflect.deleteProperty(window, 'scrollY')
  })

  it('toPagePercent converts pixels to percent of document', () => {
    expect(toPagePercent(250, 500)).toEqual({ x: 25, y: 25 })
  })

  it('fromPagePercent converts percent back to pixels', () => {
    expect(fromPagePercent(25, 25)).toEqual({ pageX: 250, pageY: 500 })
  })

  it('fromPagePercent falls back to pixel coords for legacy rows (>100)', () => {
    expect(fromPagePercent(800, 1500)).toEqual({ pageX: 800, pageY: 1500 })
    expect(fromPagePercent(150, 50)).toEqual({ pageX: 150, pageY: 50 })
    expect(fromPagePercent(50, 150)).toEqual({ pageX: 50, pageY: 150 })
  })

  it('fromPagePercentFixed subtracts current scroll offsets', () => {
    scrollWindow(100, 200)
    expect(fromPagePercentFixed(50, 50)).toEqual({ fixedX: 400, fixedY: 800 })
  })

  it('round-trips client coordinates relative to the layout viewport on Safari', () => {
    const viewport = { offsetLeft: 30, offsetTop: 45, pageLeft: 130, pageTop: 445 } as VisualViewport
    vi.stubGlobal('visualViewport', viewport)
    scrollWindow(130, 445)
    try {
      expect(clientToPagePercent(150, 100)).toEqual({ x: 25, y: 25 })
      expect(fromPagePercentFixed(25, 25)).toEqual({ fixedX: 150, fixedY: 100 })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('computes bounded offsets in the element box', () => {
    const rect = new DOMRect(50, 75, 200, 400)
    expect(elementOffset(rect, 100, 175)).toEqual({ elementX: .25, elementY: .25 })
    expect(elementOffset(new DOMRect(), 0, 0)).toEqual({ elementX: .5, elementY: .5 })
    expect(elementOffset(rect, 0, 999)).toEqual({ elementX: 0, elementY: 1 })
  })

  it('handles an invalid stored selector', () => {
    const query = vi.spyOn(document, 'querySelector').mockImplementation(() => { throw new DOMException() })
    try { expect(findPinElement('[')).toBeNull() } finally { query.mockRestore() }
  })

  it('hides a pin whose target the browser skips, like closed <details> content', () => {
    const target = document.createElement('p')
    document.body.append(target)
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(30, 40, 40, 40))
    try {
      Object.defineProperty(target, 'checkVisibility', { configurable: true, value: () => false })
      expect(pinTargetVisible(target, { fixedX: 40, fixedY: 50 })).toBe(false)
      Object.defineProperty(target, 'checkVisibility', { configurable: true, value: () => true })
      expect(pinTargetVisible(target, { fixedX: 40, fixedY: 50 })).toBe(true)
    } finally {
      target.remove()
    }
  })

  it('uses the target box and both axes of overflow clips', () => {
    const panel = document.createElement('div')
    const target = document.createElement('button')
    panel.append(target)
    document.body.append(panel)
    const hit = vi.fn().mockReturnValue([])
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: hit })
    vi.spyOn(panel, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 100, 100))
    Object.defineProperties(panel, {
      clientWidth: { value: 90 }, clientHeight: { value: 80 }, clientLeft: { value: 5 }, clientTop: { value: 7 },
    })
    const rect = vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(30, 40, 40, 40))
    const visible = (fixedX: number, fixedY: number) => pinTargetVisible(target, { fixedX, fixedY })
    try {
      panel.style.overflowX = 'hidden'
      panel.style.overflowY = 'auto'
      expect(visible(40, 50)).toBe(true)
      for (const [x, y] of [[14, 50], [105, 50], [40, 26], [40, 107]]) expect(visible(x, y)).toBe(false)
      for (const [x, y] of [[0, 50], [160, 50], [40, 0], [40, 160]]) {
        rect.mockReturnValue(new DOMRect(x, y, 10, 10))
        expect(visible(40, 50)).toBe(false)
      }
      // Fixed descendants can be hit-tested outside a non-containing ancestor.
      hit.mockReturnValue([target])
      expect(visible(40, 125)).toBe(true)
      rect.mockReturnValue(new DOMRect(30, 40, 40, 40))
      panel.style.overflowX = 'visible'
      panel.style.overflowY = 'visible'
      expect(visible(40, 50)).toBe(true)
      target.style.visibility = 'collapse'
      expect(visible(40, 50)).toBe(false)
      target.style.visibility = 'hidden'
      expect(visible(40, 50)).toBe(false)
      target.style.visibility = 'visible'
      rect.mockReturnValue(new DOMRect())
      expect(visible(40, 50)).toBe(false)
    } finally {
      Reflect.deleteProperty(document, 'elementsFromPoint')
      panel.remove()
    }
  })

  it('treats body overflow as the viewport\'s unless the root clips too', () => {
    const target = document.createElement('p')
    document.body.append(target)
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [] })
    // html, body { height: 100% } body { overflow-x: hidden }, scrolled past the first screen.
    vi.spyOn(document.body, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -1400, 1000, 700))
    Object.defineProperties(document.body, { clientWidth: { configurable: true, value: 1000 }, clientHeight: { configurable: true, value: 700 } })
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue(new DOMRect(30, 100, 40, 40))
    try {
      // Browsers compute overflow-y: auto once overflow-x is hidden; happy-dom does not.
      Object.assign(document.body.style, { overflowX: 'hidden', overflowY: 'auto' })
      expect(pinTargetVisible(target, { fixedX: 40, fixedY: 110 })).toBe(true)
      // Containment on either element, or a clipping root, makes body a real scroller whose box clips.
      for (const [element, property, value] of [
        [document.body, 'contain', 'style'], [document.body, 'containerType', 'inline-size'],
        [document.body, 'contentVisibility', 'auto'], [document.documentElement, 'contain', 'paint'],
        [document.documentElement, 'overflowX', 'hidden'],
      ] as const) {
        element.style[property] = value
        expect(pinTargetVisible(target, { fixedX: 40, fixedY: 110 })).toBe(false)
        element.style[property] = ''
      }
    } finally {
      Object.assign(document.body.style, { overflowX: '', overflowY: '' })
      Reflect.deleteProperty(document.body, 'clientWidth')
      Reflect.deleteProperty(document.body, 'clientHeight')
      Reflect.deleteProperty(document, 'elementsFromPoint')
      vi.restoreAllMocks()
      target.remove()
    }
  })

  it('judges a page-percent pin by its element, not by a point that drifted off it', () => {
    const card = document.createElement('div')
    const button = document.createElement('button')
    card.append(button)
    document.body.append(card)
    Object.assign(card.style, { overflowX: 'hidden', overflowY: 'hidden' })
    vi.spyOn(card, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 400, 120))
    Object.defineProperties(card, { clientWidth: { value: 400 }, clientHeight: { value: 120 } })
    const rect = vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 130, 100, 40))
    const hit = vi.fn().mockReturnValue([])
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: hit })
    try {
      // The saved percent lands below the card at this width; the button itself is in view.
      expect(pinTargetVisible(button, { fixedX: 160, fixedY: 260 })).toBe(false)
      expect(pinTargetVisible(button, null)).toBe(true)
      rect.mockReturnValue(new DOMRect(10, 300, 100, 40))
      expect(pinTargetVisible(button, null)).toBe(false)
      expect(hit).toHaveBeenLastCalledWith(60, 320)
    } finally {
      Reflect.deleteProperty(document, 'elementsFromPoint')
      vi.restoreAllMocks()
      card.remove()
    }
  })

  it('hides a pin whose element nested clips leave no common visible area for', () => {
    document.body.innerHTML = '<div id="outer"><div id="inner"><button>Buy</button></div></div>'
    const [outer, inner] = [document.querySelector('#outer')!, document.querySelector('#inner')!]
    const button = document.querySelector('button')!
    const clip = (node: Element, box: DOMRect) => {
      Object.assign((node as HTMLElement).style, { overflowX: 'hidden', overflowY: 'hidden' })
      vi.spyOn(node, 'getBoundingClientRect').mockReturnValue(box)
      Object.defineProperties(node, { clientWidth: { value: box.width }, clientHeight: { value: box.height } })
    }
    // The button overlaps both boxes, but they share no column.
    clip(outer, new DOMRect(0, 0, 100, 100))
    clip(inner, new DOMRect(150, 0, 100, 100))
    vi.spyOn(button, 'getBoundingClientRect').mockReturnValue(new DOMRect(50, 10, 150, 40))
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [] })
    try {
      expect(pinTargetVisible(button, null)).toBe(false)
      // overflow-x: clip leaves the other axis visible, so content below the box still shows.
      for (const node of [outer, inner]) Object.assign((node as HTMLElement).style, { overflowX: 'clip', overflowY: 'visible' })
      vi.mocked(inner.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 100, 100))
      vi.mocked(button.getBoundingClientRect).mockReturnValue(new DOMRect(10, 300, 50, 40))
      expect(pinTargetVisible(button, null)).toBe(true)
    } finally {
      Reflect.deleteProperty(document, 'elementsFromPoint')
      vi.restoreAllMocks()
      document.body.innerHTML = ''
    }
  })

  it('keeps a zero-width or zero-height target on a clip edge visible', () => {
    document.body.innerHTML = '<div id="clip"><i></i></div>'
    const clip = document.querySelector<HTMLElement>('#clip')!
    const mark = document.querySelector('i')!
    Object.assign(clip.style, { overflowX: 'hidden', overflowY: 'hidden' })
    vi.spyOn(clip, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100))
    Object.defineProperties(clip, { clientWidth: { value: 100 }, clientHeight: { value: 100 } })
    const rect = vi.spyOn(mark, 'getBoundingClientRect')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [] })
    try {
      for (const [box, visible] of [
        [new DOMRect(100, 10, 0, 20), true],
        [new DOMRect(10, 100, 20, 0), true],
        [new DOMRect(101, 10, 0, 20), false],
        [new DOMRect(10, 101, 20, 0), false],
      ] as const) {
        rect.mockReturnValue(box)
        expect(pinTargetVisible(mark, null)).toBe(visible)
      }
    } finally {
      Reflect.deleteProperty(document, 'elementsFromPoint')
      vi.restoreAllMocks()
      document.body.innerHTML = ''
    }
  })

  it('reads each ancestor style once for pins sharing a cache', () => {
    const panel = document.createElement('div')
    panel.innerHTML = '<p></p><p></p>'
    document.body.append(panel)
    const [first, second] = panel.children
    for (const p of [first, second]) vi.spyOn(p, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 10, 10))
    const styles = vi.spyOn(window, 'getComputedStyle')
    try {
      const cache = new Map()
      pinTargetVisible(first, { fixedX: 5, fixedY: 5 }, cache)
      pinTargetVisible(second, { fixedX: 5, fixedY: 5 }, cache)
      expect(styles.mock.calls.filter(([element]) => element === panel)).toHaveLength(1)
    } finally {
      vi.restoreAllMocks()
      panel.remove()
    }
  })
})
