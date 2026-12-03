import { EventEmitter } from 'node:events';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import appdmg from 'appdmg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBrandedDmg } from '../../scripts/release/installer.mjs';

const { run } = vi.hoisted(() => ({ run: vi.fn<(command: string, args: string[]) => string>() }));
vi.mock('appdmg', () => ({ default: vi.fn() }));
vi.mock('../../scripts/release/distribution.mjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../scripts/release/distribution.mjs')>()),
  run,
}));

const roots: string[] = [];
const options = { version: '1.2.3', minimumMacOS: '12.0' };
type Mutation = 'none' | 'staging' | 'mounted' | 'source';

function setup(mutation: Mutation) {
  const root = mkdtempSync(join(tmpdir(), 'birdsql-dmg-layout-'));
  roots.push(root);
  const app = join(root, 'BirdSQL.app'),
    target = join(root, 'installer.dmg');
  const executable = 'Contents/MacOS/fieldwork';
  mkdirSync(join(app, 'Contents/MacOS'), { recursive: true });
  writeFileSync(join(app, executable), 'Fixture application', { mode: 0o755 });
  symlinkSync('fieldwork', join(app, 'Contents/MacOS/relative-alias'));
  let stagedApp = '';
  run.mockImplementation((command, args) => {
    if (command === '/usr/bin/ditto') {
      stagedApp = args[1];
      cpSync(args[0], stagedApp, { recursive: true, verbatimSymlinks: true });
      if (mutation === 'staging')
        writeFileSync(join(stagedApp, executable), 'changed staging copy');
    } else if (command === '/usr/bin/hdiutil' && args[0] === 'attach') {
      const mount = args[args.indexOf('-mountpoint') + 1];
      cpSync(stagedApp, join(mount, 'BirdSQL.app'), { recursive: true, verbatimSymlinks: true });
      symlinkSync('/Applications', join(mount, 'Applications'));
      mkdirSync(join(mount, '.background'));
      writeFileSync(join(mount, '.DS_Store'), '0000Bud1 Finder layout fixture');
      writeFileSync(join(mount, '.background/background.tiff'), 'background fixture');
      writeFileSync(join(mount, '.VolumeIcon.icns'), 'volume icon fixture');
      if (mutation === 'mounted')
        writeFileSync(join(mount, 'BirdSQL.app', executable), 'changed mounted copy');
    } else if (command === '/usr/bin/hdiutil' && args[0] === 'detach') {
      if (mutation === 'source') writeFileSync(join(app, executable), 'changed source');
    } else if (command !== '/usr/bin/codesign' || args[0] !== '--verify') {
      throw new Error('Unexpected command in simulated installer build');
    }
    return '';
  });
  vi.mocked(appdmg).mockImplementation((input) => {
    const image = new EventEmitter();
    writeFileSync(input!.target, 'simulated disk image');
    queueMicrotask(() => image.emit('finish'));
    return image as ReturnType<typeof appdmg>;
  });
  return { root, app, target };
}

afterEach(() => {
  vi.resetAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('installer bundle integrity', () => {
  it('publishes a verified image after detaching it and removes its private workspace', async () => {
    const { root, app, target } = setup('none');
    const layout = await createBrandedDmg(process.cwd(), app, target, options);
    expect(layout).toEqual({
      version: 1,
      dsStoreSHA256: expect.stringMatching(/^[0-9a-f]{64}$/),
      backgroundSHA256: expect.stringMatching(/^[0-9a-f]{64}$/),
      volumeIconSHA256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(run.mock.calls.map(([command, args]) => [command, args[0]])).toEqual([
      ['/usr/bin/ditto', app],
      ['/usr/bin/hdiutil', 'attach'],
      ['/usr/bin/codesign', '--verify'],
      ['/usr/bin/hdiutil', 'detach'],
    ]);
    expect(readFileSync(target, 'utf8')).toBe('simulated disk image');
    expect(readdirSync(root).sort()).toEqual(['BirdSQL.app', 'installer.dmg']);
  });

  it.each([
    ['staging', 'staging copy differs'],
    ['mounted', 'mounted installer differs'],
    ['source', 'source application changed'],
  ] as const)(
    'withholds publication when the %s bundle changes during packaging',
    async (mutation, message) => {
      const { root, app, target } = setup(mutation);
      await expect(createBrandedDmg(process.cwd(), app, target, options)).rejects.toThrow(message);
      expect(existsSync(target)).toBe(false);
      expect(readdirSync(root)).toEqual(['BirdSQL.app']);
    },
  );
});
