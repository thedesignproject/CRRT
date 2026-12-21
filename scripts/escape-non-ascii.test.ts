import { describe, expect, it } from 'vitest'
import { escapeNonAscii } from './escape-non-ascii'

describe('escapeNonAscii', () => {
  it('escapes every non-ASCII code unit so the bundle survives any decoding', () => {
    const source = 'const close = "×"; const carrot = "🥕"; const plain = "ok"'
    const escaped = escapeNonAscii(source)
    expect(escaped).toBe('const close = "\\u00d7"; const carrot = "\\ud83e\\udd55"; const plain = "ok"')
    expect(/[^\x00-\x7f]/.test(escaped)).toBe(false)
    expect(new Function(`${escaped}; return [close, carrot, plain]`)()).toEqual(['×', '🥕', 'ok'])
  })
})
