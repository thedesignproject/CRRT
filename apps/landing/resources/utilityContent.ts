import type { Resource } from './model.ts'
import { utilityDefinitions } from './utilityDefinitions.ts'
import { fullBriefArticles } from './fullBriefArticles.ts'

/** Tool pages: the interactive tool first, then the paired guide's answer, steps, questions, and sources. */
export const utilityResources: Resource[] = utilityDefinitions.map(item => {
  const { briefId: _guide, ...guide } = fullBriefArticles.find(article => article.briefId === item.guideId)!
  return {
    ...guide,
    utilityId: item.id,
    slug: item.slug,
    tool: item.kind,
    title: item.name,
    takeaway: item.purpose,
    toolConfig: { name: item.name, purpose: item.purpose, limit: item.limit, ...(item.table ? { table: item.table } : {}) },
  }
})
