import { rmSync } from 'node:fs';

export default function resetBrowserCoverage() {
  if (process.env.TAUBE_COVERAGE === '1')
    rmSync('coverage/webkit', { recursive: true, force: true });
}
