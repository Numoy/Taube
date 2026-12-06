import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  chmodSync,
} from 'node:fs';
import { resolve, join } from 'node:path';

export function prepareCredentialBroker(env, root = process.cwd()) {
  const pinPath = resolve(root, '.birdsql-signing.json');
  if (!existsSync(pinPath))
    throw new Error(
      'Run yarn signing:setup to pin the BirdSQL identity before preparing its credential helper.',
    );
  const pin = JSON.parse(readFileSync(pinPath, 'utf8'));
  const dir = resolve(root, '.tools/birdsql-credentials');
  const binary = join(dir, 'birdsql-credentials');
  const source = resolve(root, 'src-tauri/broker/BirdSQLCredentials.swift');
  const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
  const sourceHash = hash(source);
  if (pin.brokerHash) {
    if (!existsSync(binary) || hash(binary) !== pin.brokerHash)
      throw new Error(
        'The original BirdSQL credential helper is missing or changed. Restore .tools/birdsql-credentials/birdsql-credentials from the existing signed app; do not regenerate it between updates.',
      );
    const metadata = JSON.parse(readFileSync(join(dir, 'metadata.json'), 'utf8'));
    if (metadata.sourceHash !== sourceHash || metadata.identity !== pin.identity)
      throw new Error(
        'The frozen credential helper source or signer changed. A deliberate helper migration is required before packaging.',
      );
  } else {
    if (existsSync(binary))
      throw new Error(
        'An unpinned credential helper exists. Review it before creating a new persistent identity.',
      );
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const config = join(dir, 'BrokerConfiguration.swift');
    writeFileSync(
      config,
      `enum BrokerConfiguration {\n    static let parentIdentifier = "local.fieldwork.postgres"\n    static let certificateSHA1 = "${pin.identity.toLowerCase()}"\n    static let service = "local.fieldwork.postgres.birdsql.credentials.v1"\n    static let keychainPath: String? = nil\n    static let userInteractionAllowed = true\n}\n`,
      { mode: 0o600 },
    );
    execFileSync(
      '/usr/bin/swiftc',
      [
        '-O',
        '-target',
        `${process.arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macosx12.0`,
        '-module-cache-path',
        join(dir, 'module-cache'),
        source,
        config,
        '-o',
        binary,
      ],
      { stdio: 'inherit' },
    );
    execFileSync(
      '/usr/bin/codesign',
      [
        '--force',
        '--sign',
        pin.identity,
        '--identifier',
        'local.fieldwork.postgres.credentials',
        '--options',
        'runtime',
        '--timestamp=none',
        binary,
      ],
      { stdio: 'inherit' },
    );
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', binary], { stdio: 'inherit' });
    pin.brokerHash = hash(binary);
    writeFileSync(
      join(dir, 'metadata.json'),
      JSON.stringify({ sourceHash, identity: pin.identity, binaryHash: pin.brokerHash }, null, 2) +
        '\n',
      { mode: 0o600 },
    );
    writeFileSync(pinPath, JSON.stringify(pin, null, 2) + '\n', { mode: 0o600 });
  }
  execFileSync('/usr/bin/codesign', ['--verify', '--strict', binary], { stdio: 'inherit' });
  return {
    ...env,
    BIRDSQL_CREDENTIAL_BROKER: binary,
    BIRDSQL_CREDENTIAL_BROKER_SHA256: pin.brokerHash,
  };
}

export function packagedAppPath(args, env, root = process.cwd(), arch = process.arch) {
  if (args.some((arg) => /^-[vd]+[tbcfr]/.test(arg)))
    throw new Error('Use separate short options for BirdSQL packaging, such as -d -t TARGET.');
  const option = (long, short) => {
    for (let index = 0; index < args.length; index++) {
      if (args[index] === long || args[index] === short) return args[index + 1];
      if (args[index].startsWith(`${long}=`)) return args[index].slice(long.length + 1);
      const attached = args[index].match(new RegExp(`^-[vd]*${short.slice(1)}(.+)$`));
      if (attached) return attached[1];
    }
  };
  const bundles = option('--bundles', '-b');
  if (bundles && bundles !== 'app')
    throw new Error('Persistent BirdSQL local packaging supports --bundles app.');
  const bundleIndex = args.findIndex(
    (arg) => arg === '--bundles' || arg.startsWith('--bundles=') || /^-b/.test(arg),
  );
  if (bundleIndex >= 0) {
    const following = args.slice(
      bundleIndex + (args[bundleIndex] === '--bundles' || args[bundleIndex] === '-b' ? 2 : 1),
    );
    if (following[0] && !following[0].startsWith('-'))
      throw new Error('Persistent BirdSQL local packaging supports only one bundle: app.');
  }
  const target = option('--target', '-t');
  const host = `${arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin`;
  if (target && target !== host)
    throw new Error(
      'The frozen BirdSQL credential helper requires packaging on the matching host architecture.',
    );
  return join(
    resolve(root, env.CARGO_TARGET_DIR || 'src-tauri/target'),
    target || '',
    args.some((arg) => arg === '--debug' || /^-[vd]*d[vd]*$/.test(arg)) ? 'debug' : 'release',
    'bundle/macos/BirdSQL.app',
  );
}

export function assertBundleNotRunning(bundle) {
  const expression = `${bundle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/Contents/MacOS/fieldwork`;
  const result = spawnSync('/usr/bin/pgrep', ['-f', expression], { stdio: 'pipe' });
  if (result.status === 0)
    throw new Error(
      'Quit the BirdSQL app in the packaging output folder before rebuilding it. Your running session was left untouched.',
    );
  if (result.status !== 1)
    throw new Error('Could not verify that the BirdSQL packaging output is inactive.');
}

export function installCredentialBroker(bundle, env) {
  const bytes = readFileSync(env.BIRDSQL_CREDENTIAL_BROKER);
  if (createHash('sha256').update(bytes).digest('hex') !== env.BIRDSQL_CREDENTIAL_BROKER_SHA256)
    throw new Error('The credential helper changed during the build. Refusing to package it.');
  const helper = join(bundle, 'Contents/Helpers/birdsql-credentials');
  mkdirSync(join(bundle, 'Contents/Helpers'), { recursive: true });
  copyFileSync(env.BIRDSQL_CREDENTIAL_BROKER, helper);
  if (!readFileSync(helper).equals(bytes))
    throw new Error('The packaged credential helper differs from the frozen binary.');
  chmodSync(helper, 0o755);
  execFileSync(
    '/usr/bin/codesign',
    [
      '--force',
      '--sign',
      env.APPLE_SIGNING_IDENTITY,
      '--options',
      'runtime',
      '--timestamp=none',
      bundle,
    ],
    { stdio: 'inherit' },
  );
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], {
    stdio: 'inherit',
  });
}
