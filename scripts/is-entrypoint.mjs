import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function isEntrypoint(moduleUrl) {
  const entry = process.argv[1];
  if (!entry || !existsSync(entry)) return false;
  const target = fileURLToPath(moduleUrl);
  return existsSync(target) && realpathSync(entry) === realpathSync(target);
}
