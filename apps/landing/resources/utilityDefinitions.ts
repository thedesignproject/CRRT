import { briefUtilities } from './brief.generated.ts'
import type { ResourceToolConfig, ResourceToolKind } from './model.ts'

type Tool = { kind: ResourceToolKind; slug: string; guideId: number; name?: string; purpose: string; limit: string; table?: ResourceToolConfig['table'] }

/**
 * Tools published from the brief, keyed by brief utility id. Each page carries the text of
 * `guideId`, the brief guide that answers the same search, so the two never compete.
 * Utilities 2, 6 and 18 are the original contrast, px/rem and feedback tools in content.ts.
 */
const tools: Record<number, Tool> = {
  1: { kind: 'hex-rgb', slug: 'hex-rgb-converter', guideId: 31, purpose: 'Convert opaque sRGB color notation while preserving channel values.', limit: 'Opaque three/six-digit HEX or integer RGB channels only; no alpha or gamut conversion.' },
  5: { kind: 'similar-colors', slug: 'similar-color-finder', guideId: 35, purpose: 'Highlight opaque color pairs within an explicit RGB channel-distance threshold.', limit: 'Euclidean RGB distance is a simple heuristic, not perceptual difference or contrast.' },
  7: { kind: 'type-scale', slug: 'type-scale-playground', guideId: 37, name: 'Type-scale and line-height playground', purpose: 'Compare heading size, body size, and body line height on editable sample content.', limit: 'The preview uses this page’s font; verify your actual project fonts and components.' },
  9: { kind: 'spacing', slug: 'spacing-scale-mapper', guideId: 39, purpose: 'Suggest the nearest scale value for each pixel measurement, show the difference, flag ties, and let you override each mapping.', limit: 'Nearest numeric distance does not determine the correct layout relationship.' },
  10: { kind: 'token-diff', slug: 'token-file-diff', guideId: 40, purpose: 'Compare supported JSON token structures for added, removed, and changed values.', limit: 'Primitive JSON and DTCG $value entries; group-level $type and other $ metadata are skipped, and aliases and consumers are not analyzed.' },
  11: { kind: 'overlay', slug: 'screenshot-overlay', guideId: 21, name: 'Screenshot overlay and before/after slider', purpose: 'Compare two local screenshots as an opacity overlay or a before/after divider.', limit: 'Images are fitted into a shared preview; different dimensions must be reconciled manually.' },
  13: { kind: 'crop', slug: 'image-crop-playground', guideId: 26, purpose: 'Preview a local image inside an adjustable container with fit and focal-position controls.', limit: 'The tool exports CSS settings, not a modified image or a production verification.' },
  16: { kind: 'state-matrix', slug: 'component-state-matrix', guideId: 45, purpose: 'Record reviewed and missing component states in an editable matrix.', limit: 'Review statuses are entered by you; the matrix does not test components automatically.',
    table: { title: 'Component state coverage', columns: ['State', 'Context / fixture', 'Status', 'Evidence / next action'], rows: ['Default', 'Focus', 'Invalid', 'Pending', 'Success', 'Long content', 'Narrow layout', 'Dark theme'].map(state => [state, '[Named example]', 'Not reviewed', '']) } },
  17: { kind: 'stress-text', slug: 'text-stress-test-generator', guideId: 84, purpose: 'Generate fictional long, empty, repeated, and unbroken content for layout review.', limit: 'Fixtures expose selected limits; they do not represent every language or customer dataset.' },
  19: { kind: 'annotator', slug: 'screenshot-annotator', guideId: 3, purpose: 'Load a local screenshot, adjust a rectangular marker, and add an exported note.', limit: 'Exports an SVG with the local raster embedded; no screenshot capture, upload, or automatic element selection.' },
}

export const utilityDefinitions = briefUtilities.filter(item => tools[item.id]).map(item => ({ ...item, ...tools[item.id], name: tools[item.id].name ?? item.name }))
