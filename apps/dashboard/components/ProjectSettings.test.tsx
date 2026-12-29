import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Project, ProjectMember } from '../api'

vi.mock('../hooks/useProjectSettings', () => ({ useProjectSettings: vi.fn() }))
vi.mock('../hooks/useStorybookConnected', () => ({ useStorybookConnected: vi.fn((..._args: unknown[]) => null as boolean | null) }))
vi.mock('./ProjectDomainAccess', () => ({ ProjectDomainAccess: () => <div>Company access controls</div> }))
vi.mock('./GitHubRepositorySettings', () => ({ GitHubRepositorySettings: () => null }))
vi.mock('./LinearIntegrationSettings', () => ({ LinearIntegrationSettings: () => null }))
vi.mock('./JiraIntegrationSettings', () => ({ JiraIntegrationSettings: () => null }))
vi.mock('./StorybookIntegrationSettings', () => ({ StorybookIntegrationSettings: ({ onConnectedChange }: { onConnectedChange?: (connected: boolean) => void }) => <div>Storybook connection settings<button onClick={() => onConnectedChange?.(true)}>finish pairing</button></div> }))

import { useProjectSettings } from '../hooks/useProjectSettings'
import { useStorybookConnected } from '../hooks/useStorybookConnected'
import { ProjectSettings } from './ProjectSettings'

const project: Project = {
  publicKey: 'demo', slug: 'demo', name: 'Demo', allowedOrigins: [],
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
}

const owner: ProjectMember = {
  userId: 'owner', email: 'owner@example.com', role: 'owner', createdAt: '2026-01-01T00:00:00Z',
}
const member: ProjectMember = {
  userId: 'member', email: 'member@example.com', role: 'member', createdAt: '2026-01-02T00:00:00Z',
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function settings(overrides: Record<string, unknown> = {}) {
  return {
    members: [owner, member], invites: [], repoConfig: null, repoConfigError: null,
    loading: false, error: null, isAdmin: true, isOwner: true,
    refresh: vi.fn(), rename: vi.fn(), updateAllowedOrigins: vi.fn(), saveAgentInstructions: vi.fn(),
    invite: vi.fn().mockResolvedValue(undefined), changeRole: vi.fn().mockResolvedValue(undefined),
    removeMember: vi.fn(), cancelInvite: vi.fn(), ...overrides,
  }
}

function view(current = 'owner', selectedProject = project) {
  return render(<ProjectSettings
    project={selectedProject}
    apiBase="/api"
    accessToken="token"
    currentUserId={current}
    onBack={vi.fn()}
    onProjectsChanged={vi.fn()}
  />)
}

beforeEach(() => vi.mocked(useProjectSettings).mockReset())

describe('ProjectSettings role controls', () => {
  it('confirms owner transfer and keeps the owner protected', async () => {
    const state = settings()
    vi.mocked(useProjectSettings).mockReturnValue(state as never)
    view()

    expect(screen.queryByLabelText('Role for owner@example.com')).toBeNull()
    expect(screen.queryByLabelText('Remove owner@example.com')).toBeNull()
    const role = screen.getByLabelText('Role for member@example.com') as HTMLSelectElement
    expect(Array.from(role.options).map((option) => option.value)).toEqual(['member', 'guest', 'admin', 'owner'])

    fireEvent.change(role, { target: { value: 'owner' } })
    expect(screen.getByRole('alertdialog', { name: 'Confirm ownership transfer' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await waitFor(() => expect(role).toHaveFocus())

    fireEvent.change(role, { target: { value: 'owner' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await waitFor(() => expect(role).toHaveFocus())

    fireEvent.change(role, { target: { value: 'owner' } })
    fireEvent.click(screen.getByRole('button', { name: 'Transfer ownership' }))
    await waitFor(() => expect(state.changeRole).toHaveBeenCalledWith('member', 'owner'))
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
    await waitFor(() => expect(role).toHaveFocus())
  })

  it('lets admins manage non-owner roles but not transfer ownership', () => {
    const admin = { ...member, userId: 'admin', email: 'admin@example.com', role: 'admin' as const }
    const state = settings({ members: [owner, admin, member], isOwner: false })
    vi.mocked(useProjectSettings).mockReturnValue(state as never)
    view('admin')

    const role = screen.getByLabelText('Role for member@example.com') as HTMLSelectElement
    expect(Array.from(role.options).map((option) => option.value)).toEqual(['member', 'guest', 'admin'])
    fireEvent.change(role, { target: { value: 'admin' } })
    expect(state.changeRole).toHaveBeenCalledWith('member', 'admin')
  })

  it('keeps failed ownership transfers open for retry', async () => {
    const state = settings({ changeRole: vi.fn().mockRejectedValue(new Error('Transfer conflicted')) })
    vi.mocked(useProjectSettings).mockReturnValue(state as never)
    view()

    fireEvent.change(screen.getByLabelText('Role for member@example.com'), { target: { value: 'owner' } })
    fireEvent.click(screen.getByRole('button', { name: 'Transfer ownership' }))

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Transfer conflicted'))
    expect(screen.getByRole('alertdialog', { name: 'Confirm ownership transfer' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Transfer ownership' })).not.toBeDisabled()
  })

  it('moves focus to the team heading when the transfer selector is gone', async () => {
    const change = deferred<void>()
    const state = settings({ changeRole: vi.fn().mockReturnValue(change.promise) })
    vi.mocked(useProjectSettings).mockReturnValue(state as never)
    view()

    const role = screen.getByLabelText('Role for member@example.com')
    fireEvent.change(role, { target: { value: 'owner' } })
    fireEvent.click(screen.getByRole('button', { name: 'Transfer ownership' }))
    role.remove()
    change.resolve()

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Team (2)' })).toHaveFocus())
  })

  it('normalizes a non-error ownership transfer rejection', async () => {
    const state = settings({ changeRole: vi.fn().mockRejectedValue('Transfer conflicted') })
    vi.mocked(useProjectSettings).mockReturnValue(state as never)
    view()

    fireEvent.change(screen.getByLabelText('Role for member@example.com'), { target: { value: 'owner' } })
    fireEvent.click(screen.getByRole('button', { name: 'Transfer ownership' }))

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong'))
  })

  it('serializes member mutations while one is pending', async () => {
    const change = deferred<void>()
    const admin = { ...member, userId: 'admin', email: 'admin@example.com', role: 'admin' as const }
    let removeAdmin!: HTMLElement
    const state = settings({
      members: [owner, admin, member],
      changeRole: vi.fn().mockImplementation(() => {
        removeAdmin.dispatchEvent(new MouseEvent('click', { bubbles: true }))
        return change.promise
      }),
    })
    vi.mocked(useProjectSettings).mockReturnValue(state as never)
    view()

    removeAdmin = screen.getByLabelText('Remove admin@example.com')
    fireEvent.change(screen.getByLabelText('Role for member@example.com'), { target: { value: 'admin' } })

    expect(screen.getByLabelText('Role for admin@example.com')).toBeDisabled()
    expect(screen.getByLabelText('Remove admin@example.com')).toBeDisabled()
    expect(state.removeMember).not.toHaveBeenCalled()

    change.resolve()
    await waitFor(() => expect(screen.getByLabelText('Role for admin@example.com')).not.toBeDisabled())
  })

  it('blocks other member mutations while confirming an ownership transfer', () => {
    const admin = { ...member, userId: 'admin', email: 'admin@example.com', role: 'admin' as const }
    const state = settings({ members: [owner, admin, member] })
    vi.mocked(useProjectSettings).mockReturnValue(state as never)
    view()

    fireEvent.change(screen.getByLabelText('Role for member@example.com'), { target: { value: 'owner' } })

    expect(screen.getByLabelText('Role for admin@example.com')).toBeDisabled()
    expect(screen.getByLabelText('Remove admin@example.com')).toBeDisabled()
    expect(screen.getByLabelText('Role for member@example.com')).toBeDisabled()
    expect(screen.getByLabelText('Remove member@example.com')).toBeDisabled()
  })

  it('ignores Escape while an ownership transfer is pending', async () => {
    const change = deferred<void>()
    const state = settings({ changeRole: vi.fn().mockReturnValue(change.promise) })
    vi.mocked(useProjectSettings).mockReturnValue(state as never)
    view()

    fireEvent.change(screen.getByLabelText('Role for member@example.com'), { target: { value: 'owner' } })
    fireEvent.click(screen.getByRole('button', { name: 'Transfer ownership' }))
    const dialog = screen.getByRole('alertdialog', { name: 'Confirm ownership transfer' })
    fireEvent.keyDown(dialog, { key: 'Escape' })

    expect(screen.getByRole('alertdialog', { name: 'Confirm ownership transfer' })).toBeTruthy()
    change.resolve()
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
  })

  it('does not surface a stale role error after switching projects', async () => {
    const change = deferred<void>()
    const state = settings({ changeRole: vi.fn().mockReturnValue(change.promise) })
    vi.mocked(useProjectSettings).mockReturnValue(state as never)
    const rendered = view()

    fireEvent.change(screen.getByLabelText('Role for member@example.com'), { target: { value: 'owner' } })
    fireEvent.click(screen.getByRole('button', { name: 'Transfer ownership' }))
    rendered.rerender(<ProjectSettings
      project={{ ...project, publicKey: 'other' }}
      apiBase="/api"
      accessToken="token"
      currentUserId="owner"
      onBack={vi.fn()}
      onProjectsChanged={vi.fn()}
    />)

    change.reject(new Error('Stale transfer error'))
    await waitFor(() => expect(screen.queryByText('Stale transfer error')).toBeNull())
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('submits and resets the selected invitation role', async () => {
    const state = settings()
    vi.mocked(useProjectSettings).mockReturnValue(state as never)
    view()

    fireEvent.change(screen.getByLabelText('Invite by email'), { target: { value: 'new@example.com' } })
    fireEvent.change(screen.getByLabelText('Invitation role'), { target: { value: 'admin' } })
    fireEvent.click(screen.getByRole('button', { name: 'Invite' }))

    await waitFor(() => expect(state.invite).toHaveBeenCalledWith('new@example.com', 'admin'))
    expect((screen.getByLabelText('Invitation role') as HTMLSelectElement).value).toBe('guest')
  })

  it('shows why an invite was refused next to the form and keeps what was typed', async () => {
    const message = 'Invite limit reached. Try again in 10 minutes.'
    const state = settings({ invite: vi.fn().mockRejectedValueOnce(new Error(message)).mockRejectedValueOnce('offline').mockResolvedValue(undefined) })
    vi.mocked(useProjectSettings).mockReturnValue(state as never)
    view()

    const email = screen.getByLabelText('Invite by email') as HTMLInputElement
    const role = screen.getByLabelText('Invitation role') as HTMLSelectElement
    const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Invite' }))
    fireEvent.change(email, { target: { value: 'new@example.com' } })
    fireEvent.change(role, { target: { value: 'member' } })
    submit()

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe(message))
    expect(email.closest('form')!.previousElementSibling).toBe(screen.getByRole('alert'))
    expect([email.value, role.value]).toEqual(['new@example.com', 'member'])

    submit()
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Failed to send invite'))
    submit()
    await waitFor(() => expect(email.value).toBe(''))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('ignores an allowed-domain response from a previously selected project', async () => {
    const updateA = deferred<Project>()
    const projectA = { ...project, allowedOrigins: ['a.example'] }
    const projectB = { ...project, publicKey: 'other', slug: 'other', name: 'Other', allowedOrigins: ['b.example'] }
    const stateA = settings({ updateAllowedOrigins: vi.fn().mockReturnValue(updateA.promise) })
    const stateB = settings({
      updateAllowedOrigins: vi.fn().mockResolvedValue({
        ...projectB,
        allowedOrigins: ['b.example', 'new.example'],
      }),
    })
    vi.mocked(useProjectSettings).mockImplementation((_api, _token, projectKey) => (
      projectKey === project.publicKey ? stateA : stateB
    ) as never)
    const rendered = view('owner', projectA)

    fireEvent.click(screen.getByLabelText('Remove a.example'))
    rendered.rerender(<ProjectSettings
      project={projectB}
      apiBase="/api"
      accessToken="token"
      currentUserId="owner"
      onBack={vi.fn()}
      onProjectsChanged={vi.fn()}
    />)
    await act(async () => {
      updateA.resolve({ ...projectA, allowedOrigins: [] })
      await updateA.promise
    })

    expect(screen.getByText('b.example')).toBeTruthy()
    expect(screen.queryByText('a.example')).toBeNull()
    fireEvent.change(screen.getByLabelText('Add allowed domain'), { target: { value: 'new.example' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(stateB.updateAllowedOrigins).toHaveBeenCalledWith(['b.example', 'new.example']))
  })

  it('rejects an invalid invitation form submission', () => {
    const state = settings()
    vi.mocked(useProjectSettings).mockReturnValue(state as never)
    view()

    const inviteButton = screen.getByRole('button', { name: 'Invite' })
    fireEvent.submit(inviteButton.closest('form')!)
    expect(state.invite).not.toHaveBeenCalled()
  })

  it('says which invites have expired and lets the admin cancel either kind', async () => {
    const invite = (email: string, days: number) => ({
      projectKey: 'demo', email, role: 'guest', invitedBy: 'owner', createdAt: '2026-01-01T00:00:00Z',
      expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(),
    })
    const old = invite('old@example.com', -1)
    let finish = () => {}
    const cancelInvite = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    vi.mocked(useProjectSettings).mockReturnValue(settings({ invites: [invite('new@example.com', 1), old], cancelInvite }) as never)
    view()

    expect(screen.getByRole('heading', { name: 'Invites (2)' })).toBeInTheDocument()
    expect(screen.getByText('new@example.com').parentElement).toHaveTextContent(/^new@example\.cominvited as guest$/)
    expect(screen.getByText(`invited as guest · expired on ${new Date(old.expiresAt).toLocaleDateString()}`)).toBeInTheDocument()

    for (const email of ['new@example.com', 'old@example.com']) {
      const cancel = screen.getByRole('button', { name: `Cancel invite for ${email}` })
      cancel.focus()
      expect(cancel).toHaveFocus()
      fireEvent.click(cancel)
      expect(cancelInvite).toHaveBeenLastCalledWith(email)
      expect(cancel).toHaveAccessibleName(`Canceling… invite for ${email}`)
      await act(async () => finish())
    }
  })

  it('saves updated agent instructions', async () => {
    const state = settings({
      repoConfig: { agentInstructions: 'old' },
      saveAgentInstructions: vi.fn().mockResolvedValue(undefined),
    })
    vi.mocked(useProjectSettings).mockReturnValue(state as never)
    view()

    fireEvent.change(screen.getByLabelText('Agent instructions'), { target: { value: 'new' } })
    fireEvent.click(screen.getAllByRole('button', { name: 'Save' }).find((button) => !button.hasAttribute('disabled'))!)

    await waitFor(() => expect(state.saveAgentInstructions).toHaveBeenCalledWith('new'))
  })

  it('renders loading and empty team states', () => {
    vi.mocked(useProjectSettings).mockReturnValue(settings({ loading: true, members: [] }) as never)
    const rendered = view()
    expect(document.querySelector('.animate-spin')).toBeTruthy()

    vi.mocked(useProjectSettings).mockReturnValue(settings({ loading: false, members: [] }) as never)
    rendered.rerender(<ProjectSettings
      project={project}
      apiBase="/api"
      accessToken="token"
      currentUserId="owner"
      onBack={vi.fn()}
      onProjectsChanged={vi.fn()}
    />)
    expect(screen.getByText('No members yet.')).toBeTruthy()
  })

  it('removes a non-owner member', async () => {
    const state = settings({ removeMember: vi.fn().mockResolvedValue(undefined) })
    vi.mocked(useProjectSettings).mockReturnValue(state as never)
    view()

    fireEvent.click(screen.getByLabelText('Remove member@example.com'))
    await waitFor(() => expect(state.removeMember).toHaveBeenCalledWith('member'))
  })

  it('shows read-only member roles and falls back to a user id during transfer', () => {
    const anonymous = { ...member, email: null }
    vi.mocked(useProjectSettings).mockReturnValue(settings({ members: [owner, anonymous] }) as never)
    const ownerView = view()
    fireEvent.change(screen.getByLabelText('Role for member'), { target: { value: 'owner' } })
    expect(screen.getByText(/Transfer ownership to/).textContent).toContain('member')
    ownerView.unmount()

    vi.mocked(useProjectSettings).mockReturnValue(settings({
      members: [owner, member], isAdmin: false, isOwner: false,
    }) as never)
    view('member')
    expect(screen.getAllByText('member').length).toBeGreaterThan(0)
  })
})

it('only mounts company access controls for project managers', () => {
  vi.mocked(useProjectSettings).mockReturnValue(settings({ isAdmin: false, isOwner: false }) as never)
  const { rerender } = view('member')
  expect(screen.queryByText('Company access controls')).toBeNull()
  expect(screen.queryByText('Storybook connection settings')).toBeNull()
  vi.mocked(useProjectSettings).mockReturnValue(settings({ isOwner: false }) as never)
  rerender(<ProjectSettings project={project} apiBase="/api" accessToken="token" currentUserId="admin" onBack={vi.fn()} onProjectsChanged={vi.fn()} />)
  expect(screen.getByText('Company access controls')).toBeInTheDocument()
  expect(screen.queryByText('Storybook connection settings')).toBeNull()
  vi.mocked(useProjectSettings).mockReturnValue(settings() as never)
  rerender(<ProjectSettings project={project} apiBase="/api" accessToken="token" currentUserId="owner" onBack={vi.fn()} onProjectsChanged={vi.fn()} />)
  expect(screen.getByText('Company access controls')).toBeInTheDocument()
  expect(screen.queryByText('Storybook connection settings')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '+ Connect Storybook' }))
  expect(screen.getByText('Storybook connection settings')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(screen.queryByText('Storybook connection settings')).toBeNull()
})

it('opens straight into the Storybook setup from the checklist and brings it into view', () => {
  vi.mocked(useProjectSettings).mockReturnValue(settings() as never)
  const scrollIntoView = vi.fn()
  Element.prototype.scrollIntoView = scrollIntoView
  onTestFinished(() => { delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView })
  const { rerender } = render(<ProjectSettings project={project} apiBase="/api" accessToken="token" currentUserId="owner" onBack={vi.fn()} onProjectsChanged={vi.fn()} connectStorybook />)
  expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument()
  expect(screen.getByRole('region', { name: 'Where feedback comes from' })).toBeInTheDocument()
  expect(screen.getByText('Storybook connection settings')).toBeInTheDocument()
  const toggle = screen.getByRole('button', { name: 'Close' })
  expect(document.activeElement).toBe(toggle)
  expect(scrollIntoView).toHaveBeenCalledOnce()
  expect(document.getElementById(toggle.getAttribute('aria-controls')!)).toHaveTextContent('Storybook connection settings')
  // Only once: later renders don't steal focus back.
  rerender(<ProjectSettings project={{ ...project, name: 'Renamed' }} apiBase="/api" accessToken="token" currentUserId="owner" onBack={vi.fn()} onProjectsChanged={vi.fn()} connectStorybook />)
  expect(scrollIntoView).toHaveBeenCalledOnce()
})

it('waits for owner access before focusing, and tolerates a browser without scrollIntoView', () => {
  vi.mocked(useProjectSettings).mockReturnValue(settings({ isOwner: false }) as never)
  const { rerender } = render(<ProjectSettings project={project} apiBase="/api" accessToken="token" currentUserId="owner" onBack={vi.fn()} onProjectsChanged={vi.fn()} connectStorybook />)
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull()
  vi.mocked(useProjectSettings).mockReturnValue(settings() as never)
  rerender(<ProjectSettings project={project} apiBase="/api" accessToken="token" currentUserId="owner" onBack={vi.fn()} onProjectsChanged={vi.fn()} connectStorybook />)
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }))
})

it('shows a connected Storybook while collapsed, and updates after pairing', () => {
  vi.mocked(useProjectSettings).mockReturnValue(settings() as never)
  vi.mocked(useStorybookConnected).mockReturnValue(true)
  const { unmount } = render(<ProjectSettings project={project} apiBase="/api" accessToken="token" currentUserId="owner" onBack={vi.fn()} onProjectsChanged={vi.fn()} />)
  expect(screen.getByText('Connected')).toBeInTheDocument()
  const manage = screen.getByRole('button', { name: 'Manage Storybook' })
  expect(manage).toHaveAttribute('aria-expanded', 'false')
  expect(document.getElementById(manage.getAttribute('aria-controls')!)).not.toBeVisible()
  unmount()

  vi.mocked(useStorybookConnected).mockReturnValue(false)
  render(<ProjectSettings project={project} apiBase="/api" accessToken="token" currentUserId="owner" onBack={vi.fn()} onProjectsChanged={vi.fn()} />)
  expect(screen.getByText('Optional')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '+ Connect Storybook' }))
  fireEvent.click(screen.getByRole('button', { name: 'finish pairing' }))
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(screen.getByText('Connected')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Manage Storybook' })).toBeInTheDocument()
  vi.mocked(useStorybookConnected).mockReturnValue(null)
})

it('keeps company access singular across repeated settings edits',()=>{
 vi.mocked(useProjectSettings).mockReturnValue(settings() as never)
 const errors=vi.spyOn(console,'error').mockImplementation(()=>{})
 view()
 for(const name of ['First','Second','Third']) fireEvent.change(screen.getByLabelText('Name'),{target:{value:name}})
 expect(screen.getAllByText('Company access controls')).toHaveLength(1)
 expect(errors.mock.calls.flat().join(' ')).not.toMatch(/same key/)
 errors.mockRestore()
})

describe('ProjectSettings danger zone', () => {
  const owned = (onDeleted?: () => Promise<void>) => render(<ProjectSettings project={project} apiBase="/api" accessToken="token" currentUserId="owner" onBack={vi.fn()} onProjectsChanged={vi.fn()} onDeleted={onDeleted} />)

  it('shows only to the owner, and only when the app handles deletion', () => {
    vi.mocked(useProjectSettings).mockReturnValue(settings({ isOwner: false }) as never)
    const { unmount } = owned(vi.fn())
    expect(screen.queryByRole('heading', { name: 'Danger zone' })).toBeNull()
    unmount()
    vi.mocked(useProjectSettings).mockReturnValue(settings() as never)
    view()
    expect(screen.queryByRole('heading', { name: 'Danger zone' })).toBeNull()
  })

  it('deletes after the project name is typed, then hands over to the app', async () => {
    vi.mocked(useProjectSettings).mockReturnValue(settings() as never)
    const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetch)
    onTestFinished(() => { vi.unstubAllGlobals() })
    const onDeleted = vi.fn().mockResolvedValue(undefined)
    owned(onDeleted)
    expect(screen.getByText(/Recordings and documents are kept, no longer in any project, and so are usage counts\. Documents whose creators are no longer admins or members must be moved to another project or deleted first\./)).toBeInTheDocument()
    const remove = screen.getByRole('button', { name: 'Delete project' })
    expect(remove).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Type Demo to confirm'), { target: { value: 'demo' } })
    expect(remove).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Type Demo to confirm'), { target: { value: 'Demo' } })
    await act(async () => fireEvent.click(remove))
    expect(fetch).toHaveBeenCalledWith('/api/v1/projects/demo', { method: 'DELETE', headers: { Authorization: 'Bearer token' } })
    expect(onDeleted).toHaveBeenCalledOnce()
  })

  it('keeps the project and shows why when the server refuses', async () => {
    vi.mocked(useProjectSettings).mockReturnValue(settings() as never)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'A tracker export is pending.' }), { status: 409 })))
    onTestFinished(() => { vi.unstubAllGlobals() })
    const onDeleted = vi.fn()
    owned(onDeleted)
    fireEvent.change(screen.getByLabelText('Type Demo to confirm'), { target: { value: 'Demo' } })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Delete project' })))
    expect(screen.getByRole('alert')).toHaveTextContent('A tracker export is pending.')
    expect(onDeleted).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Delete project' })).toBeEnabled()
  })
})
