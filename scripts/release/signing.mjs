import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function signingEnvironment(args, env, platform = process.platform, root = process.cwd()) {
  const command = args.find((arg) => !/^(-v+|--verbose)$/.test(arg));
  if (platform !== 'darwin' || !['build', 'bundle'].includes(command)) return env;
  const path = resolve(root, '.birdsql-signing.json');
  const pinned = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).identity : undefined;
  if (existsSync(path) && (typeof pinned !== 'string' || !/^[A-Fa-f0-9]{40}$/.test(pinned)))
    throw new Error('Invalid BirdSQL signing fingerprint. Restore .birdsql-signing.json.');
  if (
    pinned &&
    env.APPLE_SIGNING_IDENTITY &&
    env.APPLE_SIGNING_IDENTITY.toUpperCase() !== pinned.toUpperCase()
  ) {
    throw new Error(
      'APPLE_SIGNING_IDENTITY differs from the pinned BirdSQL identity. Refusing to change Keychain identity.',
    );
  }
  const identity = pinned || env.APPLE_SIGNING_IDENTITY;
  if (!identity || identity === '-')
    throw new Error(
      'BirdSQL macOS builds require a persistent signing identity. Run yarn signing:setup first.',
    );
  if (args.some((arg) => arg === '--no-sign' || arg.startsWith('--no-sign=')))
    throw new Error('BirdSQL packaged builds must retain their persistent signature.');
  if (env.TAURI_CONFIG || args.some((arg) => arg.startsWith('--config') || /^-[vd]*c/.test(arg)))
    throw new Error(
      'Use the BirdSQL configuration file for signed builds; config overrides could change its identity.',
    );
  return { ...env, APPLE_SIGNING_IDENTITY: identity };
}
