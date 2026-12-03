import { afterEach, describe, expect, it, vi } from 'vitest';
import { toolchainEnvironment } from '../../scripts/toolchain.mjs';
import { execFileSync } from 'node:child_process';

vi.mock('node:fs', () => ({ existsSync: vi.fn(() => false) }));
vi.mock('node:child_process', () => ({ execFileSync: vi.fn(() => '/fixture/MacOSX.sdk\n') }));

const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('native toolchain child environment', () => {
  it('applies the Metal loading workaround before macOS child startup without changing the parent', () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
    vi.stubEnv('GGML_METAL_NO_RESIDENCY', '0');
    vi.stubEnv('SDKROOT', '');
    vi.stubEnv('CMAKE_OSX_SYSROOT', '');
    vi.stubEnv('BIRDSQL_TEST_CONTEXT', 'preserved');
    const environment = toolchainEnvironment();
    expect(environment.GGML_METAL_NO_RESIDENCY).toBe('1');
    expect(environment.BIRDSQL_TEST_CONTEXT).toBe('preserved');
    expect(environment.SDKROOT).toBe('/fixture/MacOSX.sdk');
    expect(environment.CMAKE_OSX_SYSROOT).toBe('/fixture/MacOSX.sdk');
    expect(process.env.GGML_METAL_NO_RESIDENCY).toBe('0');
    expect(process.env.SDKROOT).toBe('');
  });

  it('keeps non-macOS native launches free of the Metal workaround', () => {
    Object.defineProperty(process, 'platform', { ...platform, value: 'linux' });
    vi.stubEnv('GGML_METAL_NO_RESIDENCY', undefined);
    const environment = toolchainEnvironment();
    expect(environment.GGML_METAL_NO_RESIDENCY).toBeUndefined();
    expect(execFileSync).not.toHaveBeenCalled();
  });
});
