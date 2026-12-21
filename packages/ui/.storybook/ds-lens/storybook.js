// Storybook wiring for ds-lens: a toolbar toggle, Alt+Shift+L, and ?globals=dsLens:on.
//
//   // .storybook/preview.tsx
//   import { withDsLens, dsLensGlobalTypes } from './ds-lens/storybook.js';
//   const preview = { decorators: [withDsLens], globalTypes: dsLensGlobalTypes, … };
//   // A second library's Storybook: parameters: { dsLens: { quick: 'components.landing.json' } } (its list, next to this file)
//
// Storybook's preview hooks are imported under other names: they aren't React hooks, and
// the React rules-of-hooks lint rule would otherwise reject them inside a decorator.
import { useEffect as sbEffect, useGlobals as sbGlobals } from 'storybook/preview-api';
import { mountLens } from './ds-lens.js';

// A variable, not a literal: bundlers turn new URL('<literal>', import.meta.url) into a build-time asset,
// which fails (webpack) or warns (Vite) before components.json has been generated.
const QUICK = 'components.json';

let lens = null;
let toggle = null;
let subject = 'page';
let entryId = null;

// A library component's own story (its meta has a `component`) is judged on its colours and text only:
// raw elements and custom drawing are that component's job. Page patterns, screens and stories without a
// component get the full check and a score.
export const subjectOf = (context) =>
  context.component && !context.tags?.includes('page-pattern') && !/^screens?-/.test(context.id || '') ? 'component' : 'page';

// Registered once at load (not in an effect, which Storybook runs a moment after the
// story appears), in the capture phase so Storybook's own key handling can't swallow it.
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => {
    if (e.altKey && e.shiftKey && e.code === 'KeyL' && toggle) {
      e.preventDefault();
      toggle();
    }
  }, true);
}

// No default value: "off" is the unset state, so the toolbar button looks inactive.
export const dsLensGlobalTypes = {
  dsLens: {
    // Also the button's accessible name, so keep it short.
    description: 'Design system lens',
    toolbar: {
      title: 'Lens',
      icon: 'eye',
      items: [
        { value: 'on', title: 'Lens on', icon: 'eye' },
        { type: 'reset', title: 'Lens off', icon: 'eyeclose' },
      ],
      dynamicTitle: true,
    },
  },
};

export function withDsLens(Story, context) {
  const [globals, updateGlobals] = sbGlobals();
  // Only on story pages; docs pages hold many stories at once.
  const on = globals.dsLens === 'on' && context.viewMode === 'story';
  const turnOff = () => updateGlobals({ dsLens: undefined });
  toggle = () => (globals.dsLens === 'on' ? turnOff() : updateGlobals({ dsLens: 'on' }));
  subject = subjectOf(context);
  entryId = context.componentId;

  sbEffect(() => {
    if (!on) {
      lens?.destroy();
      lens = null;
      return;
    }
    if (!lens || !document.getElementById('ds-lens')) lens = mountLens({ root: '#storybook-root', onClose: turnOff, quickManifestUrl: new URL(context.parameters?.dsLens?.quick ?? QUICK, import.meta.url).href, subject: () => subject, entryId: () => entryId });
    else lens.refresh();
  }, [on, context.id]);

  return Story();
}
