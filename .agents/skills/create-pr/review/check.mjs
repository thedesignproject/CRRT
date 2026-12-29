import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { comparison, plan } from './plan.mjs';
import { verify } from './proof.mjs';

const { pull_request: pr, repository } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
const diff = comparison(pr.base.sha, pr.head.sha);
if (!diff.files.length) {
  console.log('No UI change. No evidence needed.');
  process.exit(0);
}

// This runs in Node on GitHub Actions, outside the application API.
const { fetch: request } = globalThis;
async function github(path) {
  const response = await request('https://api.github.com/repos/' + repository.full_name + path, {
    headers: { authorization: 'Bearer ' + process.env.GITHUB_TOKEN, accept: 'application/vnd.github.full+json' },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error('Cannot read PR or preview comments: ' + response.status);
  return response.json();
}

// Only use GitHub's rendering of the current PR or a marked comment from its author.
const current = await github('/pulls/' + pr.number);
if (current.head.sha !== pr.head.sha) throw Error('PR updated. Use the newer run.');
let preview = current;
const marked = /<!--\s*(?:ui-change|ui-views|proof|agentic-ds:preview)\b/.test(current.body ?? '');
if (!marked && current.user?.id && current.comments !== 0) {
  const comments = await github('/issues/' + pr.number + '/comments?per_page=100&sort=created&direction=desc');
  preview = comments.filter(c => c.user?.id === current.user.id &&
    c.body?.startsWith('<!-- agentic-ds:preview-comment -->')).sort((a,b) => b.id-a.id)[0] ?? current;
}
if (!marked && preview === current && process.env.UI_EVIDENCE_STRICT === 'false') {
  console.log('::warning::UI files changed without a preview. Use create-pr or pr-evidence to add screenshots and a walkthrough.');
  process.exit(0);
}
const {body, body_html} = preview;
// Never pass the token to media requests or print temporary access URLs.
const encoded = body?.match(/<!-- ui-views ([a-zA-Z0-9+/=]+) -->/)?.[1];
const expected = plan(diff, encoded && JSON.parse(Buffer.from(encoded, 'base64').toString()));
const media = new Map();
const allowed = url => !url.username && !url.password &&
  (['https://private-user-images.githubusercontent.com', 'https://user-attachments.githubusercontent.com'].includes(url.origin)
   || (url.origin === 'https://github.com' && url.pathname.startsWith('/user-attachments/assets/')));
const sources = [...(body_html || '').matchAll(/<(?:img|video)\b[^>]*?\ssrc="([^"]+)"/gi)].map(m => m[1].replaceAll('&amp;', '&'));
if (sources.length > 55) throw Error('Too many attachments to inspect');
for (const source of sources) {
  const url = new URL(source, 'https://github.com');
  if (!allowed(url)) continue;
  try {
    const options = { redirect: 'manual', signal: AbortSignal.timeout(15000) };
    let result = await request(url, options);
    if (result.status >= 300 && result.status < 400 && result.headers.has('location')) {
      const destination = new URL(result.headers.get('location'), url);
      if (!allowed(destination)) continue;
      result = await request(destination, options);
    }
    if (!result.ok) continue;
    const chunks = [];
    let size = 0;
    for await (const chunk of result.body) {
      size += chunk.length;
      if (size > 10_000_000) throw Error('Attachment too large');
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    media.set(createHash('sha256').update(bytes).digest('hex'), bytes);
  } catch { throw Error('Could not read a GitHub attachment. Check access and try again.'); }
}
verify(expected, body || '', media);
console.log('Verified evidence for ' + expected.pages.length + ' page(s), including collapsed previews.');
