import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('./supabase.js', () => ({ getServiceSupabase: vi.fn() }))
vi.mock('./store.js', () => ({
  getComment: vi.fn(),
  listProjectMembers: vi.fn(),
  notifyProjectMembersOfCommentActivity: vi.fn(),
  releaseCommentActivityEmailReservation: vi.fn(),
  removeGuestCommentActivityNotifications: vi.fn(),
  reserveCommentActivityEmail: vi.fn(),
}))
import { sendCommentActivityEmailInBackground } from './comment-activity.js'
import { processCommentEmailQueue } from './comment-email-outbox.js'
import { getComment, listProjectMembers, releaseCommentActivityEmailReservation, reserveCommentActivityEmail } from './store.js'
import { getServiceSupabase } from './supabase.js'

type Role = 'owner' | 'admin' | 'member' | 'guest'
type Row = { id: string; delivery_id: string; batch_index: number; body: string; status: string; attempts: number; next_attempt_at: string; expires_at: string; last_error?: string | null }
const start = Date.parse('2026-12-01T00:00:00Z')
let rows: Row[]
let visibility: 'shared' | 'internal'
let people: Array<[string, Role]>

// Enough of the queue table to run the real picker, batching and sender together.
function database() {
  return {
    rpc: async (_name: string, args: { p_id: string; p_lease_until: string }) => {
      const row = rows.find(({ id }) => id === args.p_id)!
      row.attempts++
      row.next_attempt_at = args.p_lease_until
      return { data: true, error: null }
    },
    from: () => ({
      upsert: async (values: Row[]) => {
        rows.push(...values.map((value) => ({ ...value, id: `batch-${value.batch_index}`, status: 'pending', attempts: 0, next_attempt_at: new Date().toISOString() })))
        return { error: null }
      },
      select: () => ({ eq: () => ({ lte: (_key: string, now: string) => ({ order: () => ({ limit: async () => ({
        data: rows.filter((row) => row.status === 'pending' && row.next_attempt_at <= now).map((row) => ({ ...row })), error: null,
      }) }) }) }) }),
      update: (values: Partial<Row>) => ({ eq: (_key: string, id: string) => ({ eq: () => ({ eq: async () => {
        Object.assign(rows.find((row) => row.id === id)!, values)
        return { error: null }
      } }) }) }),
      delete: () => ({ lt: async () => ({ error: null }) }),
    }),
  }
}

const drop = () => sendCommentActivityEmailInBackground({
  commentId: 'comment', projectKey: 'project', projectName: 'Demo', pageUrl: 'https://example.com', authorName: 'Mira',
})
const addressesIn = (body: unknown) => (JSON.parse(String(body)) as Array<{ to: string[] }>).flatMap((message) => message.to)
const requests = () => vi.mocked(fetch).mock.calls.map(([, init]) => ({ to: addressesIn(init!.body), key: (init!.headers as Record<string, string>)['Idempotency-Key'], body: init!.body }))
const mailed = () => requests().flatMap(({ to }) => to)
const team = ['owner@example.com', 'admin@example.com', 'member@example.com']
const guests = ['guest1@example.com', 'guest2@example.com']
const respond = (status: number) => vi.mocked(fetch).mockImplementation(async () => new Response('{}', { status }))
// Queue everything while the provider is down, then let the retry through.
async function queueThenRetry(change: () => void) {
  respond(503)
  await drop()
  const frozen = rows.map((row) => row.body)
  const firstKeys = requests().map(({ key }) => key)
  change()
  respond(200)
  vi.mocked(fetch).mockClear()
  vi.setSystemTime(start + 60_000)
  await processCommentEmailQueue()
  expect(rows.map((row) => row.body)).toEqual(frozen)
  for (const { key } of requests()) expect(firstKeys).toContain(key)
}

// Switch the comment to internal while the given member lookup is still waiting.
function turnInternalDuringLookup(call: number) {
  const lookup = vi.mocked(listProjectMembers).getMockImplementation()!
  let calls = 0
  vi.mocked(listProjectMembers).mockImplementation(async (...args) => {
    const members = await lookup(...args)
    if (++calls === call) visibility = 'internal'
    return members
  })
}

beforeEach(() => {
  rows = []
  visibility = 'shared'
  people = [
    ['guest1@example.com', 'guest'], ['owner@example.com', 'owner'], ['admin@example.com', 'admin'],
    ['guest2@example.com', 'guest'], ['member@example.com', 'member'],
  ]
  vi.useFakeTimers()
  vi.setSystemTime(start)
  vi.stubEnv('RESEND_API_KEY', 'test-key')
  vi.stubEnv('SUPABASE_URL', 'http://localhost')
  vi.stubEnv('SUPABASE_SECRET_KEY', 'test-secret')
  vi.stubEnv('COMMENT_ACTIVITY_EMAIL_COOLDOWN_HOURS', '5')
  vi.stubGlobal('fetch', vi.fn())
  respond(200)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.mocked(getServiceSupabase).mockReturnValue(database() as never)
  vi.mocked(reserveCommentActivityEmail).mockReset().mockResolvedValue({ shouldSend: true, activityCount: 3 })
  vi.mocked(releaseCommentActivityEmailReservation).mockReset().mockResolvedValue(undefined)
  vi.mocked(getComment).mockReset().mockImplementation(async () => ({ projectId: 'project', visibility }) as never)
  vi.mocked(listProjectMembers).mockReset().mockImplementation(async () => people.map(([email, role], i) => ({ userId: `u${i}`, email, role, createdAt: '' })))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('comment activity email visibility', () => {
  it('sends a shared comment to everyone, with guests in their own batch', async () => {
    await drop()
    expect(requests().map(({ to }) => to)).toEqual([team, guests])
    expect(rows.map((row) => row.status)).toEqual(['sent', 'sent'])
    expect(releaseCommentActivityEmailReservation).not.toHaveBeenCalled()
  })

  it('does not queue guests when the comment is already internal', async () => {
    visibility = 'internal'
    await drop()
    expect(rows.flatMap((row) => addressesIn(row.body))).toEqual(team)
    expect(mailed()).toEqual(team)
  })

  it('queues nothing and releases the reservation when only guests would be emailed', async () => {
    visibility = 'internal'
    people = people.filter(([, role]) => role === 'guest')
    await drop()
    expect(rows).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
    expect(releaseCommentActivityEmailReservation).toHaveBeenCalledWith('project', 3)
  })

  it('cancels only the guest batch when the comment turns internal before the first attempt', async () => {
    vi.mocked(getComment).mockImplementationOnce(async () => {
      visibility = 'internal'
      return { projectId: 'project', visibility: 'shared' } as never
    })
    await drop()
    expect(mailed()).toEqual(team)
    expect(rows).toMatchObject([{ status: 'sent' }, { status: 'failed', last_error: 'recipient_access_revoked' }])
  })

  it('cancels only the guest batches on a retry, across more than 100 recipients of each kind', async () => {
    const members = Array.from({ length: 101 }, (_, i): [string, Role] => [`member${i}@example.com`, 'member'])
    const many = Array.from({ length: 101 }, (_, i): [string, Role] => [`guest${i}@example.com`, 'guest'])
    people = members.flatMap((member, i) => [many[i], member])
    await queueThenRetry(() => { visibility = 'internal' })
    expect(mailed()).toEqual(members.map(([email]) => email))
    expect(rows.map((row) => row.status)).toEqual(['sent', 'sent', 'failed', 'failed'])
  })

  it.each(['first attempt', 'retry'])('does not email guests when the comment turns internal during their address lookup on the %s', async (attempt) => {
    if (attempt === 'retry') await queueThenRetry(() => turnInternalDuringLookup(2))
    else {
      turnInternalDuringLookup(3) // The picker and the team batch look members up first.
      await drop()
    }
    expect(visibility).toBe('internal')
    expect(mailed()).toEqual(team)
    expect(rows.map((row) => row.status)).toEqual(['sent', 'failed'])
  })

  it.each([['shared', [...team, ...guests], 'sent'], ['internal', team, 'failed']] as const)(
    'still queues everyone when the comment cannot be read, and decides before the send when it is %s', async (current, expected, status) => {
      visibility = current
      vi.mocked(getComment).mockRejectedValueOnce(new Error('Offline'))
      await drop()
      expect(rows.map((row) => addressesIn(row.body))).toEqual([team, guests])
      expect(mailed()).toEqual(expected)
      expect(rows.map((row) => row.status)).toEqual(['sent', status])
      expect(releaseCommentActivityEmailReservation).not.toHaveBeenCalled()
    })

  it('keeps the team email when a guest leaves the project', async () => {
    await queueThenRetry(() => { people = people.filter(([email]) => email !== 'guest1@example.com') })
    expect(mailed()).toEqual(team)
    expect(rows.map((row) => row.status)).toEqual(['sent', 'failed'])
  })

  it('cancels the team batch when one of its members is a guest by send time and the comment is internal', async () => {
    await queueThenRetry(() => {
      visibility = 'internal'
      people = people.map(([email, role]) => [email, email === 'member@example.com' ? 'guest' : role])
    })
    expect(fetch).not.toHaveBeenCalled()
    expect(rows.map((row) => row.status)).toEqual(['failed', 'failed'])
  })

  it.each([
    ['cancels a guest batch that still holds a guest', ['guest1@example.com'], team, 'failed'],
    ['sends a guest batch once everyone in it is a member', guests, [...team, ...guests], 'sent'],
  ])('%s, when guests are promoted and the comment is internal', async (_name, promoted, expected, status) => {
    await queueThenRetry(() => {
      visibility = 'internal'
      people = people.map(([email, role]) => [email, promoted.includes(email) ? 'member' : role])
    })
    expect(mailed()).toEqual(expected)
    expect(rows[1].status).toBe(status)
  })

  it('sends both batches after role changes while the comment stays shared', async () => {
    await queueThenRetry(() => {
      people = people.map(([email, role]) => [email, email === 'member@example.com' ? 'guest' : email === 'guest1@example.com' ? 'member' : role])
    })
    expect(mailed()).toEqual([...team, ...guests])
  })

  it('sends to guests when the comment is shared again before the attempt', async () => {
    await queueThenRetry(() => { visibility = 'internal'; visibility = 'shared' })
    expect(mailed()).toEqual([...team, ...guests])
  })

  it('does not revive a cancelled guest batch when the comment is shared again', async () => {
    await queueThenRetry(() => { visibility = 'internal' })
    visibility = 'shared'
    vi.mocked(fetch).mockClear()
    vi.setSystemTime(start + 120_000)
    await processCommentEmailQueue()
    expect(fetch).not.toHaveBeenCalled()
    expect(rows[1].status).toBe('failed')
  })

  it.each([['internal', [], 'failed'], ['shared', ['member@example.com', 'guest1@example.com'], 'sent']] as const)(
    'handles an older mixed batch without rewriting it when the comment is %s', async (current, expected, status) => {
      const body = JSON.stringify([{ to: ['member@example.com'] }, { to: ['guest1@example.com'] }])
      rows = [{ id: 'batch-0', delivery_id: 'comment', batch_index: 0, body, status: 'pending', attempts: 1, next_attempt_at: new Date(start).toISOString(), expires_at: new Date(start + 3600_000).toISOString() }]
      visibility = current
      await processCommentEmailQueue()
      expect(mailed()).toEqual(expected)
      expect(rows[0]).toMatchObject({ body, status })
    })
})
