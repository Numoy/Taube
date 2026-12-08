import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

if (process.platform !== 'darwin') throw new Error('Taube signing-key protection requires macOS.');
const args = process.argv.slice(2);
if (args.length !== 1 || !['inspect', 'harden'].includes(args[0]))
  throw new Error('Use yarn node scripts/release/protect-signing-key.mjs inspect|harden.');
const pin = JSON.parse(readFileSync(resolve('.taube-signing.json'), 'utf8'));
if (
  pin.name !== 'Taube Local Signing' ||
  !/^[A-Fa-f0-9]{40}$/.test(pin.identity) ||
  typeof pin.keychain !== 'string' ||
  !pin.keychain.startsWith('/')
)
  throw new Error('The dedicated Taube signing identity configuration is invalid.');
const directory = mkdtempSync(join(tmpdir(), 'taube-signing-policy-'));
try {
  const utility = join(directory, 'signing-key-access');
  execFileSync(
    '/usr/bin/xcrun',
    [
      'swiftc',
      '-parse-as-library',
      '-module-cache-path',
      join(directory, 'cache'),
      resolve('scripts/release/SigningKeyAccess.swift'),
      '-o',
      utility,
    ],
    { stdio: 'inherit' },
  );
  execFileSync(utility, [args[0], pin.identity, pin.keychain], { stdio: 'inherit' });
} finally {
  rmSync(directory, { recursive: true, force: true });
}
