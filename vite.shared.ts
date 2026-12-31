import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

export function bfireAppVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version?: unknown }
    return typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

export function bfireAppCommit(): string {
  const fromEnv = process.env.VITE_APP_COMMIT || process.env.GITHUB_SHA
  if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim().slice(0, 40)
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim()
  } catch {
    return 'unknown'
  }
}

export function bfireDefine(): Record<string, string> {
  return {
    global: 'globalThis',
    __BFIRE_APP_VERSION__: JSON.stringify(bfireAppVersion()),
    __BFIRE_APP_COMMIT__: JSON.stringify(bfireAppCommit()),
  }
}
