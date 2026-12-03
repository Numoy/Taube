import { existsSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function isEntrypoint(moduleUrl) {
  const entry = process.argv[1];
  return Boolean(
    entry && existsSync(entry) && pathToFileURL(realpathSync(entry)).href === moduleUrl,
  );
}
