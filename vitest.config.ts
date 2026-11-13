import { defineConfig } from 'vitest/config'
// Many suites start processes (a simulated THOR, shells); on a busy CI runner, Windows above all, those take longer than vitest's 5 s default.
export default defineConfig({ test: { include: ['tests/**/*.test.ts'], testTimeout: 20_000, hookTimeout: 20_000 } })
