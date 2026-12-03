import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

it('keeps the renderer index CSP aligned with the Tauri configuration', () => {
  const tauriConfig = JSON.parse(readFileSync(resolve('src-tauri/tauri.conf.json'), 'utf8'));
  const html = readFileSync(resolve('src/renderer/index.html'), 'utf8');
  const match = html.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
  expect(match?.[1]).toBe(tauriConfig.app.security.csp);
});
