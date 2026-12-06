import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { resolve, join, dirname, relative, sep } from 'node:path';

export const distributionPin = '.birdsql-distribution.json';
export const distributionHelper = '.tools/birdsql-distribution/credentials/birdsql-credentials';
export const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
export const run = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: 'utf8', stdio: 'inherit', ...options });
export const capture = (command, args, options = {}) =>
  run(command, args, { stdio: 'pipe', ...options });

export function validateDistributionConfig(config, arch = process.arch) {
  if (
    config.channel !== 'developer-id' ||
    !/^[A-F0-9]{40}$/.test(config.identity ?? '') ||
    !/^[A-Z0-9]{10}$/.test(config.teamId ?? '')
  )
    throw new Error('Invalid Developer ID distribution identity.');
  if (arch !== 'arm64' || config.arch !== arch)
    throw new Error('Public distribution currently supports Apple Silicon builds on an arm64 Mac.');
  if (config.identifier !== 'local.fieldwork.postgres' || config.helper !== distributionHelper)
    throw new Error(
      'The distribution application/helper paths changed. A deliberate migration is required.',
    );
  if (typeof config.notaryProfile !== 'string' || !/^[A-Za-z0-9._-]+$/.test(config.notaryProfile))
    throw new Error('Set a named notarytool Keychain profile.');
  for (const name of ['sourceHash', 'brokerHash'])
    if (!/^[a-f0-9]{64}$/.test(config[name] ?? ''))
      throw new Error(
        `Invalid distribution ${name}. Restore the frozen distribution helper and pin.`,
      );
  return config;
}

export function inspectSignature(path) {
  run('/usr/bin/codesign', ['--verify', '--strict', path]);
  const result = spawnSync('/usr/bin/codesign', ['-dvvv', path], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`Cannot inspect signature: ${path}`);
  return result.stderr;
}

export function verifyDistributionSignature(path, config) {
  const info = inspectSignature(path);
  if (
    !info.includes('Authority=Developer ID Application:') ||
    !info.includes(`TeamIdentifier=${config.teamId}`) ||
    !/^Timestamp=.+$/m.test(info) ||
    !/flags=.*\(runtime\)/.test(info)
  )
    throw new Error('A timestamped Developer ID signature with hardened runtime is required.');
  run('/usr/bin/codesign', [
    '--verify',
    '--strict',
    '-R',
    `=anchor apple generic and certificate leaf = H"${config.identity}"`,
    path,
  ]);
}

export function loadDistribution(root = process.cwd()) {
  const path = resolve(root, distributionPin);
  if (!existsSync(path))
    throw new Error(
      'Run yarn distribution:setup with your Developer ID fingerprint, Team ID and notarization profile first.',
    );
  const config = validateDistributionConfig(JSON.parse(readFileSync(path, 'utf8')));
  const helper = resolve(root, config.helper);
  if (!existsSync(helper) || sha256(helper) !== config.brokerHash)
    throw new Error(
      'The frozen public credential helper is missing or changed. Restore it; do not regenerate it during an update.',
    );
  if (sha256(resolve(root, 'src-tauri/broker/BirdSQLCredentials.swift')) !== config.sourceHash)
    throw new Error('The frozen helper source changed. A deliberate migration is required.');
  verifyDistributionSignature(helper, config);
  return config;
}

export function distributionEnvironment(config, env, root = process.cwd()) {
  validateDistributionConfig(config);
  if (env.TAURI_CONFIG || env.BIRDSQL_CREDENTIAL_BROKER || env.BIRDSQL_CREDENTIAL_BROKER_SHA256)
    throw new Error(
      'Remove development/local helper and TAURI_CONFIG overrides before a public release.',
    );
  const clean = Object.fromEntries(
    Object.entries(env).filter(([name]) => !name.startsWith('APPLE_')),
  );
  return {
    ...clean,
    APPLE_SIGNING_IDENTITY: config.identity,
    BIRDSQL_DISTRIBUTION_SIGNER: config.identity,
    CARGO_TARGET_DIR: resolve(root, '.tools/birdsql-distribution/target'),
    CARGO_BUILD_JOBS: env.CARGO_BUILD_JOBS || '2',
    BIRDSQL_CREDENTIAL_BROKER: resolve(root, config.helper),
    BIRDSQL_CREDENTIAL_BROKER_SHA256: config.brokerHash,
  };
}

export function assertAccepted(response) {
  if (
    response.status !== 'Accepted' ||
    typeof response.id !== 'string' ||
    !/^[a-f0-9-]{36}$/i.test(response.id)
  )
    throw new Error(
      `Apple notarization has not accepted this artifact (status: ${response.status ?? 'unknown'}).`,
    );
  return response.id;
}

function licenseFiles(directory, declaredFile) {
  const files = new Set();
  function visit(subdirectory, insideLicenses = false) {
    for (const entry of readdirSync(join(directory, subdirectory), { withFileTypes: true })) {
      const path = join(subdirectory, entry.name);
      if (entry.isDirectory() && entry.name !== 'node_modules' && !entry.name.startsWith('.')) {
        visit(path, insideLicenses || /^licen[cs]es$/i.test(entry.name));
      } else if (
        entry.isFile() &&
        (insideLicenses ||
          /^(licen[cs]e|copying|notice|copyright)([-_][\w.-]+|\.(txt|md|rst|spdx|MIT|BSD-[\w.-]+))?$/i.test(
            entry.name,
          ))
      ) {
        files.add(path);
      }
    }
  }
  visit('');
  if (declaredFile) {
    const path = relative(realpathSync(directory), realpathSync(resolve(directory, declaredFile)));
    if (path === '..' || path.startsWith(`..${sep}`))
      throw new Error('A declared license is outside its dependency package.');
    files.add(path);
  }
  return [...files].sort();
}

export function thirdPartyNotices(root, env) {
  const sections = [
    `BirdSQL application code license\n\n${readFileSync(join(root, 'LICENSE'), 'utf8')}`,
    readFileSync(join(root, 'THIRD_PARTY_NOTICES.md'), 'utf8').trimEnd(),
  ];
  function include(name, version, license, directory, repository, declaredFile) {
    const files = licenseFiles(directory, declaredFile);
    if (name === 'llama-cpp-sys-2' && !files.includes('llama.cpp/LICENSE'))
      throw new Error('The bundled llama.cpp license is missing.');
    const texts = files.map((file) => `${file}\n${readFileSync(join(directory, file), 'utf8')}`);
    sections.push(
      `${name} ${version}\nLicense: ${license || 'See upstream license'}\n${repository || ''}\n${texts.join('\n\n')}`,
    );
  }
  const visited = new Set();
  function javascript(name, from) {
    let directory = from;
    let manifest;
    while (true) {
      const candidate = join(directory, 'node_modules', name, 'package.json');
      if (existsSync(candidate)) {
        manifest = candidate;
        break;
      }
      const parent = dirname(directory);
      if (parent === directory) throw new Error(`Cannot locate third-party dependency: ${name}`);
      directory = parent;
    }
    if (visited.has(manifest)) return;
    visited.add(manifest);
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    include(
      pkg.name,
      pkg.version,
      typeof pkg.license === 'string' ? pkg.license : JSON.stringify(pkg.license),
      dirname(manifest),
      typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url,
    );
    for (const dependency of Object.keys(pkg.dependencies || {}))
      javascript(dependency, dirname(manifest));
  }
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const modelLicense = join(root, 'src-tauri/models/LICENSE-QWEN.txt');
  sections.push(`Qwen coding model license\n${readFileSync(modelLicense, 'utf8')}`);
  const supplements = join(root, 'third-party');
  for (const file of licenseFiles(supplements)) {
    sections.push(`${file}\n${readFileSync(join(supplements, file), 'utf8')}`);
  }
  const patches = join(root, 'patches');
  for (const file of readdirSync(patches)
    .filter((name) => name.endsWith('-LICENSE.txt'))
    .sort()) {
    sections.push(
      `${file.slice(0, -'-LICENSE.txt'.length)} patch license\n${readFileSync(join(patches, file), 'utf8')}`,
    );
  }
  for (const dependency of Object.keys(pkg.dependencies)) javascript(dependency, root);
  const metadata = JSON.parse(
    capture(
      'cargo',
      [
        'metadata',
        '--locked',
        '--format-version',
        '1',
        '--manifest-path',
        join(root, 'src-tauri/Cargo.toml'),
      ],
      { env, maxBuffer: 32 * 1024 * 1024 },
    ),
  );
  const crates = metadata.packages
    .filter((pkg) => pkg.source)
    .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  for (const pkg of crates) {
    const source =
      pkg.source === 'registry+https://github.com/rust-lang/crates.io-index'
        ? `https://crates.io/api/v1/crates/${encodeURIComponent(pkg.name)}/${encodeURIComponent(pkg.version)}/download`
        : pkg.source;
    include(
      pkg.name,
      pkg.version,
      pkg.license,
      dirname(pkg.manifest_path),
      [pkg.repository, source].filter(Boolean).join('\n'),
      pkg.license_file,
    );
  }
  return sections.join('\n\n' + '='.repeat(72) + '\n\n') + '\n';
}
