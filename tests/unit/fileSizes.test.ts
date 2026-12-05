import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { runFileSizeCheck } from '../../scripts/check-file-sizes.mjs';

function checkInProcess(cwd: string) {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const status = runFileSizeCheck(cwd, {
    log: (message) => stdout.push(message),
    error: (message) => stderr.push(message),
  });
  return { status, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
}

const checkSubprocess = (cwd: string) =>
  spawnSync(process.execPath, [resolve('scripts/check-file-sizes.mjs')], { cwd, encoding: 'utf8' });

it('checks tracked and new source files, including a last line without a newline', () => {
  const root = mkdtempSync(join(tmpdir(), 'birdsql-lines-'));
  try {
    execFileSync('git', ['init', '--quiet'], { cwd: root });
    writeFileSync(join(root, 'app.rs'), 'line\r\n'.repeat(1000));
    execFileSync('git', ['add', 'app.rs'], { cwd: root });
    writeFileSync(join(root, 'yarn.lock'), 'entry\n'.repeat(1001));
    expect(checkInProcess(root).status).toBe(0);
    writeFileSync(join(root, 'new file.tsx'), 'line\n'.repeat(1000) + 'last');
    const failed = checkInProcess(root);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('new file.tsx has 1001 lines');
    rmSync(join(root, 'new file.tsx'));
    writeFileSync(join(root, 'NOTES'), 'entry\n'.repeat(1001));
    expect(checkInProcess(root).stderr).toContain('NOTES has 1001 lines');
    rmSync(join(root, 'NOTES'));
    writeFileSync(
      join(root, 'art.bin'),
      Buffer.concat([Buffer.from([0]), Buffer.from('x\n'.repeat(1200))]),
    );
    rmSync(join(root, 'app.rs'));
    expect(checkInProcess(root).status).toBe(0);
    expect(checkSubprocess(root).status).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each(['standalone', 'inside another checkout'])(
  'checks the extracted source archive %s using its own ignore rules',
  (location) => {
    const parent = mkdtempSync(join(tmpdir(), 'birdsql-archive-'));
    const archive = join(parent, 'extracted');
    const oversized = 'entry\n'.repeat(1001);
    try {
      if (location === 'inside another checkout') {
        execFileSync('git', ['init', '--quiet'], { cwd: parent });
        writeFileSync(join(parent, '.gitignore'), 'extracted/\n');
      }
      mkdirSync(join(archive, 'src-tauri', 'target'), { recursive: true });
      writeFileSync(join(archive, '.gitignore'), 'src-tauri/target/\n*.log\n!source.log\n');
      writeFileSync(join(archive, 'src-tauri/target/generated.rs'), oversized);
      writeFileSync(join(archive, 'build.log'), oversized);
      expect(checkInProcess(archive).status).toBe(0);
      writeFileSync(join(archive, 'source.log'), oversized);
      const failed = checkInProcess(archive);
      expect(failed.status).toBe(1);
      expect(failed.stderr.trim()).toBe('source.log has 1001 lines (limit 1000)');
      expect(existsSync(join(archive, '.git'))).toBe(false);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  },
);
