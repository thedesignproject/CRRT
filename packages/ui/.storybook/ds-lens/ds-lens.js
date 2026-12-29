// ds-lens: shows, on the rendered page, what is built from the design system and what isn't.
// Zero dependencies. Needs a React development build (component names and owners are
// stripped from production builds); other frameworks get a clear "not supported" note.
//
//   const lens = mountLens({ root: '#storybook-root', components: ['Button', ...] });
//   lens.refresh(); lens.destroy();
//
// Without `components` or `manifest`, it loads the Storybook components manifest from
// ./manifests/components.json (served by `storybook dev` and `storybook build`).
// In the app, app.js passes the generated components.json as `manifest`.
//
// The code is in core/: scan.mjs reads the page, panel.mjs draws the panel, prompt.mjs writes the
// agent prompt; rules, colours, manifest and source hold what they share. This file is the entry point.
export { KINDS, placeholderIn, guessHint, libraryEquivalent, colourOverride } from './core/rules.mjs';
export { parseRgb, toHex, onToken, gradientColours, nearestToken } from './core/colours.mjs';
export { agentPrompt, grade } from './core/prompt.mjs';
export { componentNames, withIndex, libraryEntries, entryFile, storyIds, componentFileNames, componentFiles } from './core/manifest.mjs';
export { sourcePath, sameSource, isServer, mapSections, sectionFile, positionOf } from './core/source.mjs';
export { scan, fittingComponent } from './core/scan.mjs';
export { mountLens, placePins } from './core/panel.mjs';
