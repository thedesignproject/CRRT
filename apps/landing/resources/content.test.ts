import { expect, it } from 'vitest'
import { resources, resourceMinutes } from './content'
import { briefTopics, briefUtilities } from './brief.generated'
import { resourceCatalog } from './catalog.generated'
import { resourcePages } from '../lib/resourcePages.generated'

it('keeps the generated client catalog consistent with authored content', () => {
  expect(resourceCatalog).toEqual(resources.map(({ answer, sections, questions, sources, related, seoTitle, briefId, utilityId, toolConfig, published, ...metadata }) => ({ ...metadata, minutes: resourceMinutes({ ...metadata, related, seoTitle, answer, sections, questions, sources }) })))
  expect(resourcePages).toEqual(resources.map(resource => ({ path: `/resources/${resource.slug}`, title: `${resource.seoTitle} | CRRT`, description: resource.description })))
  expect(new Set(resources.map(resource => resource.slug)).size).toBe(resources.length)
  expect(new Set(resources.map(resource => resource.seoTitle)).size).toBe(resources.length)
  const slugs = new Set(resources.map(resource => resource.slug))
  for (const resource of resources) {
    expect(resource.seoTitle).not.toContain('| CRRT')
    expect(resource.sources.length).toBeGreaterThanOrEqual(2)
    expect(resource.sections.length).toBeGreaterThanOrEqual(4)
    expect(new Set(resource.sections.map(section => section.id)).size).toBe(resource.sections.length)
    for (const slug of resource.related) { expect(slugs.has(slug)).toBe(true); expect(slug).not.toBe(resource.slug) }
  }
})

it('publishes each brief topic and utility at most once, under its brief slug', () => {
  const briefIds = resources.flatMap(resource => resource.briefId ?? [])
  const utilityIds = resources.flatMap(resource => resource.utilityId ?? [])
  expect(new Set(briefIds).size).toBe(briefIds.length)
  expect(new Set(utilityIds).size).toBe(utilityIds.length)
  for (const resource of resources) {
    if (resource.briefId) expect(resource.slug).toBe(briefTopics.find(topic => topic.id === resource.briefId)!.slug)
    if (resource.utilityId) expect(briefUtilities.some(item => item.id === resource.utilityId)).toBe(true)
    expect(resource.related).toHaveLength(2)
  }
})
