import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { resolve, join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import assert from 'node:assert/strict';

if (process.platform !== 'darwin') throw new Error('The credential broker fixture requires macOS.');
const arguments_ = process.argv.slice(2);
if (
  new Set(arguments_).size !== arguments_.length ||
  arguments_.some((arg) => !['--installed-helper', '--distribution'].includes(arg))
)
  throw new Error('Use --installed-helper and/or --distribution, or no arguments.');
const installed = arguments_.includes('--installed-helper');
const distribution = arguments_.includes('--distribution');
const config = JSON.parse(
  readFileSync(
    resolve(distribution ? '.birdsql-distribution.json' : '.birdsql-signing.json'),
    'utf8',
  ),
);
const identity = config.identity;
if (!/^[A-Fa-f0-9]{40}$/.test(identity)) throw new Error('The pinned signing identity is invalid.');
const temporary = mkdtempSync(join(tmpdir(), 'birdsql-broker-test-'));
const keychain = join(
  homedir(),
  'Library/Keychains',
  `birdsql-synthetic-broker-${randomUUID()}.keychain`,
);
const password = `synthetic-only-${randomUUID()}`;
const identifier = installed ? 'local.fieldwork.postgres' : 'local.birdsql.credential-parent-probe';
const service = installed
  ? 'local.fieldwork.postgres.birdsql.credentials.v1'
  : 'local.birdsql.credential-broker-synthetic';
const ownedId = randomUUID();
const account = JSON.stringify(
  installed
    ? [`synthetic-broker-project-${ownedId}`, `synthetic-broker-profile-${ownedId}`]
    : ['synthetic-project', 'synthetic-profile'],
);
const bundle = join(temporary, 'Fixture.app');
const contents = join(bundle, 'Contents');
const executable = join(contents, 'MacOS/parent');
const helper = join(contents, 'Helpers/birdsql-credentials');
const run = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: 'utf8', stdio: 'pipe', ...options });
const sign = (path, id, options = []) =>
  run('/usr/bin/codesign', [
    '--force',
    '--options',
    'runtime',
    '--sign',
    identity,
    '--identifier',
    id,
    '--timestamp=none',
    ...options,
    path,
  ]);
const swift = (files, output, options = []) =>
  run('/usr/bin/xcrun', [
    'swiftc',
    '-module-cache-path',
    join(temporary, 'cache'),
    ...options,
    ...files,
    '-o',
    output,
  ]);
const hash = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const cdhash = (path) => {
  const result = spawnSync('/usr/bin/codesign', ['-dvvv', path], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  const value = result.stderr.match(/^CDHash=(.+)$/m)?.[1];
  assert.match(value ?? '', /^[a-f0-9]{40}$/);
  return value;
};
const data = [...Buffer.from('owned synthetic credential only\0😀')];
const request = (operation, extra = {}) => ({
  operation,
  service,
  account,
  ...(operation === 'write' ? { data } : {}),
  ...extra,
});
const invoke = (value) => JSON.parse(run(executable, [], { input: JSON.stringify(value) }));
let created = false;
let ownedItem = false;
let report;
try {
  mkdirSync(join(contents, 'MacOS'), { recursive: true });
  mkdirSync(join(contents, 'Helpers'), { recursive: true });
  writeFileSync(
    join(contents, 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${identifier}</string><key>CFBundleExecutable</key><string>parent</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`,
  );
  const parentSource = join(temporary, 'Parent.swift');
  writeFileSync(
    parentSource,
    `import Foundation\nlet input = FileHandle.standardInput.readDataToEndOfFile()\nlet process = Process()\nprocess.executableURL = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Helpers/birdsql-credentials")\nlet source = Pipe()\nlet destination = Pipe()\nprocess.standardInput = source\nprocess.standardOutput = destination\nprocess.standardError = FileHandle.nullDevice\ntry process.run()\ntry? source.fileHandleForWriting.write(contentsOf: input)\ntry? source.fileHandleForWriting.close()\nlet response = destination.fileHandleForReading.readDataToEndOfFile()\nprocess.waitUntilExit()\nvar result = (try? JSONSerialization.jsonObject(with: response) as? [String: Any]) ?? ["status": -1]\n#if SECOND\nresult["parentBuild"] = 2\n#else\nresult["parentBuild"] = 1\n#endif\nFileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))\n`,
  );
  const first = join(temporary, 'parent1');
  const second = join(temporary, 'parent2');
  swift([parentSource], first);
  swift([parentSource], second, ['-D', 'SECOND']);
  if (installed) {
    const original = resolve(
      distribution ? config.helper : '.tools/birdsql-credentials/birdsql-credentials',
    );
    assert.match(config.brokerHash ?? '', /^[a-f0-9]{64}$/);
    assert.equal(hash(original), config.brokerHash);
    copyFileSync(original, helper);
    assert.equal(hash(helper), config.brokerHash);
    run('/usr/bin/codesign', ['--verify', '--strict', helper]);
  } else {
    const configuration = join(temporary, 'BrokerConfiguration.swift');
    writeFileSync(
      configuration,
      `enum BrokerConfiguration {\nstatic let parentIdentifier = ${JSON.stringify(identifier)}\nstatic let certificateSHA1 = ${JSON.stringify(identity)}\nstatic let service = ${JSON.stringify(service)}\nstatic let keychainPath: String? = ${JSON.stringify(keychain)}\nstatic let userInteractionAllowed = false\n}\n`,
    );
    swift([resolve('src-tauri/broker/BirdSQLCredentials.swift'), configuration], helper);
    sign(helper, 'local.birdsql.credential-broker-test');
  }
  const frozenHash = hash(helper);
  copyFileSync(first, executable);
  sign(bundle, identifier);
  const firstHash = cdhash(bundle);
  if (!installed) {
    run('/usr/bin/security', ['create-keychain', '-p', password, keychain]);
    created = true;
    run('/usr/bin/security', ['unlock-keychain', '-p', password, keychain]);
  }
  assert.equal(invoke(request('write')).status, 0);
  ownedItem = installed;
  assert.deepEqual(invoke(request('read')).data, data);
  if (!installed) {
    const upgradedPath = `${keychain}-db`;
    const acl = run('/usr/bin/security', ['dump-keychain', '-a', upgradedPath]);
    assert.match(acl, /version: 512/);
  }
  copyFileSync(second, executable);
  sign(bundle, identifier);
  const secondHash = cdhash(bundle);
  assert.notEqual(secondHash, firstHash);
  assert.equal(hash(helper), frozenHash);
  const upgraded = invoke(request('read'));
  assert.equal(upgraded.parentBuild, 2);
  assert.equal(upgraded.status, 0);
  assert.deepEqual(upgraded.data, data);
  for (const value of [
    request('read', { service: 'foreign.service' }),
    request('read', { account: 'not-an-identity' }),
    request('read', { data: [1] }),
    request('unknown'),
    request('read', { extra: 'unrecognized' }),
  ]) {
    assert.equal(invoke(value).status, -50);
  }
  sign(bundle, 'local.birdsql.wrong-parent');
  assert.equal(invoke(request('read')).status, -25293);
  sign(bundle, identifier);
  const entitlements = join(temporary, 'unsafe.plist');
  writeFileSync(
    entitlements,
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>com.apple.security.cs.allow-dyld-environment-variables</key><true/></dict></plist>',
  );
  sign(bundle, identifier, ['--entitlements', entitlements]);
  assert.equal(invoke(request('read')).status, -25293);
  sign(bundle, identifier);
  assert.deepEqual(invoke(request('read')).data, data);
  assert.equal(invoke(request('delete')).status, 0);
  ownedItem = false;
  assert.equal(invoke(request('read')).status, -25300);
  assert.equal(hash(helper), frozenHash);
  report = {
    mode: installed ? 'installed-helper' : 'isolated-fixture',
    helperSHA256: frozenHash,
    parentV1CDHash: firstHash,
    parentV2CDHash: secondHash,
    changedParentVerified: firstHash !== secondHash,
    exactSyntheticValueVerified: true,
    foreignServiceRejected: true,
    wrongParentRejected: true,
    unsafeEntitlementRejected: true,
    malformedRequestsRejected: true,
    helperUnchanged: hash(helper) === frozenHash,
    ownedItemDeleted: true,
    loginEnumeration: false,
  };
  if (!installed)
    console.log(
      'Credential broker fixture passed: changed signed parent, stable helper, partition-enabled Keychain, exact value, foreign service/account rejection, wrong identity and unsafe entitlement denial, deletion.',
    );
} finally {
  if (ownedItem) {
    run('/usr/bin/security', [
      'delete-generic-password',
      '-s',
      service,
      '-a',
      account,
      config.keychain,
    ]);
  }
  if (created) {
    try {
      run('/usr/bin/security', ['delete-keychain', `${keychain}-db`]);
    } catch {
      run('/usr/bin/security', ['delete-keychain', keychain]);
    }
  }
  rmSync(temporary, { recursive: true, force: true });
}

if (installed) {
  const destination = resolve(
    `verification/signing/${distribution ? 'distribution-' : ''}installed-broker-verification.json`,
  );
  mkdirSync(resolve('verification/signing'), { recursive: true });
  writeFileSync(destination, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify(report));
}
