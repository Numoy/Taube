import { existsSync, mkdirSync, writeFileSync, chmodSync, renameSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import {
  distributionPin,
  distributionHelper,
  sha256,
  capture,
  run,
  loadDistribution,
  verifyDistributionSignature,
} from './distribution.mjs';

try {
  if (process.platform !== 'darwin' || process.arch !== 'arm64')
    throw new Error('Public packaging currently requires an Apple Silicon Mac.');
  if (existsSync(distributionPin)) {
    if (process.argv.length > 2)
      throw new Error(
        'Distribution is already initialized. Refusing to replace the frozen signer/helper. Run without arguments to verify it.',
      );
    loadDistribution();
    console.log('Existing Developer ID identity and frozen public helper verified.');
  } else {
    const [identity, teamId, notaryProfile, ...extra] = process.argv.slice(2);
    if (
      extra.length ||
      !/^[A-F0-9]{40}$/.test(identity ?? '') ||
      !/^[A-Z0-9]{10}$/.test(teamId ?? '') ||
      !/^[A-Za-z0-9._-]+$/.test(notaryProfile ?? '')
    )
      throw new Error(
        'Usage: yarn distribution:setup CERTIFICATE_SHA1 TEAM_ID NOTARY_KEYCHAIN_PROFILE',
      );
    const identities = capture('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning']);
    if (
      !identities
        .split('\n')
        .some(
          (line) =>
            line.includes(identity) &&
            line.includes('Developer ID Application:') &&
            line.includes(`(${teamId})`),
        )
    )
      throw new Error(
        'The selected Developer ID Application certificate/private key is unavailable.',
      );
    capture('/usr/bin/xcrun', [
      'notarytool',
      'history',
      '--keychain-profile',
      notaryProfile,
      '--output-format',
      'json',
    ]);
    const helper = resolve(distributionHelper);
    if (existsSync(helper))
      throw new Error(
        'An unpinned public helper exists. Restore/review it before initializing distribution.',
      );
    const directory = dirname(helper);
    const stagedHelper = join(directory, 'birdsql-credentials.initializing');
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const source = resolve('src-tauri/broker/BirdSQLCredentials.swift');
    const generated = join(directory, 'BrokerConfiguration.swift');
    writeFileSync(
      generated,
      `enum BrokerConfiguration {\n    static let parentIdentifier = "local.fieldwork.postgres"\n    static let certificateSHA1 = "${identity.toLowerCase()}"\n    static let service = "local.fieldwork.postgres.birdsql.credentials.v1"\n    static let keychainPath: String? = nil\n    static let userInteractionAllowed = true\n}\n`,
      { mode: 0o600 },
    );
    run('/usr/bin/xcrun', [
      'swiftc',
      '-O',
      '-target',
      'arm64-apple-macosx12.0',
      '-module-cache-path',
      join(directory, 'module-cache'),
      source,
      generated,
      '-o',
      stagedHelper,
    ]);
    run('/usr/bin/codesign', [
      '--force',
      '--sign',
      identity,
      '--identifier',
      'local.fieldwork.postgres.credentials',
      '--options',
      'runtime',
      '--timestamp',
      stagedHelper,
    ]);
    const config = {
      channel: 'developer-id',
      identity,
      teamId,
      notaryProfile,
      arch: 'arm64',
      identifier: 'local.fieldwork.postgres',
      helper: distributionHelper,
      sourceHash: sha256(source),
      brokerHash: sha256(stagedHelper),
    };
    verifyDistributionSignature(stagedHelper, config);
    chmodSync(stagedHelper, 0o755);
    renameSync(stagedHelper, helper);
    writeFileSync(distributionPin, JSON.stringify(config, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
    });
    console.log(
      'Public Developer ID channel initialized. Back up its pin, exact helper and signing identity privately. Local signing files were preserved.',
    );
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
