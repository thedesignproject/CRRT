import {execFileSync} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {localBrowser, packages} from './browser.mjs';
import {checkFile} from './proof.mjs';

const run = (cmd,args,options={}) => execFileSync(cmd,args,{windowsHide:true,encoding:'utf8',...options});
const manager = process.argv[2];
function installPackage() {
  const pkg = JSON.parse(readFileSync('package.json','utf8'));
  const workspace = pkg.workspaces || existsSync('pnpm-workspace.yaml');
  const shell = process.platform === 'win32';
  const declared = packages.some(name =>
    pkg.devDependencies?.[name] || pkg.dependencies?.[name]);
  const args = [manager === 'npm' ? 'install' : 'add','-D','-E'];
  if (manager === 'pnpm' && workspace) args.push('-w');
  if (manager === 'yarn' && workspace && run('yarn',['--version'],{shell}).startsWith('1.')) args.push('-W');
  // Restore declared versions from the lockfile, or add one exact root dependency.
  run(manager,declared ? ['install'] : [...args,'playwright'],{shell,stdio:'inherit'});
}

async function probe({chromium}, dir) {
  const browser = await chromium.launch({timeout:15000});
  try {
    const page = await browser.newPage({viewport:{width:320,height:180},recordVideo:{dir}});
    const video = page.video();
    await page.setContent('<button>Preview</button>');
    checkFile(await page.screenshot(),'after');
    await page.waitForTimeout(800);
    await page.context().close();
    await video.saveAs(join(dir,'probe.webm'));
  } finally { await browser.close(); }
}

async function check() {
  if (manager && !['npm','pnpm','yarn','bun'].includes(manager)) throw Error('Use npm, pnpm, yarn or bun');
  let lib = localBrowser();
  if (!lib && manager) {
    installPackage();
    lib = localBrowser();
  }
  if (!lib) throw Error('Playwright unavailable from the review folder. Check the root dependencies.');
  console.log('Using',lib.name,lib.version);
  const dir = mkdtempSync(join(tmpdir(),'pr-tools-'));
  try {
    try { await probe(lib,dir); }
    catch (error) {
      if (!manager || !/executable (?:doesn.t exist|does not exist)|ffmpeg.*(?:not found|missing)|playwright install(?: chromium)?\s*$/i.test(error.message)) throw error;
      run(process.execPath,[lib.cli,'install','chromium'],{stdio:'inherit'});
      await probe(lib,dir);
    }
    console.log('Chromium screenshot and recording passed.');
    const mp4 = join(dir,'probe.mp4');
    run('ffmpeg',['-v','error','-nostdin','-i',join(dir,'probe.webm'),'-an','-pix_fmt','yuv420p','-c:v','libx264',mp4]);
    checkFile(readFileSync(mp4),'interactive');
    console.log('MP4 conversion passed.');
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
try { await check(); }
catch (error) {
  console.error('Preview setup incomplete:', error.code === 'ENOENT' && error.path === 'ffmpeg'
    ? 'Install FFmpeg with libx264 for MP4 clips. Screenshots work without it.' : error.message);
  process.exitCode = 1;
}
for (const action of ['create','edit']) {
  try {
    if (!run('gh',['pr',action,'--help']).includes('--attach')) throw Error();
    console.log('gh pr '+action+' supports attachments.');
  } catch { console.error('Install or update gh for PR attachments.'); process.exitCode = 1; break; }
}
