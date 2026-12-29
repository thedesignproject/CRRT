// The landing page for the design-system checks (dev:landing:mock). Nothing from the machine reaches the page: no
// .env files, no VITE_* from the shell, and no Supabase values, so the auth client is null. The only value is
// the API base, which this server answers itself with 503, and its Content-Security-Policy keeps every request on
// this origin (index.html's Google tag included). It also skips the root dev:landing's resource-catalog generator,
// which rewrites tracked files.
import { landingConfig } from '../../../apps/landing/vite.config.ts';

const NO_API = '/__ds-mock-api';
// WebSockets (Vite's HMR) only back to this server: its loopback host and port, as the page asked for it.
const csp = (host) => `default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self'${/^(127\.0\.0\.1|localhost):\d+$/.test(host || '') ? ` ws://${host}` : ''}`;

export default () => {
  const config = landingConfig({});
  return {
    ...config,
    envDir: false,
    envPrefix: 'DS_LANDING_MOCK_ONLY_',
    define: { ...config.define, 'import.meta.env.VITE_API_BASE': JSON.stringify(NO_API) },
    plugins: [...config.plugins, {
      name: 'ds-mock-no-api',
      configureServer(server) {
        server.middlewares.use((req, res, next) => { res.setHeader('content-security-policy', csp(req.headers.host)); next(); });
        server.middlewares.use(NO_API, (_req, res) => {
          res.statusCode = 503;
          res.setHeader('content-type', 'application/json');
          res.end('{"error":"design-system mock: no API"}');
        });
      },
    }],
    server: { ...config.server, host: '127.0.0.1', strictPort: true },
  };
};
