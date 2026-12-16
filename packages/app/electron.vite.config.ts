import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';

const appRoot = import.meta.dirname;

export default defineConfig({
  main: {
    build: {
      rolldownOptions: {
        input: {
          index: resolve(appRoot, 'src/main/index.ts'),
          'core-process': resolve(appRoot, 'src/main/core-process.ts'),
        },
      },
    },
  },
  preload: {
    build: {
      externalizeDeps: false,
      rolldownOptions: {
        input: resolve(appRoot, 'src/preload/index.ts'),
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },
  renderer: {
    root: resolve(appRoot, 'src/renderer'),
    build: {
      rolldownOptions: {
        input: resolve(appRoot, 'src/renderer/index.html'),
      },
    },
  },
});
