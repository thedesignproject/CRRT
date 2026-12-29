import {createRequire} from 'node:module';
import {dirname, resolve} from 'node:path';
const require = createRequire(import.meta.url);

// Resolve from the same place as capture.mjs, including for strict workspaces.
export const packages = ['playwright', '@playwright/test', 'playwright-core'];
export function localBrowser() {
  for (const name of packages) {
    let file;
    try { file = require.resolve(name + '/package.json'); }
    catch (err) { if (err.code === 'MODULE_NOT_FOUND') continue; throw err; }
    const {bin,version} = require(file);
    return {name, version, chromium:require(name).chromium,
      cli:resolve(dirname(file), bin.playwright ?? bin['playwright-core'])};
  }
}
