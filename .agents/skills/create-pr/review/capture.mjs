import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { localPlan, plan } from './plan.mjs';
import { localBrowser } from './browser.mjs';
import { walkthrough } from './pointer.mjs';
import { compose, proof } from './proof.mjs';

const diff = localPlan(process.argv[2]);
if (!diff.files.length) {
  console.log('No UI changes. Skip capture and attachments.');
  process.exit(0);
}
const flow = await import(pathToFileURL(resolve('.pr-preview/flow.mjs')).href);
const views = flow.views.map(({id, files, kind, interactive, shown, reason}) => ({id, files, kind, interactive, shown, reason}));
const { pages } = plan(diff, views);
if (pages.some(item => item.interactive) && !flow.demonstrate) throw Error('Supply demonstrate(page, id, pointer)');
const viewport = flow.viewport ?? { width: 1080, height: 720 };
const { chromium } = localBrowser() ?? {};
if (!chromium) throw Error('Run the create-pr browser setup for this checkout first');
const browser = await chromium.launch();
const out = mkdtempSync('.pr-preview/media-');
const scratch = mkdtempSync(join(tmpdir(), 'ui-review-'));

async function render(item, side) {
  const recording = side === 'walkthrough';
  const view = flow.views.find(v => v.id === item.id);
  const url = new URL(view[side === 'before' ? 'before' : 'after']);
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw Error('Use a local preview with sample data');
  }
  if (['3000','3001','6006','6106'].includes(url.port)) throw Error('Choose a free, non-reserved preview port');
  const context = await browser.newContext({
    viewport, reducedMotion: 'reduce', serviceWorkers: 'block', locale: 'en-US', timezoneId: 'UTC',
    ...(recording ? { recordVideo: { dir: scratch, size: viewport } } : {}),
  });
  const page = await context.newPage();
  const errors = [];
  page.setDefaultTimeout(5000);
  page.on('pageerror', e => errors.push(e.message));
  try {
    const response = await page.goto(url.href);
    if (!response?.ok() || new URL(page.url()).origin !== url.origin) throw Error('Check the preview for ' + item.id);
    await page.locator('body').waitFor();
    await page.evaluate(() => document.fonts.ready);
    if (!recording) {
      await flow.prepare?.(page, item.id, side);
      await page.screenshot({ path: out + '/' + item.id + '-' + side + '.png', animations: 'disabled', fullPage: true });
    } else {
      const pointer = await walkthrough(page);
      const video = page.video();
      const started = Date.now();
      await page.waitForTimeout(800);
      await flow.prepare?.(page, item.id, 'after', pointer);
      await flow.demonstrate(page, item.id, pointer);
      await page.waitForTimeout(1200);
      await context.close();
      if (Date.now() - started > 60000) throw Error('Shorten the walkthrough to under one minute.');
      const input = join(scratch, item.id + '.webm');
      await video.saveAs(input);
      execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-i', input, '-an', '-pix_fmt', 'yuv420p',
        '-c:v', 'libx264', '-crf', '22', '-movflags', '+faststart', out + '/' + item.id + '.mp4']);
    }
    if (errors.length) throw Error(errors.join(', '));
  } finally {
    await context.close();
  }
}

try {
  for (const item of pages) {
    if (item.before) await render(item, 'before');
    if (item.after) await render(item, 'after');
    if (item.interactive) await render(item, 'walkthrough');
  }
  const { markdown, files } = proof({pages, views, digest: diff.digest}, out, flow.focus);
  writeFileSync(join(out, 'preview.md'), markdown);
  if (process.argv[3]) {
    writeFileSync(join(out,'body.md'),compose(readFileSync(process.argv[3],'utf8'),markdown));
    console.log('Review ' + out + '/body.md and pass these flags to gh:');
  } else console.log('Review ' + out + '/preview.md and pass these flags to gh:');
  console.log(files.map(path => '--attach ' + path).join(' '));
} finally {
  await browser.close();
  rmSync(scratch, { recursive: true, force: true });
}
