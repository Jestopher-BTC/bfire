import { defineConfig } from 'vite'

/** One file with all its code, so that the server needs only Node. */
export default defineConfig({
  publicDir: false,
  build: { ssr: 'server/watch/main.ts', outDir: 'dist-watch', target: 'node22', rollupOptions: { output: { entryFileNames: 'index.js', codeSplitting: false } } },
  ssr: { noExternal: true },
})
