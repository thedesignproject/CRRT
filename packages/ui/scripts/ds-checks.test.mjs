// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { auditSource } from './ds-audit.mjs';
import { appRoutes, byApp, loadApps } from '../.storybook/ds-lens/gate.mjs';
import { rebase } from '../.storybook/ds-lens/git-changes.mjs';

describe('ds-audit --forbid-import', () => {
  const imports = (src, file, forbid) => auditSource(src, file, new Set(), { forbid, root: '/repo' }).restrictedImports.map((f) => [f.line, f.value]);

  it('flags the other app\'s library by package, alias or relative path, and nothing else', () => {
    const src = "import { Button } from '@crrt/ui/components/button'\nimport tokens from '../../../packages/ui/src/tokens/tokens.css?raw'\nimport '../../packages/ui/.storybook/ds-lens/app.js'\nconst m = import('@crrt/ui')\nimport { Badge } from '@crrt/uikit'";
    expect(imports(src, '/repo/apps/landing/legal/Page.tsx', ['packages/ui/src', '@crrt/ui'])).toEqual([[1, '@crrt/ui/components/button'], [2, '../../../packages/ui/src/tokens/tokens.css?raw'], [4, '@crrt/ui']]);
    expect(imports("export { Surface } from '../../src/design-system'\nimport { x } from '@widget/design-system/theme'", '/repo/apps/dashboard/App.tsx', ['src/design-system', '@widget/design-system'])).toEqual([[1, '../../src/design-system'], [2, '@widget/design-system/theme']]);
  });

  it('is off without --forbid-import', () => {
    expect(imports("import { Button } from '@crrt/ui'", '/repo/apps/landing/App.tsx', [])).toEqual([]);
  });
});

describe('ds-gate apps', () => {
  const apps = loadApps();
  const [dashboard, landing] = ['dashboard', 'landing'].map((n) => apps.find((a) => a.name === n));

  it('sorts changed files into apps by the longest prefix and drops files in no app', () => {
    const groups = byApp(['apps/dashboard/App.tsx', 'packages/ui/src/crrt/pin.tsx', 'packages/ui/landing/badge.stories.tsx', 'src/design-system/styles.css', 'src/components/FeedbackWidget/index.tsx'], apps);
    expect(groups.map(([app, files]) => [app.name, files])).toEqual([
      ['dashboard', ['apps/dashboard/App.tsx', 'packages/ui/src/crrt/pin.tsx']],
      ['landing', ['packages/ui/landing/badge.stories.tsx', 'src/design-system/styles.css']],
    ]);
  });

  it('maps landing files to their pages, skipping pages that need data', () => {
    expect(appRoutes(landing, ['apps/landing/legal/PrivacyPage.tsx', 'apps/landing/resources/ResourcesIndex.tsx', 'apps/landing/sections/Pricing.tsx', 'apps/landing/product-audit/ProductAuditWorkspace.tsx'])).toEqual({ routes: ['/privacy', '/resources', '/'], skipped: ['apps/landing/product-audit/ProductAuditWorkspace.tsx'] });
    expect(appRoutes(dashboard, ['apps/dashboard/App.tsx'])).toEqual({ routes: ['/'], skipped: [] });
  });

  it('names files under an app\'s root the way its dev server does', () => {
    const changes = { since: 'HEAD', files: { 'apps/landing/App.tsx': { status: 'added' }, 'src/design-system/theme.tsx': { status: 'added' } } };
    expect(Object.keys(rebase(changes, 'apps/landing').files)).toEqual(['App.tsx', 'src/design-system/theme.tsx']);
    expect(rebase(changes, '')).toBe(changes);
  });
});
