// Characters that would need escaping in a CSS identifier (used for both
// id selectors and class selectors — same character rules for unescaped form).
const INVALID_IDENT_CHARS = /[^a-zA-Z0-9_-]/
const INVALID_IDENT_START = /^(?:-?[0-9]|-$)/
// Classes that usually mark state. They move between siblings (`active` on the current tab),
// so a selector built on one would follow the state to another element. Other BEM modifiers
// (`tile--feature`) stay.
const STATE_CLASS = /^(?:is|has)-|(?:^|[-_])(?:active|selected|current|open|expanded|checked|show|visible|hidden|focus|hover|disabled)$/i

function isValidIdentifier(name: string): boolean {
  return name.length > 0 && !INVALID_IDENT_CHARS.test(name) && !INVALID_IDENT_START.test(name)
}

export function getSelector(el: Element): string {
  if (el === document.body) return 'body'

  const parts: string[] = []
  let current: Element | null = el

  while (current && current !== document.body) {
    // Duplicate ids are invalid HTML but common in repeated components; only a unique one can anchor.
    if (isValidIdentifier(current.id) && current.ownerDocument.querySelectorAll(`#${current.id}`).length === 1) {
      parts.unshift(`#${current.id}`)
      break
    }
    const tag = current.tagName.toLowerCase()
    const safeClasses = typeof current.className === 'string'
      ? current.className.split(/\s+/).filter((name) => isValidIdentifier(name) && !STATE_CLASS.test(name))
      : []
    let selector = tag + safeClasses.slice(0, 2).map(name => '.' + name).join('')

    const parent: Element | null = current.parentElement
    if (parent) {
      const siblings = Array.from(parent.children).filter(
        (c: Element) => c.tagName === current!.tagName
      )
      // A shared class identifies repeated cards. Keep their position in
      // the group independent of classes that move with the active state.
      const sharedClass = safeClasses.find(name =>
        siblings.some(sibling => sibling !== current && sibling.classList.contains(name))
      )
      if (sharedClass) selector = tag + '.' + sharedClass
      // No word list catches every state class (`Tabs_active__3xYz`). With the position
      // as well, a moved state class or an inserted sibling hides the pin instead of moving it.
      if (siblings.length > 1) selector += `:nth-of-type(${siblings.indexOf(current) + 1})`
    }

    parts.unshift(selector)
    current = parent
  }

  return parts.join(' > ')
}
