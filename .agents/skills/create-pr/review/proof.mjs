import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const marker = digest => '<!-- ui-change ' + digest + ' -->';
const actions = item => ['before', 'after', 'interactive'].filter(key => item[key]);
const label = item => item.id.replaceAll('-', ' ').replace(/^./, c => c.toUpperCase());

// Walk only the MP4 container headers. We need the movie duration, not a video decoder.
export function duration(bytes) {
  function find(data, type) {
    for (let i = 0; i + 8 <= data.length;) {
      const size = data.readUInt32BE(i);
      if (size < 8 || size > data.length - i) break;
      if (data.toString('ascii', i + 4, i + 8) === type) return data.subarray(i + 8, i + size);
      i += size;
    }
    throw Error('Expected an MP4 with a movie header');
  }
  const header = find(find(bytes, 'moov'), 'mvhd');
  const wide = header[0] === 1;
  const ticks = wide ? Number(header.readBigUInt64BE(24)) : header.readUInt32BE(16);
  return ticks / header.readUInt32BE(wide ? 20 : 12);
}

export function checkFile(bytes, kind) {
  if (!bytes.length || bytes.length > 10_000_000) throw Error('Use a nonempty attachment under 10 MB');
  if (kind === 'interactive') {
    const seconds = duration(bytes);
    if (!(seconds > 0 && seconds <= 60)) throw Error('Keep the interaction recording within 60 seconds');
  } else if (bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    throw Error('Expected a PNG screenshot');
  }
  return sha(bytes);
}

export function proof({pages: all, digest, views}, dir, focus) {
  const pages = all.filter(p => p.before || p.after), listed = all.filter(p => !p.before && !p.after);
  const primary = focus || pages.find(p => p.interactive)?.id || pages[0]?.id;
  const ordered = [...pages].sort((a, b) => Number(b.id === primary) - Number(a.id === primary));
  if (!ordered.length || ordered[0].id !== primary) throw Error('Choose a changed page as the focus');
  const lines = ['## See the change', '', marker(digest)];
  if (views) lines.push('<!-- ui-views ' + Buffer.from(JSON.stringify(views)).toString('base64') + ' -->');
  const files = [];
  for (const [index, item] of ordered.entries()) {
    const refs = {};
    if (index === 0 && pages.length > 1) lines.push('', '### ' + label(item), '');
    if (index === 1) {
      const rest = pages.length - 1;
      lines.push('', '<details>', '<summary>See ' + rest + ' more ' + (rest === 1 ? 'page' : 'pages') + '</summary>', '');
    }
    if (index > 0) lines.push('', '<details>', '<summary>' + label(item) + '</summary>', '');
    for (const kind of actions(item)) {
      const video = kind === 'interactive';
      const path = dir + '/' + item.id + (video ? '.mp4' : '-' + kind + '.png');
      const hash = checkFile(readFileSync(path), kind);
      lines.push('<!-- proof ' + item.id + ' ' + kind + ' ' + hash + ' -->');
      files.push(path);
      refs[kind] = '![' + (video ? '' : label(item) + ' ' + kind) + '](' + path + ')';
    }
    lines.push('');
    if (item.before && item.after) lines.push('Before | After', '--- | ---', refs.before + ' | ' + refs.after);
    else lines.push(refs.after || refs.before);
    if (refs.interactive) lines.push('', refs.interactive);
    else if (item.reason) lines.push('', '_No recording: ' + item.reason + '_');
    if (index > 0) lines.push('', '</details>');
  }
  if (pages.length > 1) lines.push('', '</details>');
  if (listed.length) lines.push('', '**Not captured:**', '', ...listed.map(p => '- ' + label(p) + ': ' + p.reason));
  if (files.length > 50) throw Error('More than 50 files. Split into smaller reviewable changes before uploading.');
  return { markdown: lines.join('\n') + '\n', files };
}

export function verify(plan, body, media) {
  if (!plan.pages.length) return;
  if (!body.includes(marker(plan.digest))) throw Error('Missing or outdated visuals. Run create-pr or pr-evidence for the current UI changes.');
  const used = new Set();
  for (const item of plan.pages) {
    for (const kind of actions(item)) {
      const prefix = '<!-- proof ' + item.id + ' ' + kind + ' ';
      const hash = body.split(prefix)[1]?.split(' -->')[0];
      const key = item.id + ' ' + kind;
      if (!hash || !media.has(hash)) throw Error('Missing or changed attachment for ' + key);
      if (used.has(hash)) throw Error('Repeated evidence for ' + key + '. Capture the affected state.');
      used.add(hash);
      checkFile(media.get(hash), kind);
    }
  }
}

// Compose a draft, never rewrite the source template. Own only the delimited preview.
const begin = '<!-- agentic-ds:preview:start -->';
const end = '<!-- agentic-ds:preview:end -->';
export function compose(body, markdown) {
  const nl = body.includes('\r\n') ? '\r\n' : '\n';
  const block = text => [begin,text.trim().replace(/\r?\n/g,nl),end].join(nl);
  if (body.includes(begin) || body.includes(end)) {
    const from = body.indexOf(begin), to = body.indexOf(end);
    if (from < 0 || to < from || from !== body.lastIndexOf(begin) || to !== body.lastIndexOf(end)) {
      throw Error('Ambiguous preview boundaries. Preserve the author’s edits and inspect the draft.');
    }
    const old = body.slice(from,to);
    const next = old.includes('## See the change') ? markdown : markdown.replace(/^## See the change\s*/, '');
    return body.slice(0,from) + block(next) + body.slice(to+end.length);
  }
  if (body.includes('<!-- ui-change ')) throw Error('Existing preview without boundaries. Update it manually.');
  let fence;
  const headings = [];
  for (const match of body.matchAll(/^.*$/gm)) {
    const line = match[0].trim();
    const tick = line.match(/^([~\x60]{3,})/)?.[1];
    if (tick) { if (!fence) fence = tick; else if (tick.startsWith(fence)) fence = null; continue; }
    if (fence) continue;
    const title = line.match(/^#{1,6}\s+(.+)/)?.[1]?.replace(/[*_:]/g,'').trim();
    if (title) headings.push({title,index:match.index});
  }
  const slot = headings.find(h => /^(?:screenshots?|visuals?|before\s*(?:\/|and|&)\s*after|see the change|ui preview)(?:\s.*)?$/i.test(h.title));
  const checklist = headings.find(h => /\bchecklist\b/i.test(h.title));
  const at = slot ? (headings[headings.indexOf(slot)+1]?.index ?? body.length) : (checklist?.index ?? body.length);
  const prefix = body.slice(0,at);
  const gap = !prefix || prefix.endsWith(nl+nl) ? '' : prefix.endsWith(nl) ? nl : nl+nl;
  return prefix + gap + block(slot ? markdown.replace(/^## See the change\s*/, '') : markdown) +
    (at < body.length ? nl+nl : nl) + body.slice(at);
}
