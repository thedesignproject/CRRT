/** The self-contained widget build that jsDelivr serves straight from npm (widget 0.3.30+).
 * Pinned to major 0 so sites get fixes but never a breaking release without changing the tag. */
export const WIDGET_SCRIPT_URL = 'https://cdn.jsdelivr.net/npm/@thedesignproject/crrt@0/dist/crrt.js'

/** One tag that installs the widget on any site, with or without React. */
export function scriptTag(projectId: string) {
  return `<script src="${WIDGET_SCRIPT_URL}" data-project="${projectId}" defer></script>`
}

/** The one prompt a coding agent needs to install the widget for this project, on React or any other site. */
export function setupPrompt(projectId: string) {
  return `Set up CRRT visual feedback in this site.

If it uses React:
1. Install @thedesignproject/crrt with the project's package manager.
2. Render <FeedbackWidget projectId="${projectId}" /> once at the root so it shows on every page. Check package.json for the framework: in Next.js App Router, wrap it in a client component inside <body> in app/layout.tsx.
3. If the app owns light/dark theme state, pass it to the theme prop. Otherwise leave theme out.

If it doesn't use React (Astro, static HTML, WordPress or similar), add this tag to the <head> of the shared layout so it loads on every page, and don't add React:
${scriptTag(projectId)}
In Astro, keep the tag as written. If the site uses View Transitions, add data-astro-rerun to it.

Then add a note to AGENTS.md: "Review feedback for this app lives in CRRT, project ${projectId}."

Follow the existing conventions. Don't refactor unrelated code.`
}
