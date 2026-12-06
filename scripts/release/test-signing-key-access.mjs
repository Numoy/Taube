import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';

if (process.platform !== 'darwin') throw new Error('The signing ACL fixture requires macOS.');
const temporary = mkdtempSync(join(tmpdir(), 'birdsql-signing-acl-test-'));
const keychain = join(
  homedir(),
  'Library/Keychains',
  `birdsql-synthetic-signing-acl-${randomUUID()}.keychain`,
);
const password = `owned-fixture-${randomUUID()}`;
const run = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: 'utf8', stdio: 'pipe', ...options });
let created = false;
try {
  const passwordFile = join(temporary, 'password');
  const options = join(temporary, 'certificate.cnf');
  const privateKey = join(temporary, 'key.pem');
  const certificate = join(temporary, 'certificate.pem');
  const archive = join(temporary, 'identity.p12');
  writeFileSync(passwordFile, `${password}\n${password}\n`, { mode: 0o600 });
  writeFileSync(
    options,
    '[req]\ndistinguished_name=dn\nx509_extensions=signing\nprompt=no\n[dn]\nCN=BirdSQL Local Signing\n[signing]\nbasicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=critical,codeSigning\n',
    { mode: 0o600 },
  );
  run('/usr/bin/openssl', [
    'req',
    '-new',
    '-newkey',
    'rsa:2048',
    '-x509',
    '-sha256',
    '-days',
    '2',
    '-config',
    options,
    '-keyout',
    privateKey,
    '-out',
    certificate,
    '-passout',
    `file:${passwordFile}`,
  ]);
  run('/usr/bin/openssl', [
    'pkcs12',
    '-export',
    '-name',
    'BirdSQL Local Signing',
    '-inkey',
    privateKey,
    '-in',
    certificate,
    '-out',
    archive,
    '-passin',
    `file:${passwordFile}`,
    '-passout',
    `file:${passwordFile}`,
  ]);
  const fingerprint = run('/usr/bin/openssl', [
    'x509',
    '-in',
    certificate,
    '-noout',
    '-fingerprint',
    '-sha1',
  ])
    .split('=')[1]
    .trim()
    .replaceAll(':', '')
    .toLowerCase();
  const configuration = join(temporary, 'FixtureConfiguration.swift');
  writeFileSync(
    configuration,
    `enum FixtureConfiguration { static let keychainPath = ${JSON.stringify(keychain)}; static let fingerprint = ${JSON.stringify(fingerprint)}; static let password = ${JSON.stringify(password)} }\n`,
    { mode: 0o600 },
  );
  const probeSource = join(temporary, 'SigningProbe.swift');
  writeFileSync(
    probeSource,
    `import Foundation\nimport Security\nimport CryptoKit\n@main enum Probe { static func main() {\nSecKeychainSetUserInteractionAllowed(false)\nvar keychain: SecKeychain?\nguard SecKeychainOpen(FixtureConfiguration.keychainPath, &keychain) == 0, let keychain else { exit(2) }\nvar result: CFTypeRef?\nlet query: [String: Any] = [kSecClass as String:kSecClassCertificate,kSecMatchSearchList as String:[keychain],kSecMatchLimit as String:kSecMatchLimitAll,kSecReturnRef as String:true]\nguard SecItemCopyMatching(query as CFDictionary,&result) == 0, let certificates = result as? [SecCertificate], let certificate = certificates.first(where: { Insecure.SHA1.hash(data: SecCertificateCopyData($0) as Data).map { String(format:"%02x",$0) }.joined() == FixtureConfiguration.fingerprint }) else { exit(3) }\nvar identity: SecIdentity?\nguard SecIdentityCreateWithCertificate(keychain,certificate,&identity) == 0, let identity else { exit(4) }\nvar key: SecKey?\nguard SecIdentityCopyPrivateKey(identity,&key) == 0, let key else { exit(5) }\nvar error: Unmanaged<CFError>?\nlet signature = SecKeyCreateSignature(key,.rsaSignatureMessagePKCS1v15SHA256,Data("synthetic signature".utf8) as CFData,&error)\nlet code = error.map { CFErrorGetCode($0.takeRetainedValue()) } ?? 0\nprint(signature == nil ? "denied:\\(code)" : "signed")\n} }\n`,
  );
  const probe = join(temporary, 'signing-probe');
  const utility = join(temporary, 'signing-key-access');

  const compile = (source, output, flags = []) =>
    run('/usr/bin/xcrun', [
      'swiftc',
      '-parse-as-library',
      '-module-cache-path',
      join(temporary, 'cache'),
      ...flags,
      source,
      configuration,
      '-o',
      output,
    ]);
  const policyFunctions = join(temporary, 'PolicyFunctions.swift');
  const policyChecks = join(temporary, 'PolicyChecks.swift');
  const policyExecutable = join(temporary, 'policy-checks');
  writeFileSync(
    policyFunctions,
    readFileSync(resolve('scripts/release/SigningKeyAccess.swift'), 'utf8').replace('@main\n', ''),
  );
  writeFileSync(
    policyChecks,
    `import Foundation
import Security
@main enum PolicyChecks {
    static func main() {
        var access: SecAccess?
        precondition(SecAccessCreate("Synthetic policy only" as CFString, [] as CFArray, &access) == 0)
        var trusted: SecTrustedApplication?
        precondition(SecTrustedApplicationCreateFromPath("/usr/bin/codesign", &trusted) == 0)
        func check(_ applications: CFArray?, _ flags: UInt16, _ tags: [String], _ expected: Bool) {
            var entry: SecACL?
            precondition(SecACLCreateWithSimpleContents(access!, applications, "Synthetic rule" as CFString, SecKeychainPromptSelector(rawValue: flags), &entry) == 0)
            precondition(SecACLUpdateAuthorizations(entry!, tags as CFArray) == 0)
            precondition(signingPolicy([entry!]).hardened == expected)
        }
        check([] as CFArray, 256, protectedAuthorizations, true)
        check([] as CFArray, 0, protectedAuthorizations, true)
        check(nil, 1, protectedAuthorizations, false)
        check([trusted!] as CFArray, 1, protectedAuthorizations, false)
        for tag in protectedAuthorizations { check([] as CFArray, 256, [tag], true) }
        print("10 in-memory modern macOS policy checks passed; no Keychain item changed.")
    }
}
`,
  );
  run('/usr/bin/xcrun', [
    'swiftc',
    '-parse-as-library',
    '-module-cache-path',
    join(temporary, 'cache'),
    policyFunctions,
    policyChecks,
    '-o',
    policyExecutable,
  ]);
  assert.match(run(policyExecutable, []), /10 in-memory modern macOS policy checks passed/);
  compile(probeSource, probe);
  run('/usr/bin/codesign', ['--force', '--sign', '-', probe]);
  compile(resolve('scripts/release/SigningKeyAccess.swift'), utility, [
    '-D',
    'BIRDSQL_ACL_FIXTURE',
  ]);
  run('/usr/bin/security', ['create-keychain', '-p', password, keychain]);
  created = true;
  run('/usr/bin/security', ['unlock-keychain', '-p', password, keychain]);
  run('/usr/bin/security', [
    'import',
    archive,
    '-k',
    keychain,
    '-P',
    password,
    '-T',
    '/usr/bin/codesign',
    '-T',
    probe,
  ]);
  const signingInformation = spawnSync('/usr/bin/codesign', ['-dvvv', probe], { encoding: 'utf8' });
  const probeHash = signingInformation.stderr.match(/^CDHash=(.+)$/m)?.[1];
  assert.match(probeHash ?? '', /^[a-f0-9]{40}$/);
  run('/usr/bin/security', [
    'set-key-partition-list',
    '-t',
    'private',
    '-s',
    '-S',
    `cdhash:${probeHash},apple-tool:`,
    '-k',
    password,
    `${keychain}-db`,
  ]);
  assert.equal(run(probe, []).trim(), 'signed');
  const inspect = JSON.parse(run(utility, ['inspect', fingerprint, keychain]));
  assert.equal(inspect.requiresSigningApproval, false);
  const upgradedKeychain = `${keychain}-db`;
  const before = run('/usr/bin/security', ['dump-keychain', '-a', upgradedKeychain]);
  assert.match(before, /version: 512/);
  assert.equal(run(probe, []).trim(), 'signed');
  const after = run('/usr/bin/security', ['dump-keychain', '-a', upgradedKeychain]);
  assert.equal(after, before);
  const again = JSON.parse(run(utility, ['inspect', fingerprint, keychain]));
  assert.equal(again.requiresSigningApproval, false);
  assert.throws(() => run(utility, ['harden', '0'.repeat(40), keychain]));
  console.log(
    'Signing ACL fixture passed: 10 in-memory policy checks, read-only exact identity inspection, existing synthetic signing, unchanged stored ACLs, and wrong-fingerprint rejection. Production key untouched by this test.',
  );
} finally {
  if (created) run('/usr/bin/security', ['delete-keychain', `${keychain}-db`]);
  rmSync(temporary, { recursive: true, force: true });
}
