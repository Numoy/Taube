import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    testTimeout: 20000,
    hookTimeout: 30000,
    coverage: {
      provider: 'istanbul',
      include: ['src/**/*.{ts,tsx}', 'scripts/*.mjs', 'scripts/release/*.mjs'],
      exclude: [
        '**/*.d.ts',
        'scripts/native-smoke.mjs',
        'scripts/rust.mjs',
        'scripts/tauri.mjs',
        'scripts/release/prepare-signing-policy-ui.mjs',
        'scripts/release/preview-installer.mjs',
        'scripts/release/protect-signing-key.mjs',
        'scripts/release/release-macos.mjs',
        'scripts/release/setup-distribution.mjs',
        'scripts/release/setup-signing.mjs',
        'scripts/release/setup-updater.mjs',
        'scripts/release/test-credential-broker.mjs',
        'scripts/release/test-signing-key-access.mjs',
      ],
      reporter: ['text-summary', 'json'],
      reportsDirectory: 'coverage/unit',
    },
  },
});
