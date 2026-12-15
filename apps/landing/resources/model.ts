export type ResourceToolKind = 'contrast' | 'units' | 'feedback' | 'hex-rgb' | 'similar-colors' | 'type-scale' | 'spacing' | 'token-diff' | 'overlay' | 'crop' | 'state-matrix' | 'stress-text' | 'annotator'
/** The original three tools live in ResourceTool; every other kind renders through ExtendedResourceTools. */
export const isCoreTool = (kind: ResourceToolKind) => kind === 'contrast' || kind === 'units' || kind === 'feedback'
export const resourceTracks = [
  { id: 'design-systems', label: 'Design systems', description: 'Give every screen the same set of rules.', detail: 'Tokens, components, and consistency as your product grows.', figure: 'Exploded' },
  { id: 'agentic-workflows', label: 'Agentic workflows', description: 'Turn a sharp eye into a shipped fix.', detail: 'Clear feedback, bounded changes, and a review you can trust.', figure: 'Branches' },
  { id: 'ai-prototyping', label: 'AI prototyping', description: 'Get past the first good-looking screen.', detail: 'Build and refine real flows with Lovable and v0.', figure: 'Laptop' },
] as const

export type ResourceTrack = typeof resourceTracks[number]['id']
export type ResourceSection = {
  id: string
  title: string
  paragraphs: string[]
  items?: string[]
  code?: string
}
export type ResourceToolConfig = {
  name: string
  purpose: string
  limit: string
  table?: { title: string; columns: string[]; rows: string[][] }
}
export type Resource = {
  slug: string
  track: ResourceTrack
  title: string
  seoTitle: string
  description: string
  answer: string
  takeaway: string
  sections: ResourceSection[]
  questions: { question: string; answer: string }[]
  sources: { label: string; href: string }[]
  related: string[]
  tool?: ResourceToolKind
  briefId?: number
  utilityId?: number
  toolConfig?: ResourceToolConfig
  // ISO date the page went live. Pages from the first release use resourceDate.
  published?: string
  // Cards for the related links, so a page does not need the whole catalog to render them.
  relatedCards?: ResourceSummary[]
}

export const resourceDate = '2026-11-02'
export const resourceAuthor = { '@type': 'Organization', name: 'CRRT', url: 'https://crrt.ai/' }

export type ResourceSummary = Omit<Resource, 'answer' | 'sections' | 'questions' | 'sources' | 'related' | 'seoTitle' | 'briefId' | 'utilityId' | 'toolConfig' | 'published' | 'relatedCards'> & { minutes: number }

export const resourcePath = (resource: Pick<Resource, 'slug'>) => `/resources/${resource.slug}`

export function resourceMinutes(resource: Resource) {
  const text = [resource.answer, ...resource.sections.flatMap(section => [section.title, ...section.paragraphs, ...(section.items ?? []), section.code ?? '']), ...resource.questions.flatMap(item => [item.question, item.answer])].join(' ')
  return Math.max(1, Math.ceil(text.split(/\s+/).length / 200))
}

export function resourceSummary(resource: Resource): ResourceSummary {
  const { answer, sections, questions, sources, related, seoTitle, briefId, utilityId, toolConfig, published, relatedCards, ...card } = resource
  return { ...card, minutes: resourceMinutes(resource) }
}
