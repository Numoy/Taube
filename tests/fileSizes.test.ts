import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

it('checks tracked and new source files, including a last line without a newline', () => {
  const root = mkdtempSync(join(tmpdir(), 'birdsql-lines-'));
  const check = () => spawnSync(process.execPath, [resolve('scripts/check-file-sizes.mjs')], { cwd: root, encoding: 'utf8' });
  try {
    execFileSync('git', ['init', '--quiet'], { cwd: root });
    writeFileSync(join(root, 'app.rs'), 'line\r\n'.repeat(1000));
    execFileSync('git', ['add', 'app.rs'], { cwd: root });
    writeFileSync(join(root, 'yarn.lock'), 'entry\n'.repeat(1001));
    expect(check().status).toBe(0);
    writeFileSync(join(root, 'new file.tsx'), 'line\n'.repeat(1000) + 'last');
    const failed = check();
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('new file.tsx has 1001 lines');
    rmSync(join(root, 'new file.tsx'));
    writeFileSync(join(root, 'NOTES'), 'entry\n'.repeat(1001));
    expect(check().stderr).toContain('NOTES has 1001 lines');
    rmSync(join(root, 'NOTES'));
    writeFileSync(join(root, 'art.bin'), Buffer.concat([Buffer.from([0]), Buffer.from('x\n'.repeat(1200))]));
    rmSync(join(root, 'app.rs'));
    expect(check().status).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
