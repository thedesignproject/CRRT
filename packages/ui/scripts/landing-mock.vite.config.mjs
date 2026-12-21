// The landing page for the design-system checks (dev:landing:mock): no .env files, so no real keys
// (analytics, Supabase) reach the page; the script passes loopback placeholders instead. It also skips
// the root dev:landing's resource-catalog generator, which rewrites tracked files.
import landing from '../../../apps/landing/vite.config.ts';

export default (env) => {
  const config = landing(env);
  return { ...config, envDir: false, server: { ...config.server, host: '127.0.0.1', strictPort: true } };
};
