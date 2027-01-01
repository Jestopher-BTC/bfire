// File: tests/pr183-review-node-modules.test.ts
import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

// PR #183 commits node_modules as a symlink to /home/claude/jestopher-btc/bfire/node_modules.
// .gitignore has "node_modules/" (directories only), so the symlink slipped in.
// Checking this commit out over a real node_modules directory deletes it and leaves a dangling link.
describe('repository hygiene', () => {
  it('does not track node_modules', () => {
    const tracked = execFileSync('git', ['ls-files', '--', 'node_modules'], { encoding: 'utf8' }).trim()
    expect(tracked).toBe('')
  })
})
