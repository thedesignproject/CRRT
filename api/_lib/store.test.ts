import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./supabase.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('./supabase.js')>(),
  getServiceSupabase: vi.fn(),
}))

import { getServiceSupabase } from './supabase.js'
import {
  acceptInvite,
  claimProject,
  createInvite,
  reserveInvite,
  reserveRoleChangeEmail,
  createOrIncrementCommentActivityNotification,
  createNotification,
  createPublicComment,
  declineInvite,
  ensurePublicProject,
  findUserIdByEmail,
  getComment,
  getProjectMember,
  listAcceptedCommentsByIds,
  listAcceptedCommentsForPage,
  listAcceptedCommentsForProject,
  listComments,
  listCommentsForShare,
  listProjectComments,
  listProjectMemberIds,
  updateImplementationStatus,
  updateCommentVisibility,
  updateReviewStatus,
  isProjectKeyAvailable,
  isProjectMember,
  isValidProjectKey,
  listInvitesForEmail,
  listNotificationsForUser,
  listProjectsForUser,
  markAllNotificationsRead,
  markNotificationRead,
  notifyProjectMembersOfCommentActivity,
  removeGuestCommentActivityNotifications,
  releaseCommentActivityEmailReservation,
  reserveCommentActivityEmail,
  slugifyProjectKey,
  suggestAvailableProjectKey,
  applyAgentFeedbackOperation,
  getWorkspaceName,
  listProjectActivity,
  deleteOwnedProject,
  listAgentRuns,
  setWorkspaceName,
  createBrainRule,
  deleteBrainRule,
  getBrainRuleScope,
  listBrainRulesFor,
  listRulesForUser,
  updateBrainRule,
  answerNextStepConflict,
  citeNextStepRules,
  getNextStep,
  listNextSteps,
  pauseNextStep,
} from './store.js'

type ProjectRow = {
  public_key: string
  slug: string
  name: string
  created_at: string
  updated_at: string
}

type Result<T> = { data: T | null; error: { code?: string; message: string } | null }

interface BuildOpts {
  maybeSingleResults?: Array<Result<ProjectRow>>
  insertSingleResult?: Result<ProjectRow>
  repoInsertResult?: { error: { code?: string; message: string } | null }
}

function buildSupabase(opts: BuildOpts) {
  const maybeSingleQueue = [...(opts.maybeSingleResults ?? [])]
  return {
    from: vi.fn((table: string) => {
      if (table === 'projects') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn(() => ({
              maybeSingle: vi.fn(() =>
                Promise.resolve(maybeSingleQueue.shift() ?? { data: null, error: null }),
              ),
            })),
          })),
          insert: vi.fn(() => ({
            select: vi.fn(() => ({
              single: vi.fn(() =>
                Promise.resolve(opts.insertSingleResult ?? { data: null, error: null }),
              ),
            })),
          })),
        }
      }
      if (table === 'project_repo_configs') {
        return {
          insert: vi.fn(() => Promise.resolve(opts.repoInsertResult ?? { error: null })),
        }
      }
      throw new Error(`Unmocked table ${table}`)
    }),
  }
}

const PROJECT_ROW: ProjectRow = {
  public_key: 'pk',
  slug: 'pk',
  name: 'pk',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

beforeEach(() => {
  vi.mocked(getServiceSupabase).mockReset()
  vi.mocked(getServiceSupabase).mockReset()
})

describe('ensurePublicProject', () => {
  it('returns the existing project without inserting', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(
      buildSupabase({ maybeSingleResults: [{ data: PROJECT_ROW, error: null }] }) as never,
    )

    const result = await ensurePublicProject('pk')
    expect(result.publicKey).toBe('pk')
  })

  it('inserts the project and seeds the repo config when missing', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(
      buildSupabase({
        maybeSingleResults: [{ data: null, error: null }],
        insertSingleResult: { data: PROJECT_ROW, error: null },
        repoInsertResult: { error: null },
      }) as never,
    )

    const result = await ensurePublicProject('pk')
    expect(result.publicKey).toBe('pk')
    expect(result.slug).toBe('pk')
    expect(result.name).toBe('pk')
  })

  it('refetches and returns the project when a concurrent insert wins (23505)', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(
      buildSupabase({
        maybeSingleResults: [
          { data: null, error: null },
          { data: PROJECT_ROW, error: null },
        ],
        insertSingleResult: { data: null, error: { code: '23505', message: 'dup' } },
      }) as never,
    )

    const result = await ensurePublicProject('pk')
    expect(result.publicKey).toBe('pk')
  })

  it('throws when a 23505 hits but the refetch still finds nothing', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(
      buildSupabase({
        maybeSingleResults: [
          { data: null, error: null },
          { data: null, error: null },
        ],
        insertSingleResult: { data: null, error: { code: '23505', message: 'dup' } },
      }) as never,
    )

    await expect(ensurePublicProject('pk')).rejects.toThrow('dup')
  })

  it('throws when the project insert fails with a non-conflict error', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(
      buildSupabase({
        maybeSingleResults: [{ data: null, error: null }],
        insertSingleResult: { data: null, error: { code: '50000', message: 'boom' } },
      }) as never,
    )

    await expect(ensurePublicProject('pk')).rejects.toThrow('boom')
  })

  it('throws when seeding the repo config fails with a non-conflict error', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(
      buildSupabase({
        maybeSingleResults: [{ data: null, error: null }],
        insertSingleResult: { data: PROJECT_ROW, error: null },
        repoInsertResult: { error: { code: '50000', message: 'repo boom' } },
      }) as never,
    )

    await expect(ensurePublicProject('pk')).rejects.toThrow('repo boom')
  })

  it('ignores a 23505 on the repo config insert (already exists)', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(
      buildSupabase({
        maybeSingleResults: [{ data: null, error: null }],
        insertSingleResult: { data: PROJECT_ROW, error: null },
        repoInsertResult: { error: { code: '23505', message: 'dup' } },
      }) as never,
    )

    const result = await ensurePublicProject('pk')
    expect(result.publicKey).toBe('pk')
  })
})

describe('reserveCommentActivityEmail', () => {
  it('returns the reservation decision and floors finite cooldown seconds', async () => {
    const single = vi.fn().mockResolvedValue({
      data: { should_send: true, activity_count: 3 },
      error: null,
    })
    const rpc = vi.fn(() => ({ single }))
    vi.mocked(getServiceSupabase).mockReturnValue({ rpc } as never)

    await expect(reserveCommentActivityEmail('pk', 18.9)).resolves.toEqual({
      shouldSend: true,
      activityCount: 3,
    })
    expect(rpc).toHaveBeenCalledWith('reserve_comment_activity_email', {
      p_project_key: 'pk',
      p_cooldown_seconds: 18,
    })
  })

  it('treats invalid cooldown seconds as no cooldown', async () => {
    const rpc = vi.fn()
    vi.mocked(getServiceSupabase).mockReturnValue({ rpc } as never)

    await expect(reserveCommentActivityEmail('pk', Number.NaN)).resolves.toEqual({
      shouldSend: true,
      activityCount: 1,
    })
    expect(rpc).not.toHaveBeenCalled()
  })

  it('propagates RPC errors for positive cooldowns', async () => {
    const single = vi.fn().mockResolvedValue({
      data: null,
      error: { message: 'rpc boom' },
    })
    const rpc = vi.fn(() => ({ single }))
    vi.mocked(getServiceSupabase).mockReturnValue({ rpc } as never)

    await expect(reserveCommentActivityEmail('pk', 1)).rejects.toThrow('rpc boom')
    expect(rpc).toHaveBeenCalledWith('reserve_comment_activity_email', {
      p_project_key: 'pk',
      p_cooldown_seconds: 1,
    })
  })

  it('throws when the reservation RPC returns no row', async () => {
    const single = vi.fn().mockResolvedValue({ data: null, error: null })
    vi.mocked(getServiceSupabase).mockReturnValue({ rpc: () => ({ single }) } as never)

    await expect(reserveCommentActivityEmail('pk', 5)).rejects.toThrow(
      'reserve_comment_activity_email returned no row',
    )
  })
})

describe('releaseCommentActivityEmailReservation', () => {
  it('restores a failed send reservation as pending activity', async () => {
    const rpc = vi.fn().mockResolvedValue({ error: null })
    vi.mocked(getServiceSupabase).mockReturnValue({ rpc } as never)

    await expect(releaseCommentActivityEmailReservation('pk', 2.8)).resolves.toBeUndefined()
    expect(rpc).toHaveBeenCalledWith('release_comment_activity_email_reservation', {
      p_project_key: 'pk',
      p_activity_count: 2,
    })

    await expect(releaseCommentActivityEmailReservation('pk', Number.NaN)).resolves.toBeUndefined()
    expect(rpc).toHaveBeenLastCalledWith('release_comment_activity_email_reservation', {
      p_project_key: 'pk',
      p_activity_count: 1,
    })
  })

  it('propagates release RPC errors', async () => {
    const rpc = vi.fn().mockResolvedValue({ error: { message: 'release boom' } })
    vi.mocked(getServiceSupabase).mockReturnValue({ rpc } as never)

    await expect(releaseCommentActivityEmailReservation('pk', 0)).rejects.toThrow('release boom')
    expect(rpc).toHaveBeenCalledWith('release_comment_activity_email_reservation', {
      p_project_key: 'pk',
      p_activity_count: 1,
    })
  })
})

type MembershipMocks = {
  memberSingle?: { data: { role: 'admin' | 'member' | 'guest'; is_owner: boolean } | null; error: { message: string } | null }
  memberList?: { data: Array<{ project_key: string; role: 'admin' | 'member' | 'guest'; is_owner: boolean }> | null; error: { message: string } | null }
  projectsIn?: { data: ProjectRow[] | null; error: { message: string } | null }
  projectsSingle?: { data: ProjectRow | null; error: { message: string } | null }
  claimRpc?: { data: unknown; error: { message: string } | null }
}

function membershipSupabase(m: MembershipMocks = {}) {
  return {
    from: vi.fn((table: string) => {
      if (table === 'project_members') {
        return {
          select: vi.fn(() => ({
            eq: vi.fn((_k: string, _v: unknown) => {
              const second = {
                eq: vi.fn(() => ({
                  maybeSingle: vi.fn(() => Promise.resolve(m.memberSingle ?? { data: null, error: null })),
                })),
                then: (r: (v: unknown) => unknown) => Promise.resolve(m.memberList ?? { data: [], error: null }).then(r),
              }
              return second
            }),
          })),
        }
      }
      return {
        select: vi.fn(() => ({
          in: vi.fn(() => ({ order: vi.fn(() => Promise.resolve(m.projectsIn ?? { data: [], error: null })) })),
          eq: vi.fn(() => ({ maybeSingle: vi.fn(() => Promise.resolve(m.projectsSingle ?? { data: null, error: null })) })),
        })),
      }
    }),
    rpc: vi.fn(() => Promise.resolve(m.claimRpc ?? { data: null, error: null })),
  }
}

describe('membership helpers + claim', () => {
  it('getProjectMember + isProjectMember cover hit / miss / error', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(membershipSupabase({
      memberSingle: { data: { role: 'admin', is_owner: true }, error: null },
    }) as never)
    expect(await getProjectMember('u', 'p')).toEqual({ role: 'admin', isOwner: true, feedbackAllowed: true })
    expect(await isProjectMember('u', 'p')).toBe(true)

    vi.mocked(getServiceSupabase).mockReturnValue(membershipSupabase({
      memberSingle: { data: null, error: null },
    }) as never)
    expect(await getProjectMember('u', 'p')).toBeNull()
    expect(await isProjectMember('u', 'p')).toBe(false)

    vi.mocked(getServiceSupabase).mockReturnValue(membershipSupabase({
      memberSingle: { data: null, error: { message: 'boom' } },
    }) as never)
    await expect(getProjectMember('u', 'p')).rejects.toThrow('boom')
  })

  it('listProjectsForUser returns empty / member-error / joined rows / projects-error', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(membershipSupabase({ memberList: { data: [], error: null } }) as never)
    expect(await listProjectsForUser('u')).toEqual([])

    // defensive `data || []` fallback when supabase returns data:null, error:null
    vi.mocked(getServiceSupabase).mockReturnValue(membershipSupabase({ memberList: { data: null, error: null } }) as never)
    expect(await listProjectsForUser('u')).toEqual([])

    vi.mocked(getServiceSupabase).mockReturnValue(membershipSupabase({
      memberList: { data: null, error: { message: 'boom' } },
    }) as never)
    await expect(listProjectsForUser('u')).rejects.toThrow('boom')

    vi.mocked(getServiceSupabase).mockReturnValue(membershipSupabase({
      memberList: { data: [{ project_key: 'pk', role: 'guest', is_owner: false }], error: null },
      projectsIn: { data: [PROJECT_ROW], error: null },
    }) as never)
    expect(await listProjectsForUser('u')).toEqual([expect.objectContaining({ publicKey: 'pk', role: 'guest', capabilities: ['feedback:read', 'feedback:create'] })])

    vi.mocked(getServiceSupabase).mockReturnValue(membershipSupabase({
      memberList: { data: [{ project_key: 'pk', role: 'member', is_owner: false }], error: null },
      projectsIn: { data: null, error: null },
    }) as never)
    expect(await listProjectsForUser('u')).toEqual([])

    vi.mocked(getServiceSupabase).mockReturnValue(membershipSupabase({
      memberList: { data: [{ project_key: 'pk', role: 'member', is_owner: false }], error: null },
      projectsIn: { data: null, error: { message: 'boom' } },
    }) as never)
    await expect(listProjectsForUser('u')).rejects.toThrow('boom')
  })

  it.each([{ origins: ['https://example.com'] }, { origins: null }])(
    'claimProject atomically returns the created project with $origins allowed origins',
    async ({ origins }) => {
      const db = membershipSupabase({
        claimRpc: { data: { status: 'claimed', project: { ...PROJECT_ROW, allowed_origins: origins } }, error: null },
      })
      vi.mocked(getServiceSupabase).mockReturnValue(db as never)

      await expect(claimProject('u', 'pk', 'Acme')).resolves.toMatchObject({
        publicKey: 'pk', allowedOrigins: origins ?? [],
      })
      expect(db.rpc).toHaveBeenCalledWith('claim_project', {
        p_user_id: 'u', p_project_key: 'pk', p_name: 'Acme',
      })
    },
  )

  it.each(['not_found', 'already_claimed'])('claimProject maps %s', async (status) => {
    const db = membershipSupabase({ claimRpc: { data: { status }, error: null } })
    vi.mocked(getServiceSupabase).mockReturnValue(db as never)
    await expect(claimProject('u', 'pk')).rejects.toThrow(status)
    expect(db.rpc).toHaveBeenCalledWith('claim_project', {
      p_user_id: 'u', p_project_key: 'pk', p_name: null,
    })
  })

  it('claimProject fails closed for malformed success data and database errors', async () => {
    const malformedProjects = [
      undefined,
      'not-an-object',
      { ...PROJECT_ROW, allowed_origins: [], public_key: 'another-project' },
      { ...PROJECT_ROW, allowed_origins: [], slug: null },
      { ...PROJECT_ROW, allowed_origins: [], name: null },
      { ...PROJECT_ROW, allowed_origins: [42] },
      { ...PROJECT_ROW, allowed_origins: [], created_at: null },
      { ...PROJECT_ROW, allowed_origins: [], updated_at: null },
    ]
    for (const project of malformedProjects) {
      vi.mocked(getServiceSupabase).mockReturnValue(membershipSupabase({
        claimRpc: { data: { status: 'claimed', project }, error: null },
      }) as never)
      await expect(claimProject('u', 'pk')).rejects.toThrow('invalid_claim_result')
    }

    vi.mocked(getServiceSupabase).mockReturnValue(membershipSupabase({
      claimRpc: { data: { status: 'invalid_input' }, error: null },
    }) as never)
    await expect(claimProject('u', 'pk')).rejects.toThrow('invalid_claim_result')

    vi.mocked(getServiceSupabase).mockReturnValue(membershipSupabase({
      claimRpc: { data: null, error: null },
    }) as never)
    await expect(claimProject('u', 'pk')).rejects.toThrow('invalid_claim_result')

    vi.mocked(getServiceSupabase).mockReturnValue(membershipSupabase({
      claimRpc: { data: null, error: { message: 'db boom' } },
    }) as never)
    await expect(claimProject('u', 'pk')).rejects.toThrow('db boom')
  })
})

describe('project key helpers', () => {
  it('slugifyProjectKey lowercases, hyphenates, and trims edges', () => {
    expect(slugifyProjectKey('Acme Marketing Site!')).toBe('acme-marketing-site')
    expect(slugifyProjectKey('  --Hello-- ')).toBe('hello')
  })

  it('isValidProjectKey enforces charset, length, and hyphen rules', () => {
    expect(isValidProjectKey('acme-site')).toBe(true)
    expect(isValidProjectKey('a')).toBe(true)
    expect(isValidProjectKey('')).toBe(false)
    expect(isValidProjectKey('-acme')).toBe(false)
    expect(isValidProjectKey('acme--site')).toBe(false)
    expect(isValidProjectKey('Acme')).toBe(false)
    expect(isValidProjectKey('a'.repeat(64))).toBe(false)
  })

  it('isProjectKeyAvailable reflects whether a row exists', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(membershipSupabase({
      projectsSingle: { data: null, error: null },
    }) as never)
    expect(await isProjectKeyAvailable('free')).toBe(true)

    vi.mocked(getServiceSupabase).mockReturnValue(membershipSupabase({
      projectsSingle: { data: PROJECT_ROW, error: null },
    }) as never)
    expect(await isProjectKeyAvailable('taken')).toBe(false)
  })

  it('suggestAvailableProjectKey returns the base when free', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(membershipSupabase({
      projectsSingle: { data: null, error: null },
    }) as never)
    expect(await suggestAvailableProjectKey('acme')).toBe('acme')
  })

  it('suggestAvailableProjectKey appends a suffix when the base is taken', async () => {
    // base lookup hits a row → taken; first suffixed candidate lookup finds nothing → free
    const single = vi.fn()
      .mockResolvedValueOnce({ data: PROJECT_ROW, error: null })
      .mockResolvedValue({ data: null, error: null })
    vi.mocked(getServiceSupabase).mockReturnValue({
      from: vi.fn(() => ({
        select: vi.fn(() => ({ eq: vi.fn(() => ({ maybeSingle: single })) })),
      })),
    } as never)
    const suggestion = await suggestAvailableProjectKey('acme')
    expect(suggestion).toMatch(/^acme-[a-z0-9]{1,4}$/)
  })

  it('suggestAvailableProjectKey throws when no free key is found', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(membershipSupabase({
      projectsSingle: { data: PROJECT_ROW, error: null },
    }) as never)
    await expect(suggestAvailableProjectKey('acme')).rejects.toThrow('no_available_key')
  })
})

type NotifMocks = {
  notifSingle?: { data: unknown; error: { message: string } | null }
  notifList?: { data: unknown[] | null; error: { message: string } | null }
  notifUpdate?: { data: unknown[] | null; error: { message: string } | null }
  notifUpdateAllError?: { message: string } | null
}

function notifSupabase(m: NotifMocks = {}) {
  return {
    from: vi.fn((_table: string) => ({
      insert: vi.fn(() => ({
        select: vi.fn(() => ({
          single: vi.fn(() => Promise.resolve(m.notifSingle ?? { data: null, error: null })),
        })),
      })),
      select: vi.fn(() => {
        const chain = {
          eq: vi.fn(() => chain),
          order: vi.fn(() => chain),
          limit: vi.fn(() => chain),
          is: vi.fn(() => chain),
          then: (r: (v: unknown) => unknown) =>
            Promise.resolve(m.notifList ?? { data: [], error: null }).then(r),
        }
        return chain
      }),
      update: vi.fn(() => {
        const chain = {
          eq: vi.fn(() => chain),
          is: vi.fn(() => chain),
          select: vi.fn(() => Promise.resolve(m.notifUpdate ?? { data: [], error: null })),
          then: (r: (v: unknown) => unknown) =>
            Promise.resolve({ error: m.notifUpdateAllError ?? null }).then(r),
        }
        return chain
      }),
    })),
  }
}

describe('notifications helpers', () => {
  it('createOrIncrementCommentActivityNotification delegates to the atomic RPC', async () => {
    const maybeSingle = vi.fn().mockResolvedValue({
      data: {
        id: 'n',
        user_id: 'u',
        kind: 'comment.activity',
        payload: { projectKey: 'p', count: 2 },
        read_at: null,
        created_at: 't',
      },
      error: null,
    })
    const rpc = vi.fn(() => ({ maybeSingle }))
    vi.mocked(getServiceSupabase).mockReturnValue({ rpc } as never)

    const notification = await createOrIncrementCommentActivityNotification({
      userId: 'u',
      projectKey: 'p',
      projectName: 'Project',
      commentId: 'c',
      authorName: null,
      pageUrl: 'https://example.com',
    })

    expect(notification?.kind).toBe('comment.activity')
    expect(rpc).toHaveBeenCalledWith('create_or_increment_comment_activity_notification', {
      p_user_id: 'u',
      p_project_key: 'p',
      p_project_name: 'Project',
      p_comment_id: 'c',
      p_author_name: null,
      p_page_url: 'https://example.com',
    })

    vi.mocked(getServiceSupabase).mockReturnValue({
      rpc: vi.fn(() => ({ maybeSingle: vi.fn().mockResolvedValue({ data: null, error: { message: 'boom' } }) })),
    } as never)
    await expect(createOrIncrementCommentActivityNotification({
      userId: 'u',
      projectKey: 'p',
      projectName: 'Project',
      commentId: 'c',
      pageUrl: 'https://example.com',
    })).rejects.toThrow('boom')
  })

  it('returns nothing when the database adds no notification', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue({
      rpc: vi.fn(() => ({ maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }) })),
    } as never)
    await expect(createOrIncrementCommentActivityNotification({
      userId: 'guest', projectKey: 'p', projectName: 'Project', commentId: 'c', pageUrl: 'https://example.com',
    })).resolves.toBeNull()
  })

  it('notifyProjectMembersOfCommentActivity increments every project member notification', async () => {
    const rpcSingle = vi.fn().mockResolvedValue({
      data: {
        id: 'n',
        user_id: 'u1',
        kind: 'comment.activity',
        payload: { projectKey: 'p', count: 1 },
        read_at: null,
        created_at: 't',
      },
      error: null,
    })
    const rpc = vi.fn(() => ({ maybeSingle: rpcSingle }))
    vi.mocked(getServiceSupabase).mockReturnValue({
      rpc,
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn(() => Promise.resolve({
            data: [
              { user_id: 'u1' },
              { user_id: 'u2' },
            ],
            error: null,
          })),
        })),
      })),
    } as never)

    await notifyProjectMembersOfCommentActivity({
      projectKey: 'p',
      projectName: 'Project',
      commentId: 'c',
      pageUrl: 'https://example.com',
    })

    expect(rpc).toHaveBeenCalledTimes(2)
    expect(rpc).toHaveBeenCalledWith('create_or_increment_comment_activity_notification', expect.objectContaining({
      p_author_name: null,
    }))
  })

  it('removes derived activity metadata from guest notifications when feedback becomes internal', async () => {
    const deleteEq = vi.fn()
    const deleteChain = {
      in: vi.fn(() => deleteChain),
      eq: deleteEq,
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ error: null }).then(resolve),
    }
    deleteEq.mockImplementation(() => deleteChain)
    const memberRoleEq = vi.fn().mockResolvedValue({ data: [{ user_id: 'guest-1' }], error: null })
    const memberProjectEq = vi.fn(() => ({ eq: memberRoleEq }))
    vi.mocked(getServiceSupabase).mockReturnValue({
      from: vi.fn((table: string) => table === 'project_members'
        ? { select: vi.fn(() => ({ eq: memberProjectEq })) }
        : { delete: vi.fn(() => deleteChain) }),
    } as never)

    await removeGuestCommentActivityNotifications('p', 'c')

    expect(deleteChain.in).toHaveBeenCalledWith('user_id', ['guest-1'])
    expect(deleteEq).toHaveBeenCalledWith('kind', 'comment.activity')
    expect(deleteEq).toHaveBeenCalledWith('payload->>projectKey', 'p')
    expect(deleteEq).toHaveBeenCalledWith('payload->>latestCommentId', 'c')
  })

  it('handles empty guest lists and cleanup query failures', async () => {
    const members = (result: { data: unknown; error: { message: string } | null }) => ({
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn(() => ({ eq: vi.fn().mockResolvedValue(result) })),
        })),
      })),
    })
    vi.mocked(getServiceSupabase).mockReturnValue(members({ data: null, error: null }) as never)
    await expect(removeGuestCommentActivityNotifications('p', 'c')).resolves.toBeUndefined()

    vi.mocked(getServiceSupabase).mockReturnValue(members({ data: null, error: { message: 'members down' } }) as never)
    await expect(removeGuestCommentActivityNotifications('p', 'c')).rejects.toThrow('members down')

    const deleteChain = {
      in: vi.fn(), eq: vi.fn(),
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ error: { message: 'cleanup down' } }).then(resolve),
    }
    deleteChain.in.mockReturnValue(deleteChain); deleteChain.eq.mockReturnValue(deleteChain)
    vi.mocked(getServiceSupabase).mockReturnValue({
      from: vi.fn((table: string) => table === 'project_members'
        ? { select: vi.fn(() => ({ eq: vi.fn(() => ({ eq: vi.fn().mockResolvedValue({ data: [{ user_id: 'guest' }], error: null }) })) })) }
        : { delete: vi.fn(() => deleteChain) }),
    } as never)
    await expect(removeGuestCommentActivityNotifications('p', 'c')).rejects.toThrow('cleanup down')
  })

  it('listProjectMemberIds returns member ids without resolving auth emails', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    vi.mocked(getServiceSupabase).mockReturnValue({
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn(() => Promise.resolve({
            data: [{ user_id: 'u1' }, { user_id: 'u2' }],
            error: null,
          })),
        })),
      })),
    } as never)

    await expect(listProjectMemberIds('p')).resolves.toEqual(['u1', 'u2'])
    expect(fetchMock).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('listProjectMemberIds handles empty results and errors', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue({
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn(() => Promise.resolve({ data: null, error: null })),
        })),
      })),
    } as never)

    await expect(listProjectMemberIds('p')).resolves.toEqual([])

    vi.mocked(getServiceSupabase).mockReturnValue({
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn(() => Promise.resolve({ data: null, error: { message: 'members boom' } })),
        })),
      })),
    } as never)

    await expect(listProjectMemberIds('p')).rejects.toThrow('members boom')
  })

  it('createNotification: success / error', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(notifSupabase({
      notifSingle: { data: { id: 'n', user_id: 'u', kind: 'invite.received', payload: { x: 1 }, read_at: null, created_at: 't' }, error: null },
    }) as never)
    const n = await createNotification({ userId: 'u', kind: 'invite.received', payload: { x: 1 } })
    expect(n.id).toBe('n')

    vi.mocked(getServiceSupabase).mockReturnValue(notifSupabase({
      notifSingle: { data: null, error: { message: 'boom' } },
    }) as never)
    await expect(createNotification({ userId: 'u', kind: 'invite.received' })).rejects.toThrow('boom')
  })

  it('listNotificationsForUser: respects unreadOnly + default options + null fallback + error', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(notifSupabase({
      notifList: { data: [{ id: 'n1', user_id: 'u', kind: 'invite.received', payload: null, read_at: null, created_at: 't' }], error: null },
    }) as never)
    expect((await listNotificationsForUser('u', { unreadOnly: true, limit: 10 })).length).toBe(1)
    expect((await listNotificationsForUser('u')).length).toBe(1)

    // defensive `data || []` fallback
    vi.mocked(getServiceSupabase).mockReturnValue(notifSupabase({
      notifList: { data: null, error: null },
    }) as never)
    expect(await listNotificationsForUser('u')).toEqual([])

    vi.mocked(getServiceSupabase).mockReturnValue(notifSupabase({
      notifList: { data: null, error: { message: 'boom' } },
    }) as never)
    await expect(listNotificationsForUser('u')).rejects.toThrow('boom')
  })

  it('markNotificationRead: hit / miss / error', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(notifSupabase({
      notifUpdate: { data: [{ id: 'n' }], error: null },
    }) as never)
    expect(await markNotificationRead('n', 'u')).toBe(true)

    vi.mocked(getServiceSupabase).mockReturnValue(notifSupabase({
      notifUpdate: { data: [], error: null },
    }) as never)
    expect(await markNotificationRead('n', 'u')).toBe(false)

    vi.mocked(getServiceSupabase).mockReturnValue(notifSupabase({
      notifUpdate: { data: null, error: { message: 'boom' } },
    }) as never)
    await expect(markNotificationRead('n', 'u')).rejects.toThrow('boom')
  })

  it('markAllNotificationsRead: success / error', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(notifSupabase({}) as never)
    await markAllNotificationsRead('u')

    vi.mocked(getServiceSupabase).mockReturnValue(notifSupabase({
      notifUpdateAllError: { message: 'boom' },
    }) as never)
    await expect(markAllNotificationsRead('u')).rejects.toThrow('boom')
  })
})

type InviteRow = {
  project_key: string
  email: string
  role: 'admin' | 'member' | 'guest'
  invited_by: string
  created_at: string
  expires_at: string
}

type InviteMocks = {
  inviteSingle?: { data: InviteRow | null; error: { message: string } | null }
  inviteList?: { data: InviteRow[] | null; error: { message: string } | null }
  inviteInsertResult?: { data: InviteRow | null; error: { code?: string; message: string } | null }
  inviteDeleteError?: { message: string } | null
  inviteRestoreError?: { code?: string; message: string } | null
  inviteRestoreRejection?: unknown
  memberInsertError?: { code?: string; message: string } | null
  memberSingle?: { data: { role: string; is_owner: boolean } | null; error: { message: string } | null }
  acceptResult?: { data: unknown; error: { message: string } | null }
}

function inviteSupabase(m: InviteMocks = {}) {
  const inviteInsert = vi.fn(() => {
    const chain = {
      select: vi.fn(() => ({
        single: vi.fn(() => Promise.resolve(m.inviteInsertResult ?? { data: null, error: null })),
      })),
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => (
        m.inviteRestoreRejection === undefined
          ? Promise.resolve({ error: m.inviteRestoreError ?? null }).then(resolve)
          : Promise.reject(m.inviteRestoreRejection).then(resolve, reject)
      ),
    }
    return chain
  })
  const inviteDelete = vi.fn(() => {
    const chain = {
      eq: vi.fn(() => chain),
      lte: vi.fn(() => chain),
      select: vi.fn(() => chain),
      maybeSingle: vi.fn(() => Promise.resolve({
        ...(m.inviteSingle ?? { data: null, error: null }),
        error: m.inviteDeleteError ?? m.inviteSingle?.error ?? null,
      })),
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [], error: m.inviteDeleteError ?? null }).then(resolve),
    }
    return chain
  })
  return {
    inviteInsert,
    inviteDelete,
    rpc: vi.fn(async () => m.acceptResult ?? { data: null, error: null }),
    from: vi.fn((table: string) => {
      if (table === 'project_invites') {
        return {
          insert: inviteInsert,
          select: vi.fn(() => {
            const chain = {
              eq: vi.fn(() => chain),
              gt: vi.fn(() => chain),
              order: vi.fn(() => chain),
              maybeSingle: vi.fn(() => Promise.resolve(m.inviteSingle ?? { data: null, error: null })),
              then: (r: (v: unknown) => unknown) =>
                Promise.resolve(m.inviteList ?? { data: [], error: null }).then(r),
            }
            return chain
          }),
          delete: inviteDelete,
        }
      }
      if (table === 'project_members') {
        return {
          insert: vi.fn(() => Promise.resolve({ error: m.memberInsertError ?? null })),
          select: vi.fn(() => ({ eq: vi.fn(() => ({ eq: vi.fn(() => ({ maybeSingle: vi.fn(() => Promise.resolve(m.memberSingle ?? { data: null, error: null })) })) })) })),
        }
      }
      throw new Error(`Unmocked table ${table}`)
    }),
  }
}

describe('invite helpers', () => {
  const INVITE: InviteRow = { project_key: 'p', email: 'x@y.z', role: 'member', invited_by: 'inviter-1', created_at: 't', expires_at: 'e' }

  it('reserveInvite: counts the sender, then the project, and stops at the first limit', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 0, error: null })
    vi.mocked(getServiceSupabase).mockReturnValue({ rpc } as never)
    await expect(reserveInvite('u', 'p')).resolves.toBe(0)
    expect(rpc.mock.calls).toEqual(['invite-user:u', 'invite-project:p'].map((key) =>
      ['mcp_reserve_window', { p_key: key, p_limit: 20, p_window: '10 minutes' }]))

    rpc.mockClear().mockResolvedValueOnce({ data: 90, error: null })
    await expect(reserveInvite('u', 'p')).resolves.toBe(90)
    expect(rpc).toHaveBeenCalledTimes(1)

    rpc.mockResolvedValueOnce({ data: null, error: { message: 'boom' } })
    await expect(reserveInvite('u', 'p')).rejects.toThrow('boom')
    rpc.mockResolvedValueOnce({ data: null, error: null })
    await expect(reserveInvite('u', 'p')).rejects.toThrow('invalid_limiter_reply')
  })

  it('reserveRoleChangeEmail: counts per project and member', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: 90, error: null })
    vi.mocked(getServiceSupabase).mockReturnValue({ rpc } as never)
    await expect(reserveRoleChangeEmail('p', 'u')).resolves.toBe(90)
    expect(rpc.mock.calls).toEqual([['mcp_reserve_window', { p_key: 'role-email:p:u', p_limit: 10, p_window: '1 hour' }]])
  })

  it('createInvite: success / already_invited / other error', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(inviteSupabase({
      inviteInsertResult: { data: INVITE, error: null },
    }) as never)
    expect((await createInvite({ projectKey: 'p', email: 'X@Y.Z', role: 'member', invitedBy: 'inviter-1' })).email).toBe('x@y.z')

    vi.mocked(getServiceSupabase).mockReturnValue(inviteSupabase({
      inviteInsertResult: { data: null, error: { code: '23505', message: 'dup' } },
    }) as never)
    await expect(createInvite({ projectKey: 'p', email: 'x@y.z', role: 'member', invitedBy: 'i' })).rejects.toThrow('already_invited')

    vi.mocked(getServiceSupabase).mockReturnValue(inviteSupabase({
      inviteInsertResult: { data: null, error: { code: '50000', message: 'boom' } },
    }) as never)
    await expect(createInvite({ projectKey: 'p', email: 'x@y.z', role: 'member', invitedBy: 'i' })).rejects.toThrow('boom')

    vi.mocked(getServiceSupabase).mockReturnValue(inviteSupabase({
      inviteInsertResult: { data: null, error: { code: 'P0001', message: 'agent_seat_limit_reached' } },
    }) as never)
    await expect(createInvite({ projectKey: 'p', email: 'x@y.z', role: 'member', invitedBy: 'i' })).rejects.toThrow('agent_seat_limit_reached')

    const client = inviteSupabase({ inviteDeleteError: { message: 'delete boom' } })
    vi.mocked(getServiceSupabase).mockReturnValue(client as never)
    await expect(createInvite({ projectKey: 'p', email: 'x@y.z', role: 'member', invitedBy: 'i' })).rejects.toThrow('delete boom')
    expect(client.inviteInsert).not.toHaveBeenCalled()
  })

  it('listInvitesForEmail: success / null fallback / error', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(inviteSupabase({
      inviteList: { data: [INVITE], error: null },
    }) as never)
    expect((await listInvitesForEmail('X@Y.Z')).map((i) => i.projectKey)).toEqual(['p'])

    // defensive `data || []` fallback
    vi.mocked(getServiceSupabase).mockReturnValue(inviteSupabase({
      inviteList: { data: null, error: null },
    }) as never)
    expect(await listInvitesForEmail('x@y.z')).toEqual([])

    vi.mocked(getServiceSupabase).mockReturnValue(inviteSupabase({
      inviteList: { data: null, error: { message: 'boom' } },
    }) as never)
    await expect(listInvitesForEmail('x@y.z')).rejects.toThrow('boom')
  })

  it('acceptInvite delegates the atomic seat conversion and normalizes results', async () => {
    const client = inviteSupabase({ acceptResult: { data: 'inviter-1', error: null } })
    vi.mocked(getServiceSupabase).mockReturnValue(client as never)
    await expect(acceptInvite('u', ' X@Y.Z ', 'p')).resolves.toBe('inviter-1')
    expect(client.rpc).toHaveBeenCalledWith('accept_project_invite_with_seat', {
      p_user: 'u', p_email: 'x@y.z', p_project: 'p',
    })

    vi.mocked(getServiceSupabase).mockReturnValue(inviteSupabase({ acceptResult: { data: null, error: null } }) as never)
    await expect(acceptInvite('u', 'x@y.z', 'p')).resolves.toBeNull()
  })

  it('declineInvite: not_found / happy', async () => {
    vi.mocked(getServiceSupabase).mockReturnValue(inviteSupabase({ inviteSingle: { data: null, error: null } }) as never)
    await expect(declineInvite('x@y.z', 'p')).rejects.toThrow('not_found')

    vi.mocked(getServiceSupabase).mockReturnValue(inviteSupabase({ inviteSingle: { data: INVITE, error: null } }) as never)
    expect(await declineInvite('x@y.z', 'p')).toBe('inviter-1')
  })

  it.each([
    ['database says not_found', 'not_found detail', 'not_found'],
    ['database denies the sixth seat', 'agent_seat_limit_reached detail', 'agent_seat_limit_reached'],
    ['unknown database error', 'boom', 'boom'],
  ])('acceptInvite maps %s', async (_label, message, expected) => {
    vi.mocked(getServiceSupabase).mockReturnValue(inviteSupabase({ acceptResult: { data: null, error: { message } } }) as never)
    await expect(acceptInvite('u', 'x@y.z', 'p')).rejects.toThrow(expected)
  })
})

describe('findUserIdByEmail', () => {
  const origFetch = globalThis.fetch

  beforeEach(() => {
    vi.stubEnv('SUPABASE_URL', 'https://supa.example')
    vi.stubEnv('SUPABASE_SECRET_KEY', 'sb_secret_test')
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    globalThis.fetch = origFetch
  })

  it('returns null when secret key is missing', async () => {
    delete process.env.SUPABASE_SECRET_KEY
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '')
    expect(await findUserIdByEmail('x@y.z')).toBeNull()
  })

  it('accepts the legacy service-role variable during cutover', async () => {
    delete process.env.SUPABASE_SECRET_KEY
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '')
    process.env.SUPABASE_SECRET_KEY = ''
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'header.payload.signature'
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({
      users: [{ id: 'u-legacy', email: 'x@y.z' }],
    }), { status: 200 })) as never

    expect(await findUserIdByEmail('x@y.z')).toBe('u-legacy')
    expect(fetch).toHaveBeenCalledWith(expect.any(String), { headers: {
      apikey: 'header.payload.signature', Authorization: 'Bearer header.payload.signature',
    } })
  })

  it('returns null when SUPABASE_URL is missing', async () => {
    delete process.env.SUPABASE_URL
    expect(await findUserIdByEmail('x@y.z')).toBeNull()
  })

  it('returns null when admin endpoint returns non-OK', async () => {
    globalThis.fetch = vi.fn(async () => new Response('nope', { status: 500 })) as never
    expect(await findUserIdByEmail('x@y.z')).toBeNull()
  })

  it('returns the matching user id when found', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      users: [{ id: 'u-1', email: 'X@Y.Z' }],
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as never
    globalThis.fetch = fetchMock
    expect(await findUserIdByEmail('x@y.z')).toBe('u-1')
    expect(fetchMock).toHaveBeenCalledWith(
      'https://supa.example/auth/v1/admin/users?email=x%40y.z',
      { headers: { apikey: 'sb_secret_test' } },
    )
  })

  it('returns null when fetch throws', async () => {
    globalThis.fetch = vi.fn(async () => { throw new Error('net') }) as never
    expect(await findUserIdByEmail('x@y.z')).toBeNull()
  })

  it('returns null when response shape is unexpected', async () => {
    globalThis.fetch = vi.fn(async () => new Response('{}', {
      status: 200, headers: { 'content-type': 'application/json' },
    })) as never
    expect(await findUserIdByEmail('x@y.z')).toBeNull()
  })
})

describe('comment functions', () => {
  type QueryResult = { data: unknown; error: { message: string } | null }

  const TEXT_RANGE_ROW = {
    id: 'comment-1',
    project_id: 'pk',
    url: 'https://example.com/pricing',
    x: 10,
    y: 20,
    element: 'section.plans > p.disclaimer',
    comment: 'Soften this copy',
    status: 'pending',
    implementation_status: 'unassigned' as const,
    claimed_by_agent_id: null,
    image_url: null,
    author_name: null,
    target_type: 'text_range',
    anchor: { kind: 'text_range', selectedText: 'términos y condiciones' },
    created_at: '2026-06-01T00:00:00Z',
    updated_at: '2026-06-01T00:00:00Z',
  }

  const LEGACY_ROW = {
    ...TEXT_RANGE_ROW,
    id: 'comment-2',
    target_type: null,
    anchor: null,
  }

  function buildCommentsSupabase(opts: {
    result?: QueryResult
    shareItems?: Array<{ comment_id: string }>
    signedResult?: { data: { signedUrl: string } | null; error: { message: string } | null }
  } = {}) {
    const result = opts.result ?? { data: null, error: null }
    const selects: string[] = []
    const inserts: unknown[] = []
    const eq = vi.fn(() => chain)

    const chain = {
      insert: vi.fn((rows: unknown[]) => {
        inserts.push(rows[0])
        return chain
      }),
      update: vi.fn(() => chain),
      select: vi.fn((columns: string) => {
        selects.push(columns)
        return chain
      }),
      eq,
      in: vi.fn(() => chain),
      order: vi.fn(() => Promise.resolve(result)),
      single: vi.fn(() => Promise.resolve(result)),
      maybeSingle: vi.fn(() => Promise.resolve(result)),
    }

    const createSignedUrl = vi.fn().mockResolvedValue(opts.signedResult ?? { data: { signedUrl: 'https://signed/private' }, error: null })
    const supabase = {
      rpc: vi.fn(() => chain),
      from: vi.fn((table: string) => {
        if (table === 'feedback_share_items') {
          return {
            select: vi.fn(() => ({
              eq: vi.fn(() => Promise.resolve({ data: opts.shareItems ?? [], error: null })),
            })),
          }
        }
        return chain
      }),
      storage: { from: vi.fn(() => ({ createSignedUrl })) },
    }

    vi.mocked(getServiceSupabase).mockReturnValue(supabase as never)
    return { selects, inserts, createSignedUrl, eq }
  }

  it('createPublicComment inserts target metadata and selects it back', async () => {
    const { selects, inserts } = buildCommentsSupabase({
      result: { data: TEXT_RANGE_ROW, error: null },
    })

    const created = await createPublicComment({
      projectKey: 'pk',
      userId: 'signed-in-user',
      pageUrl: 'https://example.com/pricing',
      x: 10,
      y: 20,
      selector: 'section.plans > p.disclaimer',
      body: 'Soften this copy',
      targetType: 'text_range',
      anchor: { kind: 'text_range', selectedText: 'términos y condiciones' },
    })

    expect((inserts[0] as Record<string, unknown>).target_type).toBe('text_range')
    expect((inserts[0] as Record<string, unknown>).anchor).toEqual({
      kind: 'text_range',
      selectedText: 'términos y condiciones',
    })
    expect((inserts[0] as Record<string, unknown>).visibility).toBe('shared')
    expect((inserts[0] as Record<string, unknown>).created_by_user_id).toBe('signed-in-user')
    expect(selects[0]).toContain('target_type, anchor')
    expect(created.targetType).toBe('text_range')
    expect(created.anchor).toEqual({ kind: 'text_range', selectedText: 'términos y condiciones' })
  })

  it('createPublicComment defaults to element_point with no anchor', async () => {
    const { inserts } = buildCommentsSupabase({ result: { data: LEGACY_ROW, error: null } })

    const created = await createPublicComment({
      projectKey: 'pk',
      pageUrl: 'https://example.com/pricing',
      x: 10,
      y: 20,
      selector: 'body',
      body: 'Hi',
    })

    expect((inserts[0] as Record<string, unknown>).target_type).toBe('element_point')
    expect((inserts[0] as Record<string, unknown>).anchor).toBeNull()
    expect(created.targetType).toBe('element_point')
    expect(created.anchor).toBeNull()
  })

  it('createPublicComment propagates insert errors', async () => {
    buildCommentsSupabase({ result: { data: null, error: { message: 'comment boom' } } })

    await expect(createPublicComment({
      projectKey: 'pk',
      pageUrl: 'https://example.com/pricing',
      x: 10,
      y: 20,
      selector: 'body',
      body: 'Hi',
    })).rejects.toThrow('comment boom')
  })

  it('listComments maps legacy rows to element_point and selects target metadata', async () => {
    const { selects, eq } = buildCommentsSupabase({ result: { data: [LEGACY_ROW], error: null } })

    const comments = await listComments('pk')

    expect(selects[0]).toContain('target_type, anchor')
    expect(comments[0].targetType).toBe('element_point')
    expect(comments[0].anchor).toBeNull()
    expect(comments[0].visibility).toBe('shared')
    expect(eq).toHaveBeenCalledWith('visibility', 'shared')
  })

  it('signs private extension screenshots for authenticated project comments', async () => {
    const extensionRow = { ...LEGACY_ROW, source: 'extension', screenshot_storage_path: 'user/comment.png' }
    const { createSignedUrl } = buildCommentsSupabase({ result: { data: [extensionRow], error: null } })

    const comments = await listProjectComments('pk')

    expect(comments[0].imageUrl).toBe('https://signed/private')
    expect(createSignedUrl).toHaveBeenCalledWith('user/comment.png', 300)
  })

  it('tolerates missing private screenshots but rejects signing failures', async () => {
    const extensionRow = { ...LEGACY_ROW, source: 'extension', screenshot_storage_path: 'user/comment.png' }
    buildCommentsSupabase({
      result: { data: [extensionRow], error: null },
      signedResult: { data: null, error: { message: 'Object not found' } },
    })
    await expect(listProjectComments('pk')).resolves.toEqual([
      expect.objectContaining({ imageUrl: null }),
    ])

    buildCommentsSupabase({
      result: { data: [extensionRow], error: null },
      signedResult: { data: null, error: { message: 'storage down' } },
    })
    await expect(listProjectComments('pk')).rejects.toThrow('Screenshot signing failed: storage down')
  })

  it('getComment selects target metadata and maps text_range rows', async () => {
    const { selects } = buildCommentsSupabase({ result: { data: TEXT_RANGE_ROW, error: null } })

    const comment = await getComment('comment-1')

    expect(selects[0]).toContain('target_type, anchor')
    expect(comment?.targetType).toBe('text_range')
  })

  it('getComment returns null for missing comments', async () => {
    buildCommentsSupabase({ result: { data: null, error: null } })
    expect(await getComment('missing')).toBeNull()
  })

  it('updateReviewStatus keeps target metadata in its response', async () => {
    const { selects } = buildCommentsSupabase({ result: { data: TEXT_RANGE_ROW, error: null } })

    const comment = await updateReviewStatus('project-1', 'comment-1', 'accepted')

    expect(selects[0]).toContain('target_type, anchor')
    expect(comment.anchor).toEqual({ kind: 'text_range', selectedText: 'términos y condiciones' })
  })

  it('updates comment visibility and handles missing rows or database errors', async () => {
    buildCommentsSupabase({ result: { data: { ...TEXT_RANGE_ROW, visibility: 'internal' }, error: null } })
    await expect(updateCommentVisibility('pk', 'comment-1', 'internal')).resolves.toMatchObject({ visibility: 'internal' })

    buildCommentsSupabase({ result: { data: null, error: null } })
    await expect(updateCommentVisibility('pk', 'missing', 'shared')).resolves.toBeNull()

    buildCommentsSupabase({ result: { data: null, error: { message: 'visibility down' } } })
    await expect(updateCommentVisibility('pk', 'comment-1', 'internal')).rejects.toThrow('visibility down')
  })

  it('updateImplementationStatus keeps target metadata in its response', async () => {
    const { selects } = buildCommentsSupabase({ result: { data: TEXT_RANGE_ROW, error: null } })

    const comment = await updateImplementationStatus('comment-1', { implementationStatus: 'claimed' })

    expect(selects[0]).toContain('target_type, anchor')
    expect(comment.targetType).toBe('text_range')
  })

  it('maps atomic agent operation results and propagates RPC failures', async () => {
    const single = vi.fn()
      .mockResolvedValueOnce({
        data: { outcome: 'applied', event_id: 91, comment_row: TEXT_RANGE_ROW },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { outcome: 'duplicate', event_id: 91, comment_row: null },
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: { message: 'operation failed' } })
    const rpc = vi.fn(() => ({ single }))
    vi.mocked(getServiceSupabase).mockReturnValue({ rpc } as never)

    await expect(applyAgentFeedbackOperation({
      shareId: 'share-1',
      tokenHash: 'hash',
      commentId: 'comment-1',
      agentId: 'agent-1',
      idempotencyKey: 'key-1',
      operation: 'comment.complete',
      eventType: 'comment.ready_for_testing',
      payload: { idempotencyKey: 'key-1' },
      implementationStatus: 'ready_for_testing',
    })).resolves.toMatchObject({
      outcome: 'applied', feedbackEventId: 91, comment: { targetType: 'text_range' },
    })
    expect(rpc).toHaveBeenCalledWith('apply_agent_feedback_operation', expect.objectContaining({
      p_implementation_status: 'ready_for_testing',
    }))

    await expect(applyAgentFeedbackOperation({
      shareId: 'share-1',
      tokenHash: 'hash',
      commentId: 'comment-1',
      agentId: 'agent-1',
      idempotencyKey: 'key-2',
      operation: 'comment.note',
      eventType: 'comment.noted',
      payload: {},
    })).resolves.toEqual({ outcome: 'duplicate', feedbackEventId: 91, comment: null })
    expect(rpc).toHaveBeenLastCalledWith('apply_agent_feedback_operation', expect.objectContaining({
      p_implementation_status: null,
    }))

    await expect(applyAgentFeedbackOperation({
      shareId: 'share-1',
      tokenHash: 'hash',
      commentId: 'comment-1',
      agentId: 'agent-1',
      idempotencyKey: 'key-3',
      operation: 'comment.start',
      eventType: 'comment.started',
      payload: {},
    })).rejects.toThrow('operation failed')
  })

  it('accepted-comment queries select target metadata', async () => {
    for (const run of [
      () => listAcceptedCommentsForPage('pk', 'https://example.com/pricing'),
      () => listAcceptedCommentsByIds('pk', ['comment-1']),
      () => listAcceptedCommentsForProject('pk'),
    ]) {
      const { selects } = buildCommentsSupabase({ result: { data: [TEXT_RANGE_ROW], error: null } })
      const comments = await run()
      expect(selects[0]).toContain('target_type, anchor')
      expect(comments[0].targetType).toBe('text_range')
    }
  })

  it('listCommentsForShare selects target metadata for selection shares', async () => {
    const { selects } = buildCommentsSupabase({
      result: { data: [TEXT_RANGE_ROW], error: null },
      shareItems: [{ comment_id: 'comment-1' }],
    })

    const comments = await listCommentsForShare({
      id: 'share-1',
      projectId: 'pk',
      scopeType: 'selection',
      scopePageUrl: null,
    },'hash')

    expect(selects[0]).toContain('target_type, anchor')
    expect(comments[0].anchor).toEqual({ kind: 'text_range', selectedText: 'términos y condiciones' })
  })
})

it('authorizes the acting user inside the project feedback read RPC', async () => {
  const rpc = vi.fn(() => { const q: any = { select: () => q, eq: () => q, order: async () => ({ data: [], error: null }) }; return q })
  vi.mocked(getServiceSupabase).mockReturnValue({ rpc } as never)
  expect(await listProjectComments('pk', { actorUserId: 'u' })).toEqual([])
  expect(rpc).toHaveBeenCalledWith('read_project_feedback', { p_project: 'pk', p_actor: 'u' })
})
it('fails a share read on an atomic access rejection and handles missing rows', async () => {
  const share = { id: 's', projectId: 'p', scopeType: 'project' as const, scopePageUrl: null }
  for (const result of [{ data: null, error: { message: 'share_unavailable' } }, { data: null, error: null }]) {
    vi.mocked(getServiceSupabase).mockReturnValue({ rpc: () => ({ select: () => ({ order: async () => result }) }) } as never)
    if (result.error) await expect(listCommentsForShare(share,'hash')).rejects.toThrow('share_unavailable')
    else expect(await listCommentsForShare(share,'hash')).toEqual([])
  }
})

it('paginates project memberships before fetching projects and forwards exact name filters', async () => {
  const calls: unknown[] = []
  const result = { data: [], error: null }
  const query: Record<string, unknown> = { then: (done: (value: unknown) => void) => done(result) }
  for (const method of ['select', 'eq', 'gt', 'order', 'limit']) query[method] = (...args: unknown[]) => { calls.push([method, ...args]); return query }
  vi.mocked(getServiceSupabase).mockReturnValue({ from: () => query } as never)
  expect(await listProjectsForUser('user', { after: 'a', name: 'Acme', limit: 21 })).toEqual([])
  expect(calls).toContainEqual(['gt', 'project_key', 'a'])
  expect(calls).toContainEqual(['eq', 'projects.name', 'Acme'])
  expect(calls).toContainEqual(['limit', 21])
})
it('applies feedback keyset pagination and explicit selection at the database boundary', async () => {
  const calls: unknown[] = []
  const query: Record<string, unknown> = { then: (done: (value: unknown) => void) => done({ data: [], error: null }) }
  for (const method of ['select', 'eq', 'in', 'or', 'order', 'limit']) query[method] = (...args: unknown[]) => { calls.push([method, ...args]); return query }
  vi.mocked(getServiceSupabase).mockReturnValue({ rpc: () => query } as never)
  expect(await listProjectComments('project', { actorUserId: 'user', readyForAgent: true, ids: ['id'], cursor: { createdAt: '2026-01-01T00:00:00Z', id: 'id' }, limit: 21 })).toEqual([])
  expect(calls).toContainEqual(['eq', 'status', 'approved'])
  expect(calls).toContainEqual(['or', 'implementation_status.is.null,implementation_status.not.in.(ready_for_testing,done)'])
  expect(calls).toContainEqual(['in', 'id', ['id']])
  expect(calls).toContainEqual(['or', 'created_at.lt.2026-01-01T00:00:00Z,and(created_at.eq.2026-01-01T00:00:00Z,id.lt.id)'])
  expect(calls).toContainEqual(['order', 'id', { ascending: false }])
  expect(calls).toContainEqual(['limit', 21])
})

describe('project activity and workspace name', () => {
  it('deletes an owned project through one RPC and passes its status back', async () => {
    const rpc = vi.fn(async () => ({ data: 'forbidden', error: null }))
    vi.mocked(getServiceSupabase).mockReturnValue({ rpc } as never)
    expect(await deleteOwnedProject('p', 'u')).toBe('forbidden')
    expect(rpc).toHaveBeenCalledWith('delete_owned_project', { p_project: 'p', p_actor: 'u' })
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'tracker_dispatch_in_progress' } } as never)
    await expect(deleteOwnedProject('p', 'u')).rejects.toThrow('tracker_dispatch_in_progress')
  })

  it('maps project activity rows by project and asks for agents seen in the last 90 seconds', async () => {
    vi.useFakeTimers({ now: new Date('2026-01-01T00:01:30Z') })
    const rpc = vi.fn(async () => ({ data: [{ project_key: 'p', open_count: 2, agent_live: true }], error: null }))
    vi.mocked(getServiceSupabase).mockReturnValue({ rpc } as never)
    expect(await listProjectActivity('u')).toEqual(new Map([['p', { openCount: 2, agentLive: true }]]))
    expect(rpc).toHaveBeenCalledWith('project_activity', { p_actor: 'u', p_live_since: '2026-01-01T00:00:00.000Z' })
    vi.useRealTimers()
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc boom' } } as never)
    await expect(listProjectActivity('u')).rejects.toThrow('rpc boom')
  })

  it('maps agent runs with every outcome and labels MCP agents by their own id', async () => {
    vi.useFakeTimers({ now: new Date('2026-01-01T00:01:30Z') })
    const outcomes = ['running', 'completed', 'blocked', 'stopped'] as const
    const rows = outcomes.map((outcome, n) => ({ share_id: 's', project_key: 'p', agent_id: n ? `agent-${n}` : 'mcp:w:claude', started_at: 'a', ended_at: 'b', steps: n, comments_completed: 1, outcome }))
    const rpc = vi.fn(async () => ({ data: rows, error: null }))
    vi.mocked(getServiceSupabase).mockReturnValue({ rpc } as never)
    const runs = await listAgentRuns(['p', 'q'], 50)
    expect(rpc).toHaveBeenCalledWith('agent_runs', { p_projects: ['p', 'q'], p_live_since: '2026-01-01T00:00:00.000Z', p_limit: 50 })
    vi.useRealTimers()
    expect(runs.map((run) => run.outcome)).toEqual([...outcomes])
    expect(runs[0]).toEqual({ id: 's:mcp:w:claude', projectKey: 'p', agentLabel: 'claude', startedAt: 'a', endedAt: 'b', steps: 0, commentsCompleted: 1, outcome: 'running' })
    expect(runs[1]).toMatchObject({ id: 's:agent-1', agentLabel: 'agent-1' })
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'runs boom' } } as never)
    await expect(listAgentRuns([], 1)).rejects.toThrow('runs boom')
  })

  it('reads the workspace name, or null when none is saved', async () => {
    const maybeSingle = vi.fn()
    const eq = vi.fn(() => ({ maybeSingle }))
    const select = vi.fn(() => ({ eq }))
    const from = vi.fn(() => ({ select }))
    vi.mocked(getServiceSupabase).mockReturnValue({ from } as never)
    maybeSingle.mockResolvedValueOnce({ data: { name: 'Acme' }, error: null })
    expect(await getWorkspaceName('u')).toBe('Acme')
    expect(from).toHaveBeenCalledWith('workspaces')
    expect(eq).toHaveBeenCalledWith('user_id', 'u')
    maybeSingle.mockResolvedValueOnce({ data: null, error: null })
    expect(await getWorkspaceName('u')).toBeNull()
    maybeSingle.mockResolvedValueOnce({ data: null, error: { message: 'read boom' } })
    await expect(getWorkspaceName('u')).rejects.toThrow('read boom')
  })

  it('upserts the workspace name for the user', async () => {
    const upsert = vi.fn()
    vi.mocked(getServiceSupabase).mockReturnValue({ from: vi.fn(() => ({ upsert })) } as never)
    upsert.mockResolvedValueOnce({ error: null })
    await setWorkspaceName('u', 'Acme')
    expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ user_id: 'u', name: 'Acme' }))
    upsert.mockResolvedValueOnce({ error: { message: 'write boom' } })
    await expect(setWorkspaceName('u', 'Acme')).rejects.toThrow('write boom')
  })
})

describe('brain rules', () => {
  const row = { id: 'r', project_key: 'p', title: 'T', body: 'B', author_user_id: 'u', created_at: 'c', updated_at: 'd' }
  const rule = { id: 'r', title: 'T', body: 'B', projectKey: 'p', authorUserId: 'u', createdAt: 'c', updatedAt: 'd' }
  // A query builder that records filters and resolves to the next queued result.
  function builder(...results: Array<{ data?: unknown; count?: number | null; error: { message: string } | null }>) {
    const calls: unknown[][] = []
    const query: Record<string, unknown> = {
      then: (resolve: (value: unknown) => unknown) => resolve(results.shift()),
    }
    for (const method of ['select', 'eq', 'neq', 'is', 'in', 'order', 'insert', 'update', 'upsert', 'delete']) query[method] = (...args: unknown[]) => { calls.push([method, ...args]); return query }
    for (const method of ['single', 'maybeSingle']) query[method] = async (...args: unknown[]) => { calls.push([method, ...args]); return results.shift() }
    return { query, calls }
  }

  it('lists rules applying to readable projects, narrowed to a project or a rule', async () => {
    const { query, calls } = builder({ data: [row], error: null }, { data: [], error: null }, { data: null, error: { message: 'rpc boom' } })
    const rpc = vi.fn(() => query)
    vi.mocked(getServiceSupabase).mockReturnValue({ rpc } as never)
    expect(await listBrainRulesFor('u', 'p')).toEqual([rule])
    expect(rpc).toHaveBeenCalledWith('brain_rules_for', { p_actor: 'u', p_project_key: 'p' })
    expect(calls.some(([method]) => method === 'eq')).toBe(false)
    expect(await listBrainRulesFor('u', null, 'r')).toEqual([])
    expect(calls).toContainEqual(['eq', 'id', 'r'])
    await expect(listBrainRulesFor('u', null)).rejects.toThrow('rpc boom')
  })

  it('lists the user\'s workspace rules then readable project rules, with their citation counts', async () => {
    const own = { ...row, id: 'w', project_key: null }
    const table = builder(
      { data: [own], error: null }, { data: [{ rule_id: 'w' }, { rule_id: 'w' }], error: null },
      { data: [own], error: null }, { error: { message: 'count boom' } },
      { data: null, error: { message: 'read boom' } },
    )
    // The member's project follows another owner's workspace rule 'x': listed, but not theirs.
    const rpc = builder({ data: [own, row, { ...row, id: 'x', project_key: null }], error: null }, { data: [], error: null }, { data: [], error: null })
    const from = vi.fn(() => table.query)
    vi.mocked(getServiceSupabase).mockReturnValue({ from, rpc: vi.fn(() => rpc.query) } as never)
    expect(await listRulesForUser('u')).toEqual([
      { ...rule, id: 'w', projectKey: null, mine: true, citations: 2 },
      { ...rule, mine: false, citations: 0 },
      { ...rule, id: 'x', projectKey: null, mine: false, citations: 0 },
    ])
    expect(table.calls).toEqual(expect.arrayContaining([['eq', 'owner_user_id', 'u'], ['is', 'project_key', null], ['in', 'rule_id', ['w', 'r', 'x']]]))
    expect(from).toHaveBeenCalledWith('next_step_rule_citations')
    await expect(listRulesForUser('u')).rejects.toThrow('count boom')
    await expect(listRulesForUser('u')).rejects.toThrow('read boom')
  })

  it('reads a rule\'s owner and project, or null', async () => {
    const { query } = builder({ data: { owner_user_id: 'o', project_key: null }, error: null }, { data: null, error: null }, { data: null, error: { message: 'boom' } })
    vi.mocked(getServiceSupabase).mockReturnValue({ from: vi.fn(() => query) } as never)
    expect(await getBrainRuleScope('r')).toEqual({ ownerUserId: 'o', projectKey: null })
    expect(await getBrainRuleScope('r')).toBeNull()
    await expect(getBrainRuleScope('r')).rejects.toThrow('boom')
  })

  it('creates workspace rules for the author and project rules for the project owner', async () => {
    const { query, calls } = builder(
      { data: row, error: null },
      { data: { user_id: 'owner' }, error: null }, { data: row, error: null },
      { data: null, error: { message: 'no owner' } },
      { data: null, error: { message: 'insert boom' } },
    )
    const from = vi.fn(() => query)
    vi.mocked(getServiceSupabase).mockReturnValue({ from } as never)
    expect(await createBrainRule('u', null, 'T', 'B')).toEqual(rule)
    expect(calls).toContainEqual(['insert', { owner_user_id: 'u', project_key: null, title: 'T', body: 'B', author_user_id: 'u' }])
    expect(await createBrainRule('u', 'p', 'T', 'B')).toEqual(rule)
    expect(calls).toContainEqual(['eq', 'is_owner', true])
    expect(calls).toContainEqual(['insert', { owner_user_id: 'owner', project_key: 'p', title: 'T', body: 'B', author_user_id: 'u' }])
    await expect(createBrainRule('u', 'p', 'T', 'B')).rejects.toThrow('no owner')
    await expect(createBrainRule('u', null, 'T', 'B')).rejects.toThrow('insert boom')
  })

  it('updates and deletes a rule by id', async () => {
    const { query, calls } = builder({ data: row, error: null }, { data: null, error: { message: 'update boom' } }, { error: null }, { error: { message: 'delete boom' } })
    vi.mocked(getServiceSupabase).mockReturnValue({ from: vi.fn(() => query) } as never)
    expect(await updateBrainRule('r', { title: 'T' })).toEqual(rule)
    expect(calls).toContainEqual(['update', expect.objectContaining({ title: 'T', updated_at: expect.any(String) })])
    await expect(updateBrainRule('r', {})).rejects.toThrow('update boom')
    await deleteBrainRule('r')
    expect(calls).toContainEqual(['eq', 'id', 'r'])
    await expect(deleteBrainRule('r')).rejects.toThrow('delete boom')
  })

  it('syncs and lists a project\'s next steps', async () => {
    const step = { id: 's', title: 'T', tag: '/', status: 'open', createdAt: 'c', comments: [], requesters: [], citations: [], conflict: null }
    const { query } = builder({ data: [step], error: null }, { data: null, error: { message: 'sync boom' } })
    const rpc = vi.fn(() => query)
    vi.mocked(getServiceSupabase).mockReturnValue({ rpc } as never)
    expect(await listNextSteps('p')).toEqual([step])
    expect(rpc).toHaveBeenCalledWith('sync_next_steps', { p_project: 'p' })
    await expect(listNextSteps('p')).rejects.toThrow('sync boom')
  })

  it('reads a step with its comments not yet completed, or null', async () => {
    const links = ['unassigned', 'claimed', 'ready_for_testing', 'done', null].map((status, n) => ({ comment_id: `c${n}`, comments: { implementation_status: status } }))
    const { query, calls } = builder({ data: { project_key: 'p', status: 'open', next_step_comments: links }, error: null }, { data: null, error: null }, { data: null, error: { message: 'read boom' } })
    vi.mocked(getServiceSupabase).mockReturnValue({ from: vi.fn(() => query) } as never)
    expect(await getNextStep('s')).toEqual({ projectKey: 'p', status: 'open', incompleteCommentIds: ['c0', 'c1', 'c4'] })
    expect(calls).toContainEqual(['eq', 'id', 's'])
    expect(await getNextStep('s')).toBeNull()
    await expect(getNextStep('s')).rejects.toThrow('read boom')
  })

  it('pauses a step that is not done and answers a paused one', async () => {
    const { query, calls } = builder(
      { data: { id: 's' }, error: null }, { data: null, error: null }, { error: { message: 'pause boom' } },
      { data: { id: 's' }, error: null }, { data: null, error: null }, { error: { message: 'answer boom' } },
    )
    vi.mocked(getServiceSupabase).mockReturnValue({ from: vi.fn(() => query) } as never)
    expect(await pauseNextStep('s', 'r', 'Q?')).toBe(true)
    expect(calls).toContainEqual(['update', expect.objectContaining({ status: 'paused', conflict_rule_id: 'r', conflict_question: 'Q?', conflict_decision: null })])
    expect(calls).toContainEqual(['neq', 'status', 'done'])
    expect(await pauseNextStep('s', 'r', 'Q?')).toBe(false)
    await expect(pauseNextStep('s', 'r', 'Q?')).rejects.toThrow('pause boom')
    expect(await answerNextStepConflict('s', 'keep_rule')).toBe(true)
    expect(calls).toContainEqual(['update', expect.objectContaining({ status: 'open', conflict_decision: 'keep_rule' })])
    expect(calls).toContainEqual(['eq', 'status', 'paused'])
    expect(await answerNextStepConflict('s', 'update_rule')).toBe(false)
    await expect(answerNextStepConflict('s', 'keep_rule')).rejects.toThrow('answer boom')
  })

  it('records rule citations once per step and rule', async () => {
    const { query, calls } = builder({ error: null }, { error: { message: 'cite boom' } })
    const from = vi.fn(() => query)
    vi.mocked(getServiceSupabase).mockReturnValue({ from } as never)
    await citeNextStepRules('s', [], 'a')
    expect(from).not.toHaveBeenCalled()
    await citeNextStepRules('s', ['r'], 'a')
    expect(calls).toContainEqual(['upsert', [{ next_step_id: 's', rule_id: 'r', agent_id: 'a' }], { onConflict: 'next_step_id,rule_id', ignoreDuplicates: true }])
    await expect(citeNextStepRules('s', ['r'], 'a')).rejects.toThrow('cite boom')
  })
})
