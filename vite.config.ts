import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import istanbul from 'vite-plugin-istanbul';
import { resolve } from 'node:path';
import { readBuildInfo } from './scripts/build-info.mjs';
export default defineConfig({
  root: resolve('src/renderer'),
  base: './',
  plugins: [
    react(),
    ...(process.env.BIRDSQL_COVERAGE === '1'
      ? [
          istanbul({
            cwd: process.cwd(),
            include: ['src/**/*'],
            extension: ['.ts', '.tsx'],
          }),
        ]
      : []),
  ],
  define: {
    __BIRDSQL_BUILD__: JSON.stringify(readBuildInfo(process.cwd(), { allowSourceArchive: true })),
  },
  build: {
    outDir: resolve('dist/renderer'),
    emptyOutDir: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'codemirror',
              test: /node_modules\/(@codemirror|@lezer|style-mod|w3c-keyname|crelt)\//,
            },
            {
              name: 'vendor',
              test: /node_modules\/(react|react-dom|scheduler|lucide-react)\//,
            },
          ],
        },
      },
    },
  },
});
