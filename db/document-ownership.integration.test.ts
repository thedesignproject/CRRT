// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import postgres from 'postgres'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { executeDocument } from '../api/_lib/documents.js'
import { changeProjectMemberRole, deleteOwnedProject, removeProjectMember } from '../api/_lib/store.js'
import { DASHBOARD_SCOPE, McpError } from '../server/mcp/auth.js'
import { documentTools } from '../server/mcp/documents.js'
import { assertLocalMcpTargets } from '../server/mcp/local-test-targets'
import { documentOwnershipSql, documentsLeavingProjectsSql } from './schema'

it('ships the document ownership rules from the schema source', () => {
  expect(readFileSync('db/migrations/0065_document_ownership.sql', 'utf8').trim()).toBe(documentOwnershipSql.trim())
  expect(readFileSync('db/migrations/0066_documents_leaving_projects.sql', 'utf8').trim()).toBe(documentsLeavingProjectsSql.trim())
})

const local = process.env.MCP_TEST_LOCAL === '1'
describe.skipIf(!local)('document ownership on local Supabase', () => {
  if (local) assertLocalMcpTargets(process.env)
  const sql = postgres(process.env.DATABASE_URL || 'postgres://localhost/unused', { max: 8 })
  const users: string[] = [], projects: string[] = []
  type Person = { userId: string; email: string }
  type Mode = 'private' | 'project' | 'link' | 'password' | 'personal'
  const modes: Mode[] = ['private', 'project', 'link', 'password', 'personal']
  const password = 'made-up password'

  async function person(): Promise<Person> {
    const userId = randomUUID(), email = `${userId}@ownership.test`
    users.push(userId)
    await sql`insert into auth.users(id,email,email_confirmed_at) values(${userId},${email},now())`
    return { userId, email }
  }
  async function project(people: [Person, string][]) {
    // Punctuation checks the quoting in list filters.
    const key = `own,"${randomUUID()}"`
    projects.push(key)
    await sql`insert into projects(public_key,slug,name) values(${key},${key},'Ownership')`
    for (const [who, role] of people) await join(key, who, role)
    return key
  }
  const join = (key: string, who: Person, role: string) => sql`insert into project_members(project_key,user_id,role,is_owner)
    values(${key},${who.userId},${role === 'owner' ? 'admin' : role},${role === 'owner'})`
  const setRole = (projectKey: string, actor: Person, target: Person, role: 'admin' | 'member' | 'guest') =>
    changeProjectMemberRole({ projectKey, actorUserId: actor.userId, targetUserId: target.userId, role })
  const act = (who: Person, action: string, id: string, fields: object = {}) => executeDocument({ action, id, key: randomUUID(), ...fields }, who)
  const row = async (id: string) => (await sql`select * from documents where id=${id}`)[0]
  const change = async (who: Person, action: string, id: string, fields: object = {}) =>
    act(who, action, id, { expectedVersion: (await row(id)).version, ...(['save', 'restore'].includes(action) ? {} : { userRequested: true }), ...fields })

  /** A document with a published revision, a different draft, an invited reader and one comment. */
  async function document(creator: Person, projectId: string | null, mode: Mode, invited: Person) {
    const id = randomUUID()
    await act(creator, 'create', id, { projectId, title: mode, body: 'Published' })
    await change(creator, 'publish', id, { summary: 'First' })
    await change(creator, 'invite', id, { email: invited.email })
    await act(invited, 'comment', id, { revision: 1, author: 'Reader', body: 'Note' })
    await change(creator, 'save', id, { title: mode, body: 'Draft' })
    if (!['private', 'personal'].includes(mode)) await change(creator, 'sharing', id, { accessMode: mode, ...(mode === 'password' ? { password } : {}) })
    return id
  }
  async function fixture() {
    const [owner, admin, member, guest, creator, invited, outsider] = await Promise.all(Array.from({ length: 7 }, person))
    const key = await project([[owner, 'owner'], [admin, 'admin'], [member, 'member'], [guest, 'guest'], [creator, 'member']])
    const docs = {} as Record<Mode, string>
    for (const mode of modes) docs[mode] = await document(creator, mode === 'personal' ? null : key, mode, invited)
    return { key, docs, people: { owner, admin, member, guest, creator, invited, outsider } }
  }

  // A stale version or unknown id gets past the access check and then fails, so nothing changes.
  const stale = { expectedVersion: 999 }, unknown = { feedbackId: randomUUID(), feedbackVersion: 1 }
  const actions: Record<string, object> = {
    save: { ...stale, title: 'No', body: '' }, restore: { ...stale, revision: 1 }, publish: { ...stale, summary: 'No', userRequested: true },
    sharing: { ...stale, accessMode: 'link', userRequested: true }, assign: { ...stale, projectId: null, userRequested: true },
    invite: { ...stale, email: 'x@ownership.test', userRequested: true }, archive: { ...stale, archived: true, userRequested: true },
    delete: { ...stale, userRequested: true }, comment: { revision: 99, author: 'No', body: 'No' },
    review: { ...unknown, reviewStatus: 'accepted', userRequested: true }, progress: { ...unknown, agentId: 'agent', operation: 'claim', summary: 'No' },
  }
  const passed = ['version_conflict', 'revision_not_found', 'feedback_not_found']
  const refused = ['forbidden', 'document_not_found', 'password_required']
  const allowed = async (run: () => PromiseLike<unknown>) => {
    const message = await run().then(() => 'changed', (error: Error) => error.message)
    expect([...passed, ...refused]).toContain(message)
    return passed.includes(message)
  }
  const writes = ['save', 'restore', 'comment', 'review', 'progress']
  const levels = {
    control: { body: 'Draft', actions: Object.keys(actions), history: true, author: 'full', canManage: true },
    member: { body: 'Draft', actions: Object.keys(actions).filter((name) => writes.includes(name)), history: true, author: 'full', canManage: false },
    reader: { body: 'Published', actions: ['comment'], history: false, author: 'masked', canManage: false },
    guest: { body: 'Published', actions: [], history: false, author: 'masked', canManage: false },
    none: { body: null, actions: [], history: false, author: null, canManage: false },
  }
  async function access(who: Person, id: string) {
    const names = await Promise.all(Object.entries(actions).map(async ([action, fields]) => {
      const api = await allowed(() => act(who, action, id, fields))
      const database = await allowed(() => sql`select document_command(${who.userId}::uuid,${id}::uuid,${action},${sql.json(fields as never)},${randomUUID()},'probe')`)
      expect({ action, database }).toEqual({ action, database: api })
      return api ? [action] : []
    }))
    const read = await executeDocument({ action: 'read', id }, who).catch(() => null)
    const history = await executeDocument({ action: 'history', id }, who).catch(() => null)
    const author = read?.feedback?.[0]?.author
    return { body: read?.document?.body ?? null, actions: names.flat(), history: Boolean(history), author: author ? (author.includes('@') ? 'full' : 'masked') : null, canManage: Boolean(read?.document?.canManage) }
  }
  type Level = keyof typeof levels
  type Fixture = Awaited<ReturnType<typeof fixture>>
  /** Checks each person's access, in the order of `modes`, and that lists show exactly those documents. */
  async function expectAccess({ key, docs, people }: Fixture, expected: Record<string, Level[]>) {
    for (const [name, wanted] of Object.entries(expected)) {
      const who = people[name as keyof Fixture['people']]
      for (const [index, mode] of modes.entries()) expect({ name, mode, ...(await access(who, docs[mode])) }).toEqual({ name, mode, ...levels[wanted[index]] })
      const listed = async (fields: object) => (await executeDocument({ action: 'list', ...fields }, who)).documents!.map((d) => d.title).sort()
      const visible = modes.filter((_, index) => wanted[index] !== 'none')
      expect({ name, all: await listed({ scope: 'all' }) }).toEqual({ name, all: [...visible].sort() })
      expect({ name, mine: await listed({ scope: 'mine' }) }).toEqual({ name, mine: name === 'creator' ? [...visible].sort() : [] })
      const inProject = await listed({ projectId: key }).catch((error: Error) => error.message)
      const [joined] = await sql`select 1 from project_members where project_key=${key} and user_id=${who.userId}`
      expect({ name, inProject }).toEqual({ name, inProject: joined ? visible.filter((mode) => mode !== 'personal').sort() : 'forbidden' })
    }
  }
  const others: Record<string, Level[]> = {
    member: ['none', 'member', 'none', 'none', 'none'],
    guest: ['none', 'guest', 'none', 'none', 'none'],
    invited: ['reader', 'none', 'none', 'none', 'reader'],
    outsider: ['none', 'none', 'none', 'none', 'none'],
  }
  const whileCreatorIsActive: Record<string, Level[]> = {
    creator: ['control', 'control', 'control', 'control', 'control'],
    owner: ['none', 'control', 'none', 'none', 'none'],
    admin: ['none', 'control', 'none', 'none', 'none'],
    ...others,
  }
  const afterCreatorLeaves: Record<string, Level[]> = {
    creator: ['none', 'none', 'none', 'none', 'control'],
    owner: ['control', 'control', 'control', 'control', 'none'],
    admin: ['control', 'control', 'control', 'control', 'none'],
    ...others,
  }
  const contents = (docs: Record<Mode, string>) => sql`select d.*,
    (select jsonb_agg(r order by r.number) from document_revisions r where r.document_id=d.id) as revisions,
    (select jsonb_agg(f order by f.id) from document_feedback f where f.document_id=d.id) as feedback
    from documents d where d.id=any(${Object.values(docs)}) order by d.id`

  afterAll(async () => {
    try {
      await sql`delete from documents where created_by=any(${users})`
      await sql`delete from document_operations where actor_id=any(${users})`
      await sql`delete from projects where public_key=any(${projects})`
      await sql`delete from auth.users where id=any(${users})`
    } finally {
      await sql.end()
    }
  })

  it('gives project admins control only while the creator cannot write in the project', { timeout: 120_000 }, async () => {
    const input = await fixture(), { key, docs, people: { owner, creator } } = input
    const before = await contents(docs)
    await expectAccess(input, whileCreatorIsActive)

    expect(await setRole(key, owner, creator, 'guest')).toBeTruthy()
    await expectAccess(input, { ...afterCreatorLeaves, creator: ['none', 'guest', 'none', 'none', 'control'] })

    await setRole(key, owner, creator, 'member')
    await expectAccess(input, { creator: whileCreatorIsActive.creator, owner: whileCreatorIsActive.owner })

    expect(await removeProjectMember(key, owner.userId, creator.userId)).toBe(true)
    await expectAccess(input, afterCreatorLeaves)

    await join(key, creator, 'member')
    await expectAccess(input, whileCreatorIsActive)
    // Roles alone decide: no document, revision or comment was rewritten.
    expect(await contents(docs)).toEqual(before)
  })

  it('treats a creator who left like anyone else with a public or password link', async () => {
    const { key, docs, people: { owner, creator } } = await fixture()
    await setRole(key, owner, creator, 'admin')
    // An admin can remove themselves, which is how someone leaves.
    expect(await removeProjectMember(key, creator.userId, creator.userId)).toBe(true)
    for (const mode of ['link', 'password'] as const) {
      const { share_key: shareKey } = await row(docs[mode])
      if (mode === 'password') await expect(executeDocument({ action: 'read', id: docs[mode], shareKey }, creator)).rejects.toThrow('password_required')
      const accessToken = mode === 'password' ? (await executeDocument({ action: 'unlock', shareKey, password }, creator)).accessToken : undefined
      const read = await executeDocument({ action: 'read', id: docs[mode], shareKey, accessToken }, creator)
      expect(read.document).toMatchObject({ body: 'Published', shareKey: '', canEdit: false, canPublish: false, canManage: false, canComment: true })
      expect(read.feedback![0].author).not.toContain('@')
      expect(read.invites).toEqual([])
      expect((await act(creator, 'comment', docs[mode], { shareKey, accessToken, revision: 1, author: 'Reader', body: 'Hello' })).feedbackId).toBeTruthy()
      await expect(act(creator, 'save', docs[mode], { expectedVersion: 5, title: 'No', body: 'No' })).rejects.toMatchObject({ status: 403 })
    }
    const { share_key: shareKey } = await row(docs.private)
    await expect(executeDocument({ action: 'read', id: docs.private, shareKey }, creator)).rejects.toMatchObject({ status: 403 })
  })

  it('lets admins manage a document whose creator left and keeps who created it', async () => {
    const { key, docs, people: { owner, admin, creator } } = await fixture(), id = docs.private
    await removeProjectMember(key, owner.userId, creator.userId)
    await change(admin, 'save', id, { title: 'Kept', body: 'By an admin' })
    await change(admin, 'publish', id, { summary: 'Second' })
    await change(owner, 'sharing', id, { accessMode: 'project' })
    await change(owner, 'archive', id, { archived: true })
    await change(owner, 'archive', id, { archived: false })
    expect(await row(id)).toMatchObject({ title: 'Kept', published_revision: 2, access_mode: 'project', created_by: creator.userId })
    expect((await executeDocument({ action: 'history', id }, admin)).revisions!.map((r) => r.actor_id)).toEqual([admin.userId, creator.userId])

    const deletion = { expectedVersion: (await row(id)).version }, key2 = randomUUID()
    const command = (who: Person) => sql`select document_command(${who.userId}::uuid,${id}::uuid,'delete',${sql.json(deletion)},${key2},'delete') as result`
    const [first] = await command(owner)
    expect((await command(owner))[0]).toEqual(first)
    await expect(command(creator)).rejects.toThrow('forbidden')
  })

  it('answers a repeated delete the same through the API and the database', async () => {
    const { key, docs, people: { owner, creator } } = await fixture(), id = docs.private
    const input = { action: 'delete', id, key: randomUUID(), expectedVersion: (await row(id)).version, userRequested: true }
    const receipt = await executeDocument(input, creator)
    expect(await executeDocument(input, creator)).toEqual(receipt)
    await expect(executeDocument({ ...input, expectedVersion: 99 }, creator)).rejects.toMatchObject({ status: 409, message: 'idempotency_conflict' })

    await removeProjectMember(key, owner.userId, creator.userId)
    await expect(executeDocument(input, creator)).rejects.toMatchObject({ status: 403 })
    await expect(sql`select document_command(${creator.userId}::uuid,${id}::uuid,'delete',${sql.json(input)},${input.key},'any')`).rejects.toThrow('forbidden')
    await expect(executeDocument({ ...input, key: randomUUID() }, creator)).rejects.toMatchObject({ status: 404 })
    await join(key, creator, 'member')
    expect(await executeDocument(input, creator)).toEqual(receipt)
  })

  /** Saves documents directly, for tests that need many. Later ones sort first. */
  const insertDocuments = (rows: { creator: Person; project: string | null; title: string; mode?: string; published?: boolean; archived?: boolean; invited?: Person }[]) => sql.begin(async (tx) => {
    const base = Date.now()
    const saved = rows.map((r, index) => ({ id: randomUUID(), project_id: r.project, access_mode: r.mode ?? 'private', title: r.title, body: 'Draft', created_by: r.creator.userId,
      published_revision: r.published ? 1 : null, archived: Boolean(r.archived), sharing: (r.mode ?? 'private') !== 'private', password_hash: r.mode === 'password' ? 'made:up' : null, updated_at: new Date(base + index) }))
    await tx`insert into documents ${tx(saved)}`
    const revisions = saved.filter((d) => d.published_revision).map((d) => ({ document_id: d.id, number: 1, title: `Published ${d.title}`, body: 'Published', summary: 'First', actor_id: d.created_by }))
    if (revisions.length) await tx`insert into document_revisions ${tx(revisions)}`
    const invites = saved.flatMap((d, index) => rows[index].invited ? [{ document_id: d.id, email: rows[index].invited!.email }] : [])
    if (invites.length) await tx`insert into document_invites ${tx(invites)}`
    return saved.map((d) => d.id)
  })
  const list = async (who: Person, fields: object) => {
    const pages: { titles: string[]; nextOffset: number | null }[] = []
    const documents: NonNullable<Awaited<ReturnType<typeof executeDocument>>['documents']> = []
    let offset: number | null = 0
    while (offset !== null) {
      const page = await executeDocument({ action: 'list', offset, ...fields }, who)
      documents.push(...page.documents!)
      pages.push({ titles: page.documents!.map((d) => d.title), nextOffset: page.nextOffset! })
      offset = page.nextOffset!
    }
    return { documents, pages }
  }

  it.each([49, 50])('gives no sign of %i hidden drafts in a list', async (count) => {
    const [owner, member] = await Promise.all([person(), person()])
    const key = await project([[owner, 'owner'], [member, 'member']])
    const hidden = Array.from({ length: count }, (_, index) => ({ creator: member, project: key, title: `Hidden ${index}` }))
    await insertDocuments(hidden)
    for (const fields of [{ projectId: key }, { projectId: key, scope: 'all' }, { scope: 'all' }]) expect((await list(owner, fields)).pages).toEqual([{ titles: [], nextOffset: null }])

    const [visible] = await insertDocuments([{ creator: member, project: key, title: 'Shared', mode: 'project' }])
    await sql`update documents set updated_at='2020-01-01' where id=${visible}`
    for (const fields of [{ projectId: key }, { scope: 'all' }]) expect((await list(owner, fields)).pages).toEqual([{ titles: ['Shared'], nextOffset: null }])
  })

  it('pages through visible documents in order when hidden ones lie between them', async () => {
    const [owner, member] = await Promise.all([person(), person()])
    const key = await project([[owner, 'owner'], [member, 'member']])
    await insertDocuments(Array.from({ length: 240 }, (_, index) => ({ creator: member, project: key, title: `${index}`, mode: index % 2 ? 'private' : 'project' })))
    const visible = Array.from({ length: 120 }, (_, index) => `${238 - 2 * index}`)
    for (const fields of [{ projectId: key }, { scope: 'all' }]) {
      const { pages } = await list(owner, fields)
      expect(pages.map((page) => page.nextOffset)).toEqual([50, 100, null])
      expect(pages.flatMap((page) => page.titles)).toEqual(visible)
    }
  })

  it('lists documents from any number of former creators', async () => {
    const owner = await person(), key = await project([[owner, 'owner']])
    const creators = Array.from({ length: 1200 }, () => ({ userId: randomUUID(), email: `${randomUUID()}@ownership.test` }))
    users.push(...creators.map((who) => who.userId))
    await sql`insert into auth.users ${sql(creators.map((who) => ({ id: who.userId, email: who.email })))}`
    await insertDocuments(creators.map((creator, index) => ({ creator, project: key, title: `${index}` })))
    for (const fields of [{ projectId: key }, { scope: 'all' }]) {
      const { documents } = await list(owner, fields)
      expect(documents.map((d) => d.title)).toEqual(creators.map((_, index) => `${1199 - index}`))
      expect(documents.every((d) => d.canManage)).toBe(true)
    }
  })

  it('lists every published private document someone is invited to, across pages', async () => {
    const [creator, invited, other] = await Promise.all([person(), person(), person()])
    const key = await project([[creator, 'owner'], [invited, 'member']])
    await sql`update auth.users set email=upper(email) where id=${invited.userId}`
    const rows = Array.from({ length: 210 }, (_, index) => ({ creator, project: index % 2 ? key : null, title: `${index}`, published: true, invited }))
    await insertDocuments(rows.map((r, index) => [r, { ...r, published: false }, { ...r, archived: true }, { ...r, invited: other }, { ...r, mode: 'link' }, r, r][index % 7]))
    const expected = rows.flatMap((r, index) => [0, 5, 6].includes(index % 7) ? [`Published ${r.title}`] : []).reverse()
    for (const fields of [{}, { scope: 'all' }]) {
      const { documents, pages } = await list(invited, fields)
      expect(pages.map((page) => page.nextOffset)).toEqual([50, null])
      expect(documents.map((d) => d.title)).toEqual(expected)
      expect(documents.every((d) => d.canComment && !d.canEdit && d.shareKey === '')).toBe(true)
    }
    expect((await list(invited, { projectId: key })).documents.map((d) => d.title)).toEqual(expected.filter((title) => Number(title.split(' ')[1]) % 2))
    expect((await list(invited, { scope: 'mine' })).documents).toEqual([])
  })

  it('lists exactly what the rule for single documents allows, in every combination', { timeout: 60_000 }, async () => {
    const people = await Promise.all(Array.from({ length: 9 }, person))
    const [owner, admin, member, guest, adminCreator, memberCreator, guestCreator, goneCreator, outsider] = people
    const roles: [Person, string][] = [[admin, 'admin'], [member, 'member'], [guest, 'guest'], [adminCreator, 'admin'], [memberCreator, 'member'], [guestCreator, 'guest']]
    const key = await project([[owner, 'owner'], ...roles]), elsewhere = await project([[goneCreator, 'owner'], [admin, 'guest']])
    const ids = await insertDocuments([key, elsewhere, null].flatMap((projectId) => [adminCreator, memberCreator, guestCreator, goneCreator].flatMap((creator) =>
      ['private', 'project', 'link', 'password'].filter((mode) => projectId || mode !== 'project').flatMap((mode) => [true, false].flatMap((published) => [true, false].map((archived, index) =>
        ({ creator, project: projectId, title: `${mode} ${published} ${archived}`, mode, published, archived, invited: [outsider, guest, member, goneCreator][(index + Number(published) * 2) % 4] })))))))
    const created = await sql`select id,created_by,project_id from documents where id=any(${ids}) order by updated_at desc,id`
    const invited = await sql`select document_id as id,email from document_invites where document_id=any(${ids})`
    for (const who of people) {
      const visible = async (d: postgres.Row) => {
        const read = await executeDocument({ action: 'read', id: d.id }, who).catch((error) => { expect([403, 404]).toContain(error.status); return null })
        return read ? [{ ...d, view: { ...read.document!, body: '' } } as postgres.Row] : []
      }
      const single: postgres.Row[] = []
      // Small groups, so a local relay is not flooded with connections.
      for (let start = 0; start < created.length; start += 16) single.push(...(await Promise.all(created.slice(start, start + 16).map(visible))).flat())
      const views = (rows: typeof single) => rows.map((d) => d.view)
      const personal = (id: string, creator: string) => creator === who.userId || invited.some((invite) => invite.id === id && invite.email === who.email)
      expect((await list(who, { scope: 'all' })).documents).toEqual(views(single))
      expect((await list(who, { scope: 'mine' })).documents).toEqual(views(single.filter((d) => d.created_by === who.userId)))
      expect((await list(who, {})).documents).toEqual(views(single.filter((d) => personal(d.id, d.created_by))))
      if (who !== goneCreator && who !== outsider) {
        expect((await list(who, { projectId: key })).documents).toEqual(views(single.filter((d) => d.project_id === key)))
        expect((await list(who, { projectId: key, scope: 'mine' })).documents).toEqual(views(single.filter((d) => d.project_id === key && d.created_by === who.userId)))
      }
    }
  })

  it('does not let an admin of another project claim a document by naming that project', async () => {
    const { docs, people: { creator, outsider } } = await fixture()
    const elsewhere = await project([[outsider, 'owner']])
    for (const [id, refusal] of [[docs.personal, 'forbidden'], [docs.private, 'project_admin_required']]) {
      const input = { projectId: elsewhere, userRequested: true, expectedVersion: (await row(id)).version }
      await expect(act(outsider, 'assign', id, input)).rejects.toThrow('forbidden')
      await expect(sql`select document_command(${outsider.userId}::uuid,${id}::uuid,'assign',${sql.json(input)},${randomUUID()},'claim')`).rejects.toThrow('forbidden')
      await expect(act(creator, 'assign', id, input)).rejects.toThrow(refusal)
    }
  })

  it('removes only the removed person\'s document invites in that project', async () => {
    const { key, docs, people: { owner, admin, member, creator, invited } } = await fixture()
    const elsewhere = await project([[creator, 'owner'], [member, 'member']])
    const outside = await document(creator, elsewhere, 'private', member)
    for (const mode of modes) await change(creator, 'invite', docs[mode], { email: member.email })
    await sql`update auth.users set email=upper(email) where id=${member.userId}`
    const invites = async () => (await sql`select document_id as id from document_invites where email=${member.email}`).map((r) => r.id).sort()
    expect(await invites()).toHaveLength(6)
    expect((await executeDocument({ action: 'read', id: docs.private }, member)).document!.body).toBe('Published')

    await expect(removeProjectMember(key, member.userId, member.userId)).rejects.toThrow('forbidden')
    expect(await invites()).toHaveLength(6)
    expect(await removeProjectMember(key, admin.userId, member.userId)).toBe(true)

    expect(await invites()).toEqual([docs.personal, outside].sort())
    expect(await sql`select 1 from document_invites where email=${invited.email} and document_id=any(${Object.values(docs)})`).toHaveLength(5)
    await expect(executeDocument({ action: 'read', id: docs.private }, member)).rejects.toMatchObject({ status: 403 })
    await expect(act(member, 'comment', docs.private, { revision: 1, author: 'No', body: 'No' })).rejects.toMatchObject({ status: 403 })

    await change(creator, 'invite', docs.private, { email: member.email })
    expect((await executeDocument({ action: 'read', id: docs.private }, member)).document).toMatchObject({ body: 'Published', canComment: true })
    expect(await removeProjectMember(key, owner.userId, member.userId)).toBe(false)
    expect(await invites()).toHaveLength(3)
  })

  // Commits `first` only once `second`, on its own connection, is waiting for it.
  async function overlap(first: (db: postgres.ISql) => PromiseLike<unknown>, second: (db: postgres.ISql) => PromiseLike<unknown>) {
    const connection = await sql.reserve()
    try {
      const [{ pid }] = await connection`select pg_backend_pid() as pid`
      const { result } = await sql.begin(async (tx) => {
        await first(tx)
        const result = Promise.allSettled([second(connection)])
        await vi.waitFor(async () => {
          const [{ waiting }] = await tx`select pg_backend_pid() = any(pg_blocking_pids(${pid})) as waiting`
          expect(waiting).toBe(true)
        })
        return { result }
      })
      return (await result)[0]
    } finally {
      connection.release()
    }
  }
  const command = (who: Person, id: string, action: string, input: object) => (db: postgres.ISql) =>
    db`select document_command(${who.userId}::uuid,${id}::uuid,${action},${sql.json(input as never)},${randomUUID()},'overlap') as result`
  const remove = (key: string, owner: Person, who: Person) => (db: postgres.ISql) =>
    db`select remove_project_member(${key},${owner.userId},${who.userId}) as status`
  const refusal = { status: 'rejected', reason: { message: 'forbidden' } }

  const demote = (key: string, owner: Person, who: Person) => (db: postgres.ISql) =>
    db`select change_project_member_role(${key},${owner.userId},${who.userId},'guest')->>'status' as status`

  describe.each([['removal', remove, 'removed'], ['demotion', demote, 'updated']] as const)('%s', (_name, end, status) => it.each([
    ['save', { title: 'Saved', body: 'Saved' }], ['publish', { summary: 'Published' }], ['sharing', { accessMode: 'link' }],
    ['invite', { email: 'late@ownership.test' }], ['archive', { archived: true }], ['delete', {}], ['assign', { projectId: null }],
  ])('is ordered with an overlapping %s', async (action, fields) => {
    const [owner, creator, invited] = await Promise.all([person(), person(), person()])
    const role = action === 'assign' ? 'admin' : 'member', key = await project([[owner, 'owner'], [creator, role]])
    for (const endFirst of [true, false]) {
      await sql`insert into project_members(project_key,user_id,role) values(${key},${creator.userId},${role}) on conflict(project_key,user_id) do update set role=${role}`
      const id = await document(creator, key, 'private', invited), before = await row(id)
      const work = command(creator, id, action, { expectedVersion: before.version, ...fields })
      if (endFirst) {
        expect(await overlap(end(key, owner, creator), work)).toMatchObject(refusal)
        expect(await row(id)).toEqual(before)
      } else {
        expect(await overlap(work, end(key, owner, creator))).toMatchObject({ status: 'fulfilled', value: [{ status }] })
        expect(await row(id)).not.toEqual(before)
        if (action === 'save') await expect(sql.begin(command(creator, id, 'save', { expectedVersion: 1, title: 'No', body: 'No' }))).rejects.toThrow('forbidden')
      }
    }
  }))

  it('applies the rules of the project a document ends up in when a move and a removal overlap', async () => {
    const [ownerA, ownerB, creator, invited] = await Promise.all([person(), person(), person(), person()])
    const a = await project([[ownerA, 'owner'], [creator, 'admin']]), b = await project([[ownerB, 'owner'], [creator, 'member']])
    const back = (key: string) => sql`insert into project_members(project_key,user_id,role) values(${key},${creator.userId},${key === a ? 'admin' : 'member'}) on conflict do nothing`
    const control = async (id: string) => {
      const names: string[] = []
      for (const [name, who] of Object.entries({ ownerA, ownerB, creator })) if ((await access(who, id)).canManage) names.push(name)
      return names
    }
    for (const [from, owner, moveFirst, project, controlledBy] of [
      [a, ownerA, true, b, 'creator'], [a, ownerA, false, a, 'ownerA'], [b, ownerB, true, b, 'ownerB'], [b, ownerB, false, a, 'creator'],
    ] as const) {
      await back(a); await back(b)
      const id = await document(creator, a, 'private', invited)
      const move = command(creator, id, 'assign', { expectedVersion: (await row(id)).version, projectId: b })
      const removal = remove(from, owner, creator)
      const outcome = moveFirst ? await overlap(move, removal) : await overlap(removal, move)
      expect(outcome).toMatchObject(moveFirst ? { status: 'fulfilled', value: [{ status: 'removed' }] } : refusal)
      expect(await row(id)).toMatchObject({ project_id: project, created_by: creator.userId })
      expect(await control(id)).toEqual([controlledBy])
    }
  })

  it('deletes an invite saved while the removal waited', async () => {
    const { key, docs, people: { owner, member, creator } } = await fixture()
    const invite = command(creator, docs.private, 'invite', { expectedVersion: (await row(docs.private)).version, email: member.email })
    expect(await overlap(invite, remove(key, owner, member))).toMatchObject({ status: 'fulfilled', value: [{ status: 'removed' }] })
    expect(await sql`select 1 from document_invites where document_id=${docs.private} and email=${member.email}`).toEqual([])
  })

  it('finishes many overlapping moves, edits, invites and removals without a deadlock', { timeout: 60_000 }, async () => {
    const [owner, creator, invited] = await Promise.all([person(), person(), person()])
    const [a, b] = [await project([[owner, 'owner'], [creator, 'admin']]), await project([[owner, 'owner'], [creator, 'admin']])]
    const first = await document(creator, a, 'project', invited), second = await document(creator, b, 'private', invited)
    const messages = new Set<string>()
    for (let round = 0; round < 25; round++) {
      const versions = { [first]: (await row(first)).version, [second]: (await row(second)).version }
      const work = [
        remove(a, owner, creator), remove(b, owner, creator),
        ...[first, second].flatMap((id) => [creator, owner].flatMap((who) => [
          command(who, id, 'assign', { expectedVersion: versions[id], projectId: round % 2 ? a : b }),
          command(who, id, 'save', { expectedVersion: versions[id], title: 'T', body: `${round}` }),
          command(who, id, 'invite', { expectedVersion: versions[id], email: creator.email }),
        ])),
      ]
      for (const outcome of await Promise.allSettled(work.map((run) => run(sql)))) if (outcome.status === 'rejected') messages.add(outcome.reason.message)
      for (const key of [a, b]) await sql`insert into project_members(project_key,user_id,role) values(${key},${creator.userId},'admin') on conflict do nothing`
    }
    expect([...messages].filter((message) => !['forbidden', 'version_conflict'].includes(message))).toEqual([])
  })

  describe('moving a document out of a project', () => {
    type Move = (who: Person, id: string, projectId: string | null, key?: string) => Promise<unknown>
    const input = async (id: string, projectId: string | null) => ({ expectedVersion: (await row(id)).version, projectId, userRequested: true })
    const paths: Record<string, Move> = {
      database: async (who, id, projectId) => sql`select document_command(${who.userId}::uuid,${id}::uuid,'assign',${sql.json(await input(id, projectId))},${randomUUID()},'move')`,
      API: async (who, id, projectId) => act(who, 'assign', id, await input(id, projectId)),
      MCP: async (who, id, projectId) => documentTools.find((tool) => tool.name === 'assign_document_project')!
        .run({ id, key: randomUUID(), ...(await input(id, projectId)) }, { user_id: who.userId, email: who.email, connection_id: randomUUID(), scope: DASHBOARD_SCOPE } as never),
    }
    const outcome = (move: Promise<unknown>) => move.then(() => 'moved', (error: Error) => {
      if (error instanceof McpError && error.code !== 'forbidden') expect(error.code).toMatch(/^\w+: .+\.$/)
      return error.message.split(':')[0]
    })
    const [out, stay, no] = ['project_admin_required', 'document_needs_project', 'forbidden']

    it.each(Object.keys(paths))('follows the roles in the project it leaves: %s', { timeout: 60_000 }, async (path) => {
      const [owner, admin, memberCreator, adminCreator, removed, demoted, rejoined] = await Promise.all(Array.from({ length: 7 }, person))
      const everyone: [Person, string][] = [[admin, 'admin'], [memberCreator, 'member'], [adminCreator, 'admin'], [demoted, 'guest']]
      const key = await project([[owner, 'owner'], ...everyone, [removed, 'member'], [rejoined, 'member']])
      // Everyone may put documents here, so only the project being left can refuse.
      const target = await project([[owner, 'owner'], ...[admin, memberCreator, adminCreator, removed, demoted, rejoined].map((who): [Person, string] => [who, 'member'])])
      for (const who of [removed, rejoined]) expect(await removeProjectMember(key, owner.userId, who.userId)).toBe(true)
      await join(key, rejoined, 'member')

      const cases: [string, Person, Person, string, [string, string, string]][] = [
        ['creator who is a member', memberCreator, memberCreator, 'private', ['moved', out, out]],
        ['creator who is a member, project-only', memberCreator, memberCreator, 'project', ['moved', out, out]],
        ['creator who is an admin', adminCreator, adminCreator, 'private', ['moved', 'moved', 'moved']],
        ['creator who rejoined as a member', rejoined, rejoined, 'private', ['moved', out, out]],
        ['removed creator', removed, removed, 'private', [no, no, no]],
        ['creator who is now a guest', demoted, demoted, 'private', [no, no, no]],
        ...[owner, admin].flatMap((who): typeof cases => [
          ['admin, private, active creator', who, memberCreator, 'private', [no, no, no]],
          ['admin, link, active creator', who, memberCreator, 'link', [no, no, no]],
          ['admin, private, rejoined creator', who, rejoined, 'private', [no, no, no]],
          ['admin, project-only, active creator', who, memberCreator, 'project', ['moved', 'moved', 'moved']],
          ['admin, removed creator', who, removed, 'private', ['moved', 'moved', stay]],
          ['admin, project-only, removed creator', who, removed, 'project', ['moved', 'moved', stay]],
          ['admin, creator now a guest', who, demoted, 'private', ['moved', 'moved', stay]],
        ]),
      ]
      for (const [name, who, creator, mode, expected] of cases) for (const [index, projectId] of [key, target, null].entries()) {
        const [id] = await insertDocuments([{ creator, project: key, title: name, mode, published: true }]), before = await row(id)
        expect({ name, projectId, result: await outcome(paths[path](who, id, projectId)) }).toEqual({ name, projectId, result: expected[index] })
        if (expected[index] === 'moved') expect((await row(id)).project_id).toBe(projectId)
        else expect(await row(id)).toEqual(before)
      }

      // Putting a document into a project works as before, and can't be undone by a member.
      const [personal] = await insertDocuments([{ creator: memberCreator, project: null, title: 'Personal' }])
      expect(await outcome(paths[path](memberCreator, personal, null))).toBe('moved')
      expect(await outcome(paths[path](owner, personal, key))).toBe(no)
      expect(await outcome(paths[path](memberCreator, personal, key))).toBe('moved')
      expect(await outcome(paths[path](memberCreator, personal, null))).toBe(out)
    })

    it('never lets an admin open a private document of an active creator, before or after trying to move it', async () => {
      const { key, docs, people: { owner, admin } } = await fixture(), elsewhere = await project([[owner, 'owner'], [admin, 'admin']])
      for (const who of [owner, admin]) for (const projectId of [key, elsewhere, null]) {
        await expect(change(who, 'assign', docs.private, { projectId })).rejects.toMatchObject({ status: 403, message: 'forbidden' })
        await expect(executeDocument({ action: 'read', id: docs.private }, who)).rejects.toMatchObject({ status: 403 })
      }
    })

    it('tells whoever manages a document when its creator left', async () => {
      const { key, docs, people: { owner, creator, member } } = await fixture()
      const left = async (who: Person, id: string) => (await executeDocument({ action: 'read', id }, who)).creatorLeft
      expect([await left(owner, docs.project), await left(creator, docs.project), await left(creator, docs.personal), await left(member, docs.project)]).toEqual([false, false, false, false])
      await setRole(key, owner, creator, 'guest')
      expect([await left(owner, docs.project), await left(owner, docs.private), await left(member, docs.project), await left(creator, docs.personal)]).toEqual([true, true, false, false])
    })

    it('answers a repeated move with the first result while the person still controls the document', async () => {
      const [owner, creator, removed] = await Promise.all([person(), person(), person()])
      const key = await project([[owner, 'owner'], [creator, 'admin'], [removed, 'member']]), target = await project([[owner, 'owner'], [creator, 'member']]), elsewhere = await project([[removed, 'owner'], [owner, 'member']])
      const [own, taken, given] = await insertDocuments([{ creator, project: key, title: 'Own' }, { creator: removed, project: key, title: 'Taken over' }, { creator: removed, project: key, title: 'Given back' }])
      await removeProjectMember(key, owner.userId, removed.userId)
      const twice = async (who: Person, id: string, projectId: string | null) => {
        const request = { action: 'assign', id, key: randomUUID(), ...(await input(id, projectId)) }
        const first = await executeDocument(request, who), after = await row(id)
        return { again: await executeDocument(request, who).then((result) => { expect(result).toEqual(first); return 'same' }, (error: Error) => error.message), unchanged: JSON.stringify(await row(id)) === JSON.stringify(after) }
      }
      // In the target the creator is a member, so only the saved result can answer.
      expect(await twice(creator, own, target)).toEqual({ again: 'same', unchanged: true })
      expect(await twice(owner, taken, target)).toEqual({ again: 'same', unchanged: true })
      expect(await twice(owner, given, elsewhere)).toEqual({ again: 'forbidden', unchanged: true })
      const [free] = await insertDocuments([{ creator, project: key, title: 'Freed' }])
      expect(await twice(creator, free, null)).toEqual({ again: 'same', unchanged: true })
    })

    it('returns control with the role a creator rejoins with', async () => {
      const { key, docs, people: { owner, creator } } = await fixture()
      await removeProjectMember(key, owner.userId, creator.userId)
      await expect(change(owner, 'assign', docs.private, { projectId: null })).rejects.toMatchObject({ status: 409, message: stay })
      await join(key, creator, 'member')
      await expect(change(creator, 'assign', docs.private, { projectId: null })).rejects.toMatchObject({ status: 403, message: out })
      await setRole(key, owner, creator, 'admin')
      await change(creator, 'assign', docs.private, { projectId: null })
      expect(await row(docs.private)).toMatchObject({ project_id: null, created_by: creator.userId })
    })
  })

  const deletion = (key: string, who: Person) => (db: postgres.ISql) => db`select delete_owned_project(${key},${who.userId}) as status`

  it('keeps a project until the documents admins took over are moved or deleted', async () => {
    const { key, docs, people: { owner, admin, creator, member } } = await fixture(), other = await project([[owner, 'owner']])
    const [archived] = await insertDocuments([{ creator: member, project: key, title: 'Archived', archived: true, published: true }])
    const [active] = await insertDocuments([{ creator: admin, project: key, title: 'Active', mode: 'project' }])
    await setRole(key, owner, creator, 'guest')
    await removeProjectMember(key, owner.userId, member.userId)
    const state = () => sql`select (select jsonb_agg(d order by d.id) from documents d where d.project_id=${key}) as documents,
      (select jsonb_agg(m order by m.user_id) from project_members m where m.project_key=${key}) as members, (select to_jsonb(p) from projects p where p.public_key=${key}) as project`
    const before = await state()
    expect(await deleteOwnedProject(key, admin.userId)).toBe('forbidden')
    await expect(deleteOwnedProject(key, owner.userId)).rejects.toThrow(/^project_has_documents:5$/)
    await expect(sql.begin(deletion(key, owner))).rejects.toThrow(/^project_has_documents:5$/)
    expect(await state()).toEqual(before)

    await change(admin, 'delete', archived)
    for (const mode of ['private', 'project', 'link'] as const) await change(owner, 'assign', docs[mode], { projectId: other })
    await expect(deleteOwnedProject(key, owner.userId)).rejects.toThrow(/^project_has_documents:1$/)
    await change(admin, 'delete', docs.password)
    expect(await deleteOwnedProject(key, owner.userId)).toBe('deleted')
    // Documents of creators who were still active stay theirs, as before.
    expect(await row(active)).toMatchObject({ project_id: null, access_mode: 'private', created_by: admin.userId })
    expect(await row(docs.private)).toMatchObject({ project_id: other })
    expect(await deleteOwnedProject(key, owner.userId)).toBe('not_found')
    await expect(deleteOwnedProject(other, owner.userId)).rejects.toThrow(/^project_has_documents:3$/)
  })

  // Plan rules are switched on inside a transaction that is rolled back, so other tests never see them.
  it.each(['missing', 'expired'])('lets admins delete the documents that block deleting a project with a plan that is %s', async (plan) => {
    const [owner, admin, member, left] = await Promise.all(Array.from({ length: 4 }, person))
    const key = await project([[owner, 'owner'], [admin, 'admin'], [member, 'member'], [left, 'guest']]), other = await project([[owner, 'owner']])
    const make = (creator: Person, title: string, fields: object = {}) => ({ creator, project: key, title, published: true, ...fields })
    const [draft, archived, own, team, adminOwn, personal] = await insertDocuments([
      make(left, 'Left'), make(left, 'Left and archived', { archived: true }), make(member, 'Own'), make(member, 'Team', { mode: 'project' }), make(admin, 'Admin'), make(owner, 'Personal', { project: null }),
    ])
    const undo = new Error('undo')
    await sql.begin(async (tx) => {
      await tx`update cloud_plan_settings set enabled=true where id=1`
      if (plan === 'expired') await tx`insert into billing_accounts(user_id,plan,subscription_status,period_start,period_end) values(${owner.userId},'pro','active',now()-interval '40 days',now()-interval '10 days')
        on conflict(user_id) do update set plan=excluded.plan,subscription_status=excluded.subscription_status,period_start=excluded.period_start,period_end=excluded.period_end`
      const run = (who: Person, id: string, action: string, fields: object = {}) => tx.savepoint((save) => command(who, id, action, { expectedVersion: 1, ...fields })(save)).then(() => 'done', (error: Error) => error.message.split(':')[0])

      // Everything else still needs a plan, including other changes to the documents that block the project.
      for (const [who, id] of [[member, own], [admin, team], [admin, adminOwn], [owner, personal]] as const) expect(await run(who, id, 'delete')).toBe('cloud_plan_limit')
      for (const [action, fields] of [['assign', { projectId: other }], ['save', { title: 'No', body: '' }], ['publish', { summary: 'No' }], ['archive', { archived: true }]] as const) expect(await run(owner, draft, action, fields)).toBe('cloud_plan_limit')
      expect(await run(owner, archived, 'archive', { archived: false })).toBe('cloud_plan_limit')
      // Control and version checks are unchanged.
      for (const who of [left, member]) expect(await run(who, draft, 'delete')).toBe('forbidden')
      expect(await run(admin, draft, 'delete', { expectedVersion: 2 })).toBe('version_conflict')

      await expect(tx.savepoint((save) => deletion(key, owner)(save))).rejects.toThrow(/^project_has_documents:2$/)
      expect(await run(owner, draft, 'delete')).toBe('done')
      expect(await run(admin, archived, 'delete')).toBe('done')
      expect(await deletion(key, owner)(tx)).toEqual([{ status: 'deleted' }])
      expect(await tx`select 1 from projects where public_key=${key}`).toEqual([])
      throw undo
    }).catch((error) => { if (error !== undo) throw error })
    expect(await sql`select enabled from cloud_plan_settings where id=1`).toEqual([{ enabled: false }])
  })

  const roleTo = (key: string, owner: Person, who: Person, role: string) => (db: postgres.ISql) =>
    db`select change_project_member_role(${key},${owner.userId},${who.userId},${role})->>'status' as status`

  it('orders a creator who becomes a member with their overlapping move', async () => {
    const [owner, creator] = await Promise.all([person(), person()]), key = await project([[owner, 'owner'], [creator, 'admin']])
    for (const moveFirst of [true, false]) {
      await setRole(key, owner, creator, 'admin')
      const [id] = await insertDocuments([{ creator, project: key, title: 'Move' }])
      const move = command(creator, id, 'assign', { expectedVersion: 1, projectId: null }), change = roleTo(key, owner, creator, 'member')
      if (moveFirst) expect(await overlap(move, change)).toMatchObject({ status: 'fulfilled', value: [{ status: 'updated' }] })
      else expect(await overlap(change, move)).toMatchObject({ status: 'rejected', reason: { message: 'project_admin_required' } })
      expect((await row(id)).project_id).toBe(moveFirst ? null : key)
    }
  })

  it('orders an admin losing their role with their overlapping move', async () => {
    const [owner, admin, creator] = await Promise.all([person(), person(), person()])
    const key = await project([[owner, 'owner'], [admin, 'admin'], [creator, 'guest']]), target = await project([[owner, 'owner'], [admin, 'admin']])
    for (const role of ['member', 'guest']) for (const mode of ['private', 'project']) for (const moveFirst of [true, false]) {
      await setRole(key, owner, admin, 'admin')
      const [id] = await insertDocuments([{ creator, project: key, title: 'Move', mode }])
      const move = command(admin, id, 'assign', { expectedVersion: 1, projectId: target }), change = roleTo(key, owner, admin, role)
      if (moveFirst) expect(await overlap(move, change)).toMatchObject({ status: 'fulfilled', value: [{ status: 'updated' }] })
      else expect(await overlap(change, move)).toMatchObject(refusal)
      expect((await row(id)).project_id).toBe(moveFirst ? target : key)
    }
  })

  it.each([['removal', remove], ['demotion', demote]] as const)('orders deleting a project with the overlapping %s of a creator', async (_name, end) => {
    const [owner, creator] = await Promise.all([person(), person()])
    for (const endFirst of [true, false]) {
      const key = await project([[owner, 'owner'], [creator, 'member']]), [id] = await insertDocuments([{ creator, project: key, title: 'Kept' }])
      if (endFirst) expect(await overlap(end(key, owner, creator), deletion(key, owner))).toMatchObject({ status: 'rejected', reason: { message: 'project_has_documents:1' } })
      else expect(await overlap(deletion(key, owner), end(key, owner, creator))).toMatchObject({ status: 'fulfilled', value: [{ status: 'forbidden' }] })
      // Either admins keep it in the project, or it went back to a creator who was still active.
      expect((await row(id)).project_id).toBe(endFirst ? key : null)
      expect((await access(creator, id)).canManage).toBe(!endFirst)
      expect((await access(owner, id)).canManage).toBe(endFirst)
    }
  })

  it('orders deleting a project with a document being created in it', async () => {
    const [owner, creator] = await Promise.all([person(), person()])
    for (const createFirst of [true, false]) {
      const key = await project([[owner, 'owner'], [creator, 'member']]), id = randomUUID()
      const create = command(creator, id, 'create', { projectId: key, title: 'New', body: '' }), remove = deletion(key, owner)
      if (createFirst) expect(await overlap(create, remove)).toMatchObject({ status: 'fulfilled', value: [{ status: 'deleted' }] })
      else expect(await overlap(remove, create)).toMatchObject(refusal)
      // A document created in time stays with its creator, and a late one is never saved.
      if (createFirst) expect(await row(id)).toMatchObject({ project_id: null, created_by: creator.userId })
      else expect(await row(id)).toBeUndefined()
      expect(await sql`select 1 from projects where public_key=${key}`).toEqual([])
    }
  })

  it('orders deleting a project with an overlapping move into or out of it', async () => {
    const [owner, creator] = await Promise.all([person(), person()])
    for (const into of [true, false]) for (const moveFirst of [true, false]) {
      const [from, to] = [await project([[owner, 'owner'], [creator, 'guest']]), await project([[owner, 'owner']])]
      const [id] = await insertDocuments([{ creator, project: from, title: 'Move' }])
      const move = command(owner, id, 'assign', { expectedVersion: 1, projectId: to }), remove = deletion(into ? to : from, owner)
      if (into && moveFirst) expect(await overlap(move, remove)).toMatchObject({ status: 'rejected', reason: { message: 'project_has_documents:1' } })
      else if (into) expect(await overlap(remove, move)).toMatchObject(refusal)
      else if (moveFirst) expect(await overlap(move, remove)).toMatchObject({ status: 'fulfilled', value: [{ status: 'deleted' }] })
      else await expect(overlap(remove, move)).rejects.toThrow(/^project_has_documents:1$/)
      expect((await row(id)).project_id).toBe(moveFirst ? to : from)
    }
  })

  it('limits the document functions to the service role', async () => {
    expect(await sql`
      select p.proname as name, r.role
      from pg_proc p cross join (values ('public'), ('anon'), ('authenticated'), ('service_role')) r(role)
      where p.pronamespace = 'public'::regnamespace and p.proname in ('delete_owned_project', 'document_command', 'list_documents', 'remove_project_member_unfenced')
        and has_function_privilege(r.role, p.oid, 'EXECUTE')
      order by p.proname`).toEqual(['delete_owned_project', 'document_command', 'list_documents', 'remove_project_member_unfenced'].map((name) => ({ name, role: 'service_role' })))
  })
})
