import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const rendered = vi.hoisted(() => [] as Record<string, unknown>[])
vi.mock('../components/FeedbackWidget', () => ({
  FeedbackWidget: (props: Record<string, unknown>) => {
    rendered.push(props)
    return <div data-testid="widget">{String(props.projectId)}</div>
  },
}))

const { mount, mountFromScript, readScriptOptions, unmount } = await import('../script-mount')

function scriptTag(attributes: Record<string, string>) {
  const script = document.createElement('script')
  for (const [name, value] of Object.entries(attributes)) script.setAttribute(name, value)
  return script
}

describe('script-tag entry', () => {
  beforeEach(() => { rendered.length = 0 })
  afterEach(() => { act(() => unmount()) })

  it('does nothing on import when no script tag is running', () => {
    expect(document.querySelector('[data-crrt-root]')).toBeNull()
  })

  it('reads the project, API base, theme and disabled flag from data attributes', () => {
    expect(readScriptOptions(scriptTag({ 'data-project': ' proj_1 ', 'data-api-base': ' https://api.test/api ', 'data-theme': 'dark', 'data-disabled': '' }))).toEqual({
      projectId: 'proj_1', apiBase: 'https://api.test/api', theme: 'dark', disabled: true,
    })
    expect(readScriptOptions(scriptTag({ 'data-project': 'proj_1', 'data-theme': 'neon', 'data-disabled': 'false', 'data-api-base': ' ' }))).toEqual({ projectId: 'proj_1' })
    expect(readScriptOptions(scriptTag({ 'data-project': '  ' }))).toBeNull()
    expect(readScriptOptions(scriptTag({}))).toBeNull()
    expect(readScriptOptions(null)).toBeNull()
  })

  it('mounts once into its own element and replaces an earlier mount', () => {
    act(() => mount({ projectId: 'proj_1' }))
    act(() => mount({ projectId: 'proj_2', theme: 'light' }))
    const roots = document.querySelectorAll('[data-crrt-root]')
    expect(roots).toHaveLength(1)
    expect(roots[0]).toHaveTextContent('proj_2')
    expect(rendered[rendered.length - 1]).toEqual({ projectId: 'proj_2', theme: 'light' })
    act(() => unmount())
    expect(document.querySelector('[data-crrt-root]')).toBeNull()
  })

  it('refuses to mount without a project', () => {
    expect(() => mount({ projectId: '' })).toThrow('CRRT: mount() needs a projectId.')
    expect(() => mount(undefined as never)).toThrow('needs a projectId')
  })

  it('mounts from the script tag right away when the body exists', () => {
    act(() => mountFromScript(scriptTag({ 'data-project': 'proj_now' })))
    expect(document.querySelector('[data-crrt-root]')).toHaveTextContent('proj_now')
  })

  it('waits for DOMContentLoaded when mounted before the body exists', () => {
    const body = document.body
    body.remove()
    act(() => mount({ projectId: 'proj_later' }))
    document.documentElement.appendChild(body)
    expect(document.querySelector('[data-crrt-root]')).toBeNull()
    act(() => { document.dispatchEvent(new Event('DOMContentLoaded')) })
    expect(document.querySelector('[data-crrt-root]')).toHaveTextContent('proj_later')
  })

  it('warns when the tag has no project, and stays quiet without a tag', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mountFromScript(scriptTag({}))
    expect(warn).toHaveBeenCalledWith('CRRT: add data-project="<your project key>" to the CRRT script tag.')
    warn.mockClear()
    mountFromScript(null)
    expect(warn).not.toHaveBeenCalled()
    expect(document.querySelector('[data-crrt-root]')).toBeNull()
    warn.mockRestore()
  })
})

describe('script-tag bundle', () => {
  type Api = { mount: unknown; unmount: () => void }
  const global = window as Window & { CRRT?: Api }

  async function runBundle(attributes: Record<string, string>) {
    Object.defineProperty(document, 'currentScript', { configurable: true, get: () => scriptTag(attributes) })
    vi.resetModules()
    let api!: Api
    await act(async () => { api = await import('../script') })
    return api
  }

  afterEach(() => {
    act(() => global.CRRT?.unmount())
    delete global.CRRT
    delete (document as { currentScript?: unknown }).currentScript
  })

  it('mounts from its own tag and exposes only mount and unmount', async () => {
    global.CRRT = await runBundle({ 'data-project': 'proj_tag' })
    expect(document.querySelector('[data-crrt-root]')).toHaveTextContent('proj_tag')
    expect(Object.keys(global.CRRT).sort()).toEqual(['mount', 'unmount'])
  })

  it('removes the earlier widget when the bundle runs again', async () => {
    global.CRRT = await runBundle({ 'data-project': 'proj_first' })
    global.CRRT = await runBundle({ 'data-project': 'proj_again' })
    const roots = document.querySelectorAll('[data-crrt-root]')
    expect(roots).toHaveLength(1)
    expect(roots[0]).toHaveTextContent('proj_again')
  })
})
