import { injectSpeedInsights } from '@vercel/speed-insights'
import { cleanAddress } from './clean-url'

// Collect real production traffic, without loading Vercel's script in local
// builds, Lighthouse audits, or PR previews (the free quota is shared by team).
if (import.meta.env.PROD && !import.meta.env.SSR && location.hostname === 'crrt.ai') {
  injectSpeedInsights({
    framework: 'react',
    // Every event needs a page address, so one that cannot be read is reported as the site.
    beforeSend: event => ({ ...event, url: cleanAddress(event.url) || location.origin, route: event.route && cleanAddress(event.route) }),
  })
}
