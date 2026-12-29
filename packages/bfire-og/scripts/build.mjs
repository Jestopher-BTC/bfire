import { build } from 'esbuild'
import { chmodSync, cpSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
mkdirSync(resolve(root, 'dist'), { recursive: true })

await build({
  absWorkingDir: root,
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: true,
  banner: {
    js: '#!/usr/bin/env node',
  },
  external: ['@resvg/resvg-js', '@jsquash/webp', '@jsquash/webp/decode.js'],
})

cpSync(resolve(root, 'fonts'), resolve(root, 'dist/fonts'), { recursive: true })
chmodSync(resolve(root, 'dist/index.js'), 0o755)
