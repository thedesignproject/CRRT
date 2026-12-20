/** Replaces every non-ASCII UTF-16 code unit with a \uXXXX escape, which JavaScript reads as the same character. */
export function escapeNonAscii(code: string) {
  return code.replace(/[^\x00-\x7f]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`)
}
