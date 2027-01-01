import { defineConfig } from 'vitest/config'
import { bfireDefine } from './vite.shared.ts'

export default defineConfig({
  define: bfireDefine(),
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx', 'src/**/*.test.ts'],
    setupFiles: ['tests/setup/operatorFixtures.ts'],
  },
})
