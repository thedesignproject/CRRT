# PostHog web analytics

The SDK loads asynchronously only when configured. Identity changes and product events are queued in order during loading; a failed SDK download disables analytics without interrupting the app.

The landing site and dashboard initialize PostHog from `apps/posthog.ts` in production builds when both environment variables are present. Development, tests, and server rendering do not send events. Missing configuration or SDK failures leave product actions working.

## Configure Vercel before merging

In the `crrt.ai` Vercel project, open Settings → Environment Variables and add these values for **Production**:

| Variable | Value |
| --- | --- |
| `VITE_POSTHOG_KEY` | Public project token from PostHog project **705236** |
| `VITE_POSTHOG_HOST` | `https://us.i.posthog.com` |

Use the project token, not a personal API key. These values are compiled into browser bundles. A new deployment is required after changing them. Keep local `.env` files out of Git.

For Preview analytics, configure a separate PostHog test project in Vercel's Preview environment to avoid mixing QA traffic into production reports. Local production previews also send events when supplied with a token; use the test project for those builds.

After review and merge to `trunk`, the existing GitHub deployment workflow builds and deploys production to Vercel.

## Verify after deployment

1. Visit `https://crrt.ai` without an analytics blocker, then navigate to another page.
2. Open PostHog project **705236** and confirm fresh `$pageview` events with the correct URL. Client-side history changes are tracked too.
3. Sign in to the dashboard; confirm the authenticated user ID is identified. Sign out and confirm the identity resets.
4. Perform a successful product action, such as copying the agent setup prompt, and confirm its event arrives.

The integration records pageviews, unhandled browser errors, and explicit events for demo starts, project creation/invites, feedback review/completion, agent handoffs, external work creation, GitHub/Linear connection, and checkout starts. Explicit events omit feedback text, prompts, and AI completions. Authenticated identity includes user ID and email. Interaction autocapture and structured browser logging are disabled to avoid collecting private feedback text or raw page URLs.

Before events are sent, `apps/clean-url.ts` cleans every page address in them, the same way as for Google Analytics and Speed Insights. This covers URL, referrer, link and path properties, including initial, session-entry and previous-page versions, and addresses inside error messages and other text, encoded or not. Document, share and recording keys, query strings, fragments and anything after an encoded `?` or `#` are removed; other sites are reduced to their origin; an address that cannot be read is left empty. Ordinary page paths remain available for analytics. PostHog records campaign tags as separate properties, so they are not kept in addresses; a tag that could hold an address (any of `/ \ ? # = @` or an encoded character) is left empty. In text, a word holding an address may be shortened or normalized, and one that cannot be decoded is dropped. Serialized DOM chains and captured element text are discarded as an additional safeguard.

Feature flags, session replay, conversations and log capture are turned off in code because they send page addresses without passing through that cleaning. Surveys that rely on targeting flags do not appear either. Turning any of them on in PostHog's project settings has no effect; clean their addresses first if one is needed.

Dashboard: https://us.posthog.com/project/705236/dashboard/2293290
