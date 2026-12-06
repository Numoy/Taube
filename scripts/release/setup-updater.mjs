import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { resolve } from 'node:path';

const pin = resolve('.birdsql-updater.json');
const privateKey = resolve('.tools/birdsql-updater/updater.key');
const publicKey = resolve('src-tauri/updater-public-key.txt');
const service = 'local.fieldwork.postgres.build.updater-signing';
const account = 'stable';
try {
  if (process.platform !== 'darwin' || process.argv.length !== 2)
    throw new Error('Run yarn updater:setup on the macOS release machine.');
  if (existsSync(pin)) {
    const config = JSON.parse(readFileSync(pin, 'utf8'));
    if (
      config.service !== service ||
      config.account !== account ||
      config.privateKey !== privateKey ||
      !existsSync(privateKey) ||
      config.publicKey !== readFileSync(publicKey, 'utf8').trim()
    )
      throw new Error(
        'Restore the original updater signing key, pin and public key. Refusing key replacement.',
      );
    execFileSync(
      '/usr/bin/security',
      ['find-generic-password', '-s', service, '-a', account, '-w'],
      { stdio: 'pipe' },
    );
    console.log('Existing updater signing key and Keychain password verified.');
  } else {
    const previous = spawnSync(
      '/usr/bin/security',
      ['find-generic-password', '-s', service, '-a', account],
      { stdio: 'pipe' },
    );
    if (existsSync(privateKey) || existsSync(publicKey) || previous.status === 0)
      throw new Error(
        'An updater key already exists without its pin. Restore the original setup; do not generate a replacement key.',
      );
    if (previous.status !== 44)
      throw new Error('The updater signing Keychain status could not be checked.');
    mkdirSync(resolve('.tools/birdsql-updater'), { recursive: true, mode: 0o700 });
    const password = randomBytes(48).toString('base64url');
    try {
      execFileSync(
        process.execPath,
        [
          resolve('node_modules/@tauri-apps/cli/tauri.js'),
          'signer',
          'generate',
          '-p',
          password,
          '-w',
          privateKey,
          '--ci',
        ],
        { stdio: 'pipe' },
      );
      chmodSync(privateKey, 0o600);
      execFileSync(
        '/usr/bin/security',
        ['add-generic-password', '-s', service, '-a', account, '-w', password],
        { stdio: 'pipe' },
      );
    } catch {
      throw new Error(
        'Updater key initialization did not finish. Preserve any generated key and restore/review its setup before retrying.',
      );
    }
    const key = readFileSync(privateKey + '.pub', 'utf8').trim();
    writeFileSync(publicKey, key + '\n', { flag: 'wx' });
    writeFileSync(
      pin,
      JSON.stringify({ privateKey, publicKey: key, service, account }, null, 2) + '\n',
      { flag: 'wx', mode: 0o600 },
    );
    console.log(
      'Encrypted updater key created. Its password is in Keychain; back up both privately. Only the public key belongs in Git.',
    );
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
