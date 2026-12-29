import { configDefaults, defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@widget': resolve(__dirname, 'src'),
      '@crrt/ui': resolve(__dirname, 'packages/ui/src'),
    },
    dedupe: ['react', 'react-dom', 'lucide-react', 'clsx', 'tailwind-merge', 'radix-ui', 'cmdk'],
  },
  test: {
    environment: 'happy-dom',
    globals: false,
    setupFiles: ['./src/__tests__/setup.ts'],
    // Nested packages own their test runners and CI. In particular, the
    // Storybook addon's `.mjs` suites use `node:test`, not Vitest.
    exclude: [...configDefaults.exclude, 'packages/**'],
    coverage: {
      reporter: ['text', 'text-summary', 'lcov'],
      include: ['apps/clean-url.ts', 'apps/google-analytics.ts', 'apps/posthog.ts', 'apps/speed-insights.ts', 'src/**/*.{ts,tsx}', 'api/**/*.ts', 'apps/dashboard/**/*.{ts,tsx}', 'apps/landing/**/*.{ts,tsx}', 'apps/extension/**/*.{ts,tsx}', 'shared/product-audit/**/*.{ts,tsx}', 'shared/record/**/*.{ts,tsx}', 'workflows/**/*.ts', 'server/**/*.ts'],
      // packages/ui is loaded through the @crrt/ui alias but measured by its own CI.
      exclude: ['src/__tests__/**', '**/*.test.*', '**/*.d.ts', 'server/public-site-entry.ts', 'packages/**'],
    },
  },
})
