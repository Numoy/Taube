import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { updateManifest, verifyUpdaterSignature } from '../../scripts/release/updater.mjs';

function signed(version = '1.2.3') {
  const pair = generateKeyPairSync('ed25519');
  const id = randomBytes(8);
  const rawKey = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const publicKey = Buffer.from(
    `untrusted comment: ephemeral test key\n${Buffer.concat([Buffer.from('Ed'), id, rawKey]).toString('base64')}\n`,
  ).toString('base64');
  const bytes = Buffer.from('synthetic update archive');
  const signature = sign(null, createHash('blake2b512').update(bytes).digest(), pair.privateKey);
  const comment = `timestamp:1\tfile:test.app.tar.gz\tversion:${version}`;
  const envelope = [
    'untrusted comment: ephemeral test signature',
    Buffer.concat([Buffer.from('ED'), id, signature]).toString('base64'),
    `trusted comment: ${comment}`,
    sign(null, Buffer.concat([signature, Buffer.from(comment)]), pair.privateKey).toString(
      'base64',
    ),
  ].join('\n');
  return { bytes, publicKey, signature: Buffer.from(envelope).toString('base64') };
}

describe('signed updater release artifacts', () => {
  it('verifies the archive and binds the advertised version to the authenticated trusted comment', () => {
    const fixture = signed();
    expect(() =>
      verifyUpdaterSignature(fixture.bytes, fixture.signature, fixture.publicKey, '1.2.3'),
    ).not.toThrow();
    expect(() =>
      verifyUpdaterSignature(fixture.bytes, fixture.signature, fixture.publicKey, '9.9.9'),
    ).toThrow('version');
  });
  it('rejects changed archive bytes, foreign keys, forged version comments and malformed signatures', () => {
    const fixture = signed();
    expect(() =>
      verifyUpdaterSignature(
        Buffer.from('changed archive'),
        fixture.signature,
        fixture.publicKey,
        '1.2.3',
      ),
    ).toThrow('verification');
    expect(() =>
      verifyUpdaterSignature(fixture.bytes, fixture.signature, signed().publicKey, '1.2.3'),
    ).toThrow();
    const forged = Buffer.from(
      Buffer.from(fixture.signature, 'base64').toString().replace('version:1.2.3', 'version:9.9.9'),
    ).toString('base64');
    expect(() => verifyUpdaterSignature(fixture.bytes, forged, fixture.publicKey, '9.9.9')).toThrow(
      'verification',
    );
    expect(() =>
      verifyUpdaterSignature(fixture.bytes, 'invalid', fixture.publicKey, '1.2.3'),
    ).toThrow();
  });
  it('generates only a complete supported-platform HTTPS feed and bounds untrusted release notes', () => {
    expect(
      updateManifest(
        '1.2.3',
        'https://example.com/app.tar.gz',
        'signature',
        'Notes',
        '2026-10-21T10:00:00Z',
      ).platforms['darwin-aarch64'],
    ).toEqual({ url: 'https://example.com/app.tar.gz', signature: 'signature' });
    for (const url of [
      'http://example.com/app',
      'https://user:password@example.com/app',
      'https://example.com/app#fragment',
    ])
      expect(() => updateManifest('1.2.3', url, 'signature', '', '')).toThrow('HTTPS');
    expect(() =>
      updateManifest('1.2.3', 'https://example.com/app', 'signature', 'x'.repeat(16_385), ''),
    ).toThrow('notes');
  });
});
