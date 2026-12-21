// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { auditSource } from './ds-audit.mjs';
import { appRoutes, byApp, loadApps, shotsArgs } from '../.storybook/ds-lens/gate.mjs';
import { inScope, readChanges, rebase } from '../.storybook/ds-lens/git-changes.mjs';

describe('ds-audit --forbid-import', () => {
  const imports = (src, file, forbid) => auditSource(src, file, new Set(), { forbid, root: '/repo' }).restrictedImports.map((f) => [f.line, f.value]);

  it('flags the other app\'s library by package, alias or relative path, and nothing else', () => {
    const src = "import { Button } from '@crrt/ui/components/button'\nimport tokens from '../../../packages/ui/src/tokens/tokens.css?raw'\nimport '../../packages/ui/.storybook/ds-lens/app.js'\nconst m = import('@crrt/ui')\nimport { Badge } from '@crrt/uikit'";
    expect(imports(src, '/repo/apps/landing/legal/Page.tsx', ['packages/ui/src', '@crrt/ui'])).toEqual([[1, '@crrt/ui/components/button'], [2, '../../../packages/ui/src/tokens/tokens.css?raw'], [4, '@crrt/ui']]);
    expect(imports("export { Surface } from '../../src/design-system'\nimport { x } from '@widget/design-system/theme'", '/repo/apps/dashboard/App.tsx', ['src/design-system', '@widget/design-system'])).toEqual([[1, '../../src/design-system'], [2, '@widget/design-system/theme']]);
  });

  it('reads static backtick specifiers and skips templates', () => {
    expect(imports("const a = import(`@crrt/ui/components/button`)\nconst b = import(`@crrt/ui/${name}`)", '/repo/apps/landing/App.tsx', ['@crrt/ui'])).toEqual([[1, '@crrt/ui/components/button']]);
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

  it('gives each app\'s lens only its own UI files, and no lens run for a .ts-only change', () => {
    const changed = ['apps/dashboard/App.tsx', 'apps/dashboard/lib/api.ts', 'packages/ui/landing/button.stories.tsx', 'apps/landing/lib/re.ts'];
    const groups = new Map(byApp(changed, apps).map(([app, files]) => [app.name, files]));
    const only = (args) => args.flatMap((a, i) => (args[i - 1] === '--only' ? [a] : []));
    expect(only(shotsArgs(dashboard, groups.get('dashboard'), 'http://localhost:1', 'HEAD', ['/']))).toEqual(['apps/dashboard/App.tsx']);
    expect(only(shotsArgs(landing, groups.get('landing'), 'http://localhost:2', 'HEAD', ['/']))).toEqual(['packages/ui/landing/button.stories.tsx']);
    expect(shotsArgs(landing, ['apps/landing/lib/re.ts'], 'http://localhost:2', 'HEAD', ['/'])).toBeNull();
    // shots.mjs's filter: exact paths stay exact (the dashboard run never reads the landing story under packages/ui/).
    expect(['apps/dashboard/App.tsx', 'packages/ui/landing/button.stories.tsx', 'apps/dashboard/lib/api.ts'].filter((f) => inScope(f, ['apps/dashboard/App.tsx']))).toEqual(['apps/dashboard/App.tsx']);
    expect(inScope('packages/ui/landing/button.stories.tsx', ['packages/ui/'])).toBe(true);
    expect(inScope('apps/dashboard/App.tsx.bak', ['apps/dashboard/App.tsx'])).toBe(false);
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

describe('readChanges', () => {
  it('counts a move into another app as new there, reads quoted and untracked names, and filters before reading', () => {
    const repo = mkdtempSync(join(tmpdir(), 'ds-changes-'));
    const git = (...a) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]);
    git('init', '-q');
    mkdirSync(join(repo, 'apps/dashboard'), { recursive: true });
    mkdirSync(join(repo, 'apps/landing'), { recursive: true });
    writeFileSync(join(repo, 'apps/dashboard/Card.tsx'), 'export const Card = () => <div />\n');
    writeFileSync(join(repo, 'apps/landing/a "b".tsx'), 'export const A = 1\n');
    git('add', '.'); git('commit', '-qm', 'init');
    git('mv', 'apps/dashboard/Card.tsx', 'apps/landing/Card.tsx');
    writeFileSync(join(repo, 'apps/landing/a "b".tsx'), 'export const A = 2\n');
    writeFileSync(join(repo, 'apps/landing/new file.tsx'), 'export const B = 1\n');
    const cwd = process.cwd();
    process.chdir(repo);
    try {
      const all = readChanges('HEAD');
      expect(Object.keys(all.files).sort()).toEqual(['apps/landing/Card.tsx', 'apps/landing/a "b".tsx', 'apps/landing/new file.tsx']);
      expect(all.files['apps/landing/Card.tsx'].ranges).toEqual([[1, 1]]);
      expect(all.files['apps/landing/a "b".tsx'].text).toBe('export const A = 2\n');
      expect(Object.keys(readChanges('HEAD', (f) => f.startsWith('apps/dashboard/')) ?? {})).toEqual([]);
    } finally { process.chdir(cwd); }
  });
});

describe('ds-audit icon-button-label', () => {
  const unlabelled = (src) => auditSource(src, 'x.tsx', new Set(['Button'])).unlabelledIcons.map((f) => [f.line, f.tag]);

  it('flags an icon-only button without a name, with or without icon props', () => {
    expect(unlabelled('<Button onClick={f}>\n  <XIcon className="size-4" />\n</Button>\n<button><Trash2Icon/></button>')).toEqual([[1, 'Button'], [4, 'button']]);
  });

  it('passes a named or labelled button', () => {
    expect(unlabelled('<Button aria-label="Close"><XIcon /></Button><Button><XIcon /> Close</Button><Button><XIcon /><span className="sr-only">Close</span></Button>')).toEqual([]);
  });
});
