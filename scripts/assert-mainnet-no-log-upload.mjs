#!/usr/bin/env node
/**
 * Mainnet production builds must not contain the tester log upload path.
 * Mutinynet builds set VITE_ARKADE_NETWORK=mutinynet and skip this check.
 */
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

const network = (process.env.VITE_ARKADE_NETWORK ?? '').trim().toLowerCase()
if (network === 'mutinynet') {
  process.exit(0)
}

const needles = ['/api/logs/v1/logs', 'bfire.testerLogUpload.v1', 'Send redacted protocol and sync logs']

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...(await walk(path)))
    else if (/\.(js|mjs|css|html)$/.test(entry.name)) files.push(path)
  }
  return files
}

const dist = join(process.cwd(), 'dist')
let files
try {
  files = await walk(dist)
} catch {
  console.error('assert-mainnet-no-log-upload: dist/ is missing; run vite build first')
  process.exit(1)
}

const hits = []
for (const file of files) {
  const text = await readFile(file, 'utf8')
  for (const needle of needles) {
    if (text.includes(needle)) hits.push(`${file}: ${needle}`)
  }
}

if (hits.length) {
  console.error('Mainnet build contains the tester log upload path:')
  for (const hit of hits) console.error(`  ${hit}`)
  process.exit(1)
}
