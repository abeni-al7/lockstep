import { defineConfig } from 'vitest/config'

// The model tests run the real parser, which loads its WebAssembly from disk
// under Node, so they need no browser environment.
export default defineConfig({ test: { environment: 'node', include: ['test/**/*.test.ts'] } })
