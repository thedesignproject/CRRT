#!/usr/bin/env node
// Asks a running Storybook's MCP what an agent would see and checks it: the docs tools exist,
// every component's docs open, snippets don't import from a package that can't be installed,
// and each component has a full one-line summary. No dependencies.
//   node scripts/mcp-check.mjs [--url http://localhost:6006] [--package <dir with package.json>]
//     (without --url: the port in package.json's storybook script, else 6006)
//   node scripts/mcp-check.mjs --list | --list-stories | --show <id> | --show-story <story id>
//     print what docs-list, docs-list with story ids, docs-show or docs-show-story gives agents: the same
//     server's replies, for agents whose session has no MCP connection (Storybook started mid-session, say)
// Exit 1 on a failure; warnings don't fail.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

/** `- Name (id): summary` lines of docs-list's Components section. */
export function listEntries(text) {
  const section = text.split(/^# /m).find((s) => s.startsWith('Components')) ?? '';
  return section.split(/\n(?=- )/).flatMap((chunk) => {
    // Greedy name: a display name may itself end in "(something)".
    const m = /^- (.+) \(([\w-]+)\)(?::\s*([\s\S]*))?$/.exec(chunk.trim());
    return m ? [{ name: m[1], id: m[2], summary: (m[3] ?? '').trim() }] : [];
  });
}

/** Module specifiers imported by the code blocks of a docs-show reply. */
export function importedModules(text) {
  return [...new Set([...text.matchAll(/^import\s[^;]*?from\s*['"]([^'"]+)['"]/gm)].map((m) => m[1]))];
}

/** Manifest entry ids of page patterns: stories tagged `page-pattern` in Storybook's index.json. */
export function patternIds(index) {
  return new Set(Object.values(index?.entries ?? {}).filter((e) => e.tags?.includes('page-pattern')).map((e) => e.id.split('--')[0]));
}

/** Problems for one component: [level, message] pairs. `ownPackage` is set when its name can't be imported. */
export function checkEntry(entry, docs, { ownPackage, patterns = new Set() } = {}) {
  const out = [];
  if (ownPackage && importedModules(docs).includes(ownPackage)) out.push(['fail', `snippets import from '${ownPackage}', this repo's package name, which nothing can install; add the agent-manifest.mjs hook (setup step 4.5)`]);
  // Screens and page patterns aren't library components; the lens and ds-audit skip screens- ids too.
  if (!patterns.has(entry.id) && !/^screens?-/.test(entry.id) && (!entry.summary || entry.summary.endsWith('...'))) out.push(['warn', 'no @summary: docs-list cuts its description short']);
  return out;
}

/** The port package.json's storybook script passes (`-p 6632`, `--port=6632`), else Storybook's 6006. */
export function storybookPort(dir = '.') {
  try { return /(?:-p|--port)[ =](\d+)/.exec(JSON.parse(readFileSync(join(resolve(dir), 'package.json'), 'utf8')).scripts?.storybook ?? '')?.[1] ?? '6006'; } catch { return '6006'; }
}

async function main() {
  const { values } = parseArgs({ options: { url: { type: 'string' }, package: { type: 'string', default: '.' }, list: { type: 'boolean' }, 'list-stories': { type: 'boolean' }, show: { type: 'string' }, 'show-story': { type: 'string' } } });
  values.url ??= `http://localhost:${storybookPort(values.package)}`;
  const base = values.url.replace(/\/(mcp)?\/?$/, '');
  const endpoint = `${base}/mcp`;
  const pkg = JSON.parse(readFileSync(join(resolve(values.package), 'package.json'), 'utf8'));
  // An app (no main, module or exports) can't be imported by its package name.
  const ownPackage = pkg.main || pkg.module || pkg.exports ? undefined : pkg.name;

  let session, id = 0;
  async function call(method, params) {
    const res = await fetch(endpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(60_000),
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(session ? { 'Mcp-Session-Id': session } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }),
    });
    if (!res.ok) throw new Error(`${method}: HTTP ${res.status}`);
    session = res.headers.get('mcp-session-id') ?? session;
    const body = await res.text();
    const json = body.trimStart().startsWith('{') ? body : body.split('\n').find((l) => l.startsWith('data: '))?.slice(6);
    const msg = JSON.parse(json ?? 'null');
    if (!msg || msg.error) throw new Error(`${method}: ${JSON.stringify(msg?.error ?? 'no reply')}`);
    return msg.result;
  }
  const text = (result) => (result.content ?? []).map((c) => c.text ?? '').join('\n');

  try {
    await call('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'agentic-ds-mcp-check', version: '1' } });
  } catch (error) {
    console.error(`✗ No MCP at ${endpoint} (${error.cause?.code ?? error.message}). Start Storybook first.`);
    process.exit(1);
  }
  const tools = (await call('tools/list', {})).tools.map((t) => t.name);
  const missing = ['docs-list', 'docs-show', 'docs-show-story'].filter((t) => !tools.includes(t));
  if (missing.length) {
    console.error(`✗ MCP has no ${missing.join(', ')} (tools: ${tools.join(', ')}). Needs Storybook ≥ 10.6 with features.componentsManifest.`);
    process.exit(1);
  }
  // Agents without an MCP client read the docs through these.
  const read = values.show ? { name: 'docs-show', arguments: { id: values.show } }
    : values['show-story'] ? { name: 'docs-show-story', arguments: { storyId: values['show-story'] } }
    : values.list || values['list-stories'] ? { name: 'docs-list', arguments: values['list-stories'] ? { withStoryIds: true } : {} } : null;
  if (read) {
    const reply = await call('tools/call', read);
    console.log(text(reply));
    if (reply.isError) process.exit(1);
    return;
  }
  const entries = listEntries(text(await call('tools/call', { name: 'docs-list', arguments: {} })));
  if (!entries.length) {
    console.error('✗ docs-list lists no components: no library component has a story in the manifest.');
    process.exit(1);
  }
  const patterns = patternIds(await fetch(`${base}/index.json`).then((r) => r.json()).catch(() => null));
  let fails = 0, warns = 0;
  for (const entry of entries) {
    const reply = await call('tools/call', { name: 'docs-show', arguments: { id: entry.id } });
    const problems = reply.isError ? [['fail', `docs-show failed: ${text(reply).slice(0, 200)}`]] : checkEntry(entry, text(reply), { ownPackage, patterns });
    for (const [level, message] of problems) {
      if (level === 'fail') fails++;
      else warns++;
      console.log(`${level === 'fail' ? '✗' : '!'} ${entry.name} (${entry.id}): ${message}`);
    }
  }
  const listed = entries.filter((e) => patterns.has(e.id)).length;
  const screens = entries.filter((e) => /^screens?-/.test(e.id)).length;
  if (!listed) { warns++; console.log('! no page patterns (stories tagged page-pattern) in docs-list'); }
  console.log(`${fails ? '✗' : '✓'} ${entries.length} entries (${entries.length - listed - screens} components, ${listed} page patterns${screens ? `, ${screens} screens` : ''}): ${fails} failed, ${warns} warnings`);
  process.exit(fails ? 1 : 0);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
