import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'
import { escapeNonAscii } from './scripts/escape-non-ascii'

// A page without <meta charset="utf-8">, or a host that serves .js without a charset,
// would decode UTF-8 text in the bundle as Latin-1 ("×" shows as "Ã—"). \uXXXX escapes
// mean the same thing in JavaScript and survive any decoding.
function asciiOnly(): Plugin {
  return {
    name: 'crrt-ascii-only',
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk') output.code = escapeNonAscii(output.code)
      }
    },
  }
}

// Self-contained `dist/crrt.js` for a plain <script> tag: React, Supabase and the
// lazily loaded screenshot code are all bundled into one file.
export default defineConfig({
  plugins: [react(), asciiOnly()],
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    emptyOutDir: false,
    lib: {
      entry: resolve(__dirname, 'src/script.tsx'),
      name: 'CRRT',
      fileName: () => 'crrt.js',
      formats: ['iife'],
    },
  },
})
