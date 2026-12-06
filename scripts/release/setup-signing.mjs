import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';

if (process.platform !== 'darwin') throw new Error('Local Keychain signing setup requires macOS.');
const config = resolve('.birdsql-signing.json');
const keychain = join(homedir(), 'Library/Keychains/login.keychain-db');
const identities = execFileSync(
  '/usr/bin/security',
  ['find-identity', '-p', 'codesigning', keychain],
  { encoding: 'utf8' },
);
if (existsSync(config)) {
  const { identity } = JSON.parse(readFileSync(config, 'utf8'));
  if (typeof identity !== 'string' || !/^[A-Fa-f0-9]{40}$/.test(identity))
    throw new Error(
      'The pinned BirdSQL signing fingerprint is invalid. Restore the original configuration; no certificate was replaced.',
    );
  if (!identities.toUpperCase().includes(identity.toUpperCase()))
    throw new Error(
      'The pinned BirdSQL signing identity is missing from the login Keychain. Restore its certificate and private key; no replacement was created.',
    );
  console.log(`BirdSQL already pins signing identity ${identity}. No certificate was replaced.`);
  process.exit(0);
}
const name = 'BirdSQL Local Signing';
const matches = [...identities.matchAll(/([A-F0-9]{40}) "BirdSQL Local Signing"/g)].map(
  (match) => match[1],
);
const unique = [...new Set(matches)];
if (unique.length > 1)
  throw new Error(
    'Multiple BirdSQL signing identities exist; select the original certificate before continuing.',
  );
let identity = unique[0];
if (!identity) {
  const temp = mkdtempSync(join(tmpdir(), 'birdsql-signing-'));
  try {
    const password = join(temp, 'password');
    const key = join(temp, 'key.pem');
    const cert = join(temp, 'certificate.pem');
    const archive = join(temp, 'identity.p12');
    const options = join(temp, 'openssl.cnf');
    const passphrase = randomBytes(32).toString('hex');
    writeFileSync(password, `${passphrase}\n${passphrase}\n`, { mode: 0o600 });
    writeFileSync(
      options,
      '[req]\ndistinguished_name=dn\nx509_extensions=signing\nprompt=no\n[dn]\nCN=BirdSQL Local Signing\n[signing]\nbasicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,codeSigning\nsubjectKeyIdentifier=hash\n',
      { mode: 0o600 },
    );
    execFileSync(
      '/usr/bin/openssl',
      [
        'req',
        '-new',
        '-newkey',
        'rsa:3072',
        '-x509',
        '-sha256',
        '-days',
        '3650',
        '-config',
        options,
        '-keyout',
        key,
        '-out',
        cert,
        '-passout',
        `file:${password}`,
      ],
      { stdio: 'pipe' },
    );
    execFileSync(
      '/usr/bin/openssl',
      [
        'pkcs12',
        '-export',
        '-name',
        name,
        '-inkey',
        key,
        '-in',
        cert,
        '-out',
        archive,
        '-passin',
        `file:${password}`,
        '-passout',
        `file:${password}`,
      ],
      { stdio: 'pipe' },
    );
    const result = execFileSync(
      '/usr/bin/openssl',
      ['x509', '-in', cert, '-noout', '-fingerprint', '-sha1'],
      { encoding: 'utf8' },
    );
    identity = result.split('=')[1].trim().replaceAll(':', '');
    try {
      execFileSync(
        '/usr/bin/security',
        ['import', archive, '-k', keychain, '-P', passphrase, '-T', '/usr/bin/codesign'],
        { stdio: 'pipe' },
      );
    } catch {
      throw new Error('Could not import the BirdSQL signing identity into the login Keychain.');
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
writeFileSync(config, JSON.stringify({ name, identity, keychain }, null, 2) + '\n', {
  mode: 0o600,
  flag: 'wx',
});
console.log(`Pinned ${name}: ${identity}. Private key stored in the login Keychain.`);
