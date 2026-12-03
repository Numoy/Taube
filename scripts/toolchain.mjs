import { resolve, join } from 'node:path';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
export function toolchainEnvironment() {
  const root = resolve('.tools');
  const localCargo = join(root, 'cargo');
  const localRustup = join(root, 'rustup');
  const env = {
    ...process.env,
    CMAKE_BUILD_PARALLEL_LEVEL: process.env.CMAKE_BUILD_PARALLEL_LEVEL || '2',
  };
  if (process.platform === 'darwin') {
    env.GGML_METAL_NO_RESIDENCY = '1';
    env.SDKROOT ||= execFileSync('/usr/bin/xcrun', ['--sdk', 'macosx', '--show-sdk-path'], {
      encoding: 'utf8',
    }).trim();
    env.CMAKE_OSX_SYSROOT ||= env.SDKROOT;
    env.MACOSX_DEPLOYMENT_TARGET ||= '12.0';
  }
  if (!existsSync(join(localCargo, 'bin', 'cargo'))) return env;
  return {
    ...env,
    CARGO_HOME: localCargo,
    RUSTUP_HOME: localRustup,
    PATH: join(localCargo, 'bin') + ':' + env.PATH,
  };
}
