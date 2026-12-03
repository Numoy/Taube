import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { readBuildInfo } from './build-info.mjs';
import { checkVersions } from './version.mjs';
import { toolchainEnvironment } from './toolchain.mjs';
import { signingEnvironment } from './release/signing.mjs';
import {
  prepareCredentialBroker,
  installCredentialBroker,
  packagedAppPath,
  assertBundleNotRunning,
} from './release/credential-broker.mjs';
const args = process.argv.slice(2);
let env;
let bundle;
let buildInfo;
try {
  checkVersions();
  env = signingEnvironment(args, toolchainEnvironment());
  const command = args.find((arg) => !/^(-v+|--verbose)$/.test(arg));
  if (
    process.platform === 'darwin' &&
    ['build', 'bundle'].includes(command) &&
    !args.some((arg) => ['--help', '-h', '--version', '-V'].includes(arg))
  ) {
    const output = packagedAppPath(args, env);
    if (!args.includes('--no-bundle')) {
      bundle = output;
      assertBundleNotRunning(bundle);
    }
    buildInfo = readBuildInfo();
    env = prepareCredentialBroker(env);
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const child = spawn(process.execPath, [resolve('node_modules/@tauri-apps/cli/tauri.js'), ...args], {
  stdio: 'inherit',
  env,
});
child.on('error', (error) => {
  console.error(error.message);
  process.exit(1);
});
child.on('exit', (code) => {
  if (code === 0 && bundle) {
    try {
      if (readBuildInfo().sourceHash !== buildInfo.sourceHash)
        throw new Error('Source changed while packaging. Build the committed revision again.');
      const resources = resolve(bundle, 'Contents/Resources');
      mkdirSync(resources, { recursive: true });
      writeFileSync(
        resolve(resources, 'BirdSQL-build.json'),
        JSON.stringify(buildInfo, null, 2) + '\n',
      );
      installCredentialBroker(bundle, env);
    } catch (error) {
      console.error(error.message);
      process.exit(1);
    }
  }
  process.exit(code ?? 1);
});
