import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

function packageSource(relativePath: string): string {
  return fileURLToPath(new URL(relativePath, import.meta.url));
}

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@wewant-memory\/shared\/logging$/,
        replacement: packageSource('./packages/shared/src/logging.ts'),
      },
      {
        find: /^@wewant-memory\/shared\/app-ipc$/,
        replacement: packageSource('./packages/shared/src/app-ipc.ts'),
      },
      {
        find: /^@wewant-memory\/shared$/,
        replacement: packageSource('./packages/shared/src/index.ts'),
      },
      {
        find: /^@wewant-memory\/core$/,
        replacement: packageSource('./packages/core/src/index.ts'),
      },
      {
        find: /^@wewant-memory\/ipc$/,
        replacement: packageSource('./packages/ipc/src/index.ts'),
      },
      {
        find: /^@wewant-memory\/adapters$/,
        replacement: packageSource('./packages/adapters/src/index.ts'),
      },
      {
        find: /^@wewant-memory\/mcp$/,
        replacement: packageSource('./packages/mcp/src/index.ts'),
      },
    ],
  },
  test: {
    environment: 'node',
    include: ['packages/*/test/**/*.test.ts', 'tests/**/*.test.ts'],
  },
});
