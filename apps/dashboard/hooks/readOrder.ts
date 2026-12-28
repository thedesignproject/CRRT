/** The person can no longer see this, unlike a server or network failure that may pass. */
export const lostAccess = (err: unknown) => err instanceof Error && 'status' in err && [401, 403, 404].includes(err.status as number)

/**
 * Decides which answer counts when reads of the same thing overlap, as they do when a new token reads
 * again. An older answer is still used while nothing newer, and no save, has taken its place.
 */
export function createReadOrder() {
  let started = 0
  let settled = 0
  return {
    start: () => ++started,
    /** Whether to use this answer. Answers to older reads no longer count afterwards. */
    accept(read: number) {
      if (read <= settled) return false
      settled = read
      return true
    },
    /** Whether to report this failure. Only the newest read's failure matters. */
    failed(read: number, err: unknown) {
      if (read !== started || read <= settled) return false
      if (lostAccess(err)) settled = read
      return true
    },
    /** A save, or a move to something else, is newer than every read that is still open. */
    supersede() { settled = started },
  }
}
