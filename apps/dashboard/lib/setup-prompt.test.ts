import { describe, expect, it } from 'vitest'
import { WIDGET_SCRIPT_URL, scriptTag, setupPrompt } from './setup-prompt'

describe('setup prompt', () => {
  it('builds one script tag from the CDN build with the project ID', () => {
    expect(WIDGET_SCRIPT_URL).toBe('https://cdn.jsdelivr.net/npm/@thedesignproject/crrt@0/dist/crrt.js')
    expect(scriptTag('proj_astro')).toBe('<script src="https://cdn.jsdelivr.net/npm/@thedesignproject/crrt@0/dist/crrt.js" data-project="proj_astro" defer></script>')
  })

  it('tells the agent how to install on React and on every other site', () => {
    const prompt = setupPrompt('proj_astro')
    expect(prompt).toContain('If it uses React:')
    expect(prompt).toContain('<FeedbackWidget projectId="proj_astro" />')
    expect(prompt).toContain("If it doesn't use React (Astro, static HTML, WordPress or similar)")
    expect(prompt).toContain(scriptTag('proj_astro'))
    expect(prompt).toContain('add data-astro-rerun')
    expect(prompt).toContain('lives in CRRT, project proj_astro')
  })
})
