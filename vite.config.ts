import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { readBuildInfo } from './scripts/build-info.mjs';
export default defineConfig({
  root: resolve('src/renderer'),
  base: './',
  plugins: [react()],
  define: { __BIRDSQL_BUILD__: JSON.stringify(readBuildInfo(process.cwd(), { allowSourceArchive: true })) },
  build: { outDir: resolve('dist/renderer'), emptyOutDir: true },
});
