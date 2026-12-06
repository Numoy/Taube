import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import appdmg from 'appdmg';
import {
  createBrandedDmg,
  installerSpecification,
  publishInstaller,
  verifyInstallerLayout,
  type InstallerLayoutRecord,
} from '../../scripts/release/installer.mjs';
import { sha256 } from '../../scripts/release/distribution.mjs';

const { run } = vi.hoisted(() => ({ run: vi.fn<(command: string, args: string[]) => string>() }));
vi.mock('appdmg', () => ({ default: vi.fn() }));
vi.mock('../../scripts/release/distribution.mjs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../scripts/release/distribution.mjs')>()),
  run,
}));

const roots: string[] = [];
const options = { version: '0.3.7', minimumMacOS: '12.0' };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'birdsql-installer-test-'));
  roots.push(root);
  const app = join(root, 'BirdSQL.app');
  mkdirSync(join(app, 'Contents/MacOS'), { recursive: true });
  mkdirSync(join(app, 'Contents/Helpers'), { recursive: true });
  writeFileSync(join(app, 'Contents/MacOS/fieldwork'), 'signed executable fixture', {
    mode: 0o755,
  });
  writeFileSync(join(app, 'Contents/Helpers/birdsql-credentials'), 'frozen helper fixture', {
    mode: 0o755,
  });
  symlinkSync('MacOS/fieldwork', join(app, 'Contents/executable-link'));
  mkdirSync(join(root, 'branding/installer'), { recursive: true });
  for (const name of ['background.png', 'background@2x.png'])
    copyFileSync(resolve('branding/installer', name), join(root, 'branding/installer', name));
  mkdirSync(join(root, 'src-tauri/icons'), { recursive: true });
  writeFileSync(join(root, 'src-tauri/icons/icon.icns'), 'volume icon fixture');
  return { root, app, target: join(root, 'BirdSQL-preview.dmg') };
}

function layout(root: string, app: string) {
  mkdirSync(root, { recursive: true });
  cpSync(app, join(root, 'BirdSQL.app'), { recursive: true, verbatimSymlinks: true });
  symlinkSync('/Applications', join(root, 'Applications'));
  mkdirSync(join(root, '.background'));
  writeFileSync(join(root, '.background/background.tiff'), 'retina background fixture');
  writeFileSync(join(root, '.VolumeIcon.icns'), 'volume icon fixture');
  writeFileSync(join(root, '.DS_Store'), Buffer.from([0, 0, 0, 1, 66, 117, 100, 49, 0, 0, 0, 0]));
  return {
    version: 1,
    dsStoreSHA256: sha256(join(root, '.DS_Store')),
    backgroundSHA256: sha256(join(root, '.background/background.tiff')),
    volumeIconSHA256: sha256(join(root, '.VolumeIcon.icns')),
  } satisfies InstallerLayoutRecord;
}

function mockCopy() {
  vi.mocked(run).mockImplementation((command, args) => {
    if (command === '/usr/bin/ditto')
      cpSync(args[0], args[1], { recursive: true, verbatimSymlinks: true });
    return '';
  });
}

afterEach(() => {
  vi.resetAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('branded installer integrity', () => {
  it('places exactly the app and Applications link on the matching Retina layout without signing overrides', () => {
    const spec = installerSpecification('/project', '/signed/BirdSQL.app');
    expect(spec.window.size).toEqual({ width: 720, height: 480 });
    expect(spec['icon-size']).toBe(104);
    expect(spec.contents).toEqual([
      { x: 210, y: 250, type: 'file', path: '/signed/BirdSQL.app', name: 'BirdSQL.app' },
      { x: 510, y: 250, type: 'link', path: '/Applications', name: 'Applications' },
    ]);
    expect(spec).not.toHaveProperty('code-sign');
    expect(spec.background).toBe('/project/branding/installer/background.png');
    expect(spec.format).toBe('UDZO');
  });

  it.each(['background.png', 'background@2x.png'])(
    'rejects mismatched %s before staging an application',
    async (name) => {
      const { root, app, target } = fixture();
      const path = join(root, 'branding/installer', name);
      const bytes = readFileSync(path);
      bytes.writeUInt32BE(100, 16);
      writeFileSync(path, bytes);
      await expect(createBrandedDmg(root, app, target, options)).rejects.toThrow(
        'background dimensions',
      );
      expect(run).not.toHaveBeenCalled();
      expect(appdmg).not.toHaveBeenCalled();
      expect(existsSync(target)).toBe(false);
    },
  );

  it('refuses an existing installer or a dangling destination symlink without replacing either', async () => {
    const { root, app, target } = fixture();
    writeFileSync(target, 'published installer');
    await expect(createBrandedDmg(root, app, target, options)).rejects.toThrow('already exists');
    expect(readFileSync(target, 'utf8')).toBe('published installer');
    rmSync(target);
    symlinkSync(join(root, 'missing-original.dmg'), target);
    await expect(createBrandedDmg(root, app, target, options)).rejects.toThrow('already exists');
    expect(lstatSync(target).isSymbolicLink()).toBe(true);
    expect(appdmg).not.toHaveBeenCalled();
  });

  it('cleans private staging after a builder error and preserves the signed source and helper', async () => {
    const { root, app, target } = fixture();
    const executable = join(app, 'Contents/MacOS/fieldwork');
    const helper = join(app, 'Contents/Helpers/birdsql-credentials');
    const before = [sha256(executable), sha256(helper)];
    mockCopy();
    vi.mocked(appdmg).mockImplementation(() => {
      const emitter = new EventEmitter();
      queueMicrotask(() => emitter.emit('error', new Error('Synthetic image creation failure')));
      return emitter as ReturnType<typeof appdmg>;
    });
    await expect(createBrandedDmg(root, app, target, options)).rejects.toThrow(
      'Synthetic image creation failure',
    );
    expect(readdirSync(root).filter((name) => name.startsWith('.installer-build-'))).toEqual([]);
    expect(existsSync(target)).toBe(false);
    expect([sha256(executable), sha256(helper)]).toEqual(before);
    expect(lstatSync(executable).mode & 0o777).toBe(0o755);
  });

  it('detaches and cleans a mounted verification failure before publishing an installer', async () => {
    const { root, app, target } = fixture();
    let stagedApp = '';
    vi.mocked(run).mockImplementation((command, args) => {
      if (command === '/usr/bin/ditto') {
        stagedApp = args[1];
        cpSync(args[0], stagedApp, { recursive: true, verbatimSymlinks: true });
      }
      if (command === '/usr/bin/hdiutil' && args[0] === 'attach')
        layout(args[args.indexOf('-mountpoint') + 1], stagedApp);
      if (command === '/usr/bin/codesign')
        throw new Error('Synthetic signature verification failure');
      return '';
    });
    vi.mocked(appdmg).mockImplementation((input) => {
      const emitter = new EventEmitter();
      writeFileSync(input!.target, 'unverified disk image');
      queueMicrotask(() => emitter.emit('finish'));
      return emitter as ReturnType<typeof appdmg>;
    });
    await expect(createBrandedDmg(root, app, target, options)).rejects.toThrow(
      'Synthetic signature verification failure',
    );
    expect(run).toHaveBeenCalledWith('/usr/bin/hdiutil', [
      'detach',
      expect.stringContaining('/mounted'),
    ]);
    expect(existsSync(target)).toBe(false);
    expect(readdirSync(root).filter((name) => name.startsWith('.installer-build-'))).toEqual([]);
  });

  it('detects changed artwork, layout, visible contents and shortcut targets in a mounted release', () => {
    const { root, app } = fixture();
    const mounted = join(root, 'mounted');
    const record = layout(mounted, app);
    expect(() => verifyInstallerLayout(mounted, record)).not.toThrow();
    const background = join(mounted, '.background/background.tiff');
    writeFileSync(background, 'changed artwork');
    expect(() => verifyInstallerLayout(mounted, record)).toThrow('differs from its release record');
    writeFileSync(background, 'retina background fixture');
    writeFileSync(join(mounted, 'Unexpected.txt'), 'extra payload');
    expect(() => verifyInstallerLayout(mounted, record)).toThrow('only BirdSQL');
    rmSync(join(mounted, 'Unexpected.txt'));
    unlinkSync(join(mounted, 'Applications'));
    symlinkSync('/tmp', join(mounted, 'Applications'));
    expect(() => verifyInstallerLayout(mounted, record)).toThrow('Applications shortcut');
    unlinkSync(join(mounted, 'Applications'));
    symlinkSync('/Applications', join(mounted, 'Applications'));
    writeFileSync(join(mounted, '.DS_Store'), 'invalid Finder metadata');
    expect(() => verifyInstallerLayout(mounted, record)).toThrow('Finder layout is invalid');
    unlinkSync(join(mounted, '.VolumeIcon.icns'));
    symlinkSync(join(root, 'src-tauri/icons/icon.icns'), join(mounted, '.VolumeIcon.icns'));
    expect(() => verifyInstallerLayout(mounted, record)).toThrow('not a regular file');
    expect(() => verifyInstallerLayout(mounted, { ...record, version: 2 as unknown as 1 })).toThrow(
      'layout record is invalid',
    );
  });
});

describe('final installer publication', () => {
  it('keeps a failed notarization private and allows a successful retry without overwriting a release', async () => {
    const { root, target } = fixture();
    const prepare = vi.fn(async (staged: string) => {
      expect(existsSync(target)).toBe(false);
      writeFileSync(staged, 'signed but not notarized');
      throw new Error('Synthetic notarization failure');
    });
    await expect(publishInstaller(target, prepare)).rejects.toThrow(
      'Synthetic notarization failure',
    );
    expect(existsSync(target)).toBe(false);
    expect(readdirSync(root).filter((name) => name.startsWith('.installer-release-'))).toEqual([]);
    await expect(
      publishInstaller(target, async (staged) => {
        expect(existsSync(target)).toBe(false);
        writeFileSync(staged, 'signed, notarized and stapled');
        return { submission: 'accepted' };
      }),
    ).resolves.toEqual({ submission: 'accepted' });
    expect(readFileSync(target, 'utf8')).toBe('signed, notarized and stapled');
    expect(readdirSync(root).filter((name) => name.startsWith('.installer-release-'))).toEqual([]);
    prepare.mockClear();
    await expect(publishInstaller(target, prepare)).rejects.toThrow('already exists');
    expect(prepare).not.toHaveBeenCalled();
    expect(readFileSync(target, 'utf8')).toBe('signed, notarized and stapled');
  });

  it('preserves a destination created during preparation and leaves retained mount staging untouched', async () => {
    const { root, target } = fixture();
    await expect(
      publishInstaller(target, async (staged) => {
        writeFileSync(staged, 'new finalized installer');
        writeFileSync(target, 'concurrent finalized installer');
      }),
    ).rejects.toThrow();
    expect(readFileSync(target, 'utf8')).toBe('concurrent finalized installer');
    expect(readdirSync(root).filter((name) => name.startsWith('.installer-release-'))).toEqual([]);
    rmSync(target);
    let retained = '';
    await expect(
      publishInstaller(target, async (staged) => {
        retained = join(staged, '..', '.installer-build-retained', 'mounted');
        mkdirSync(retained, { recursive: true });
        writeFileSync(join(retained, 'mount-marker'), 'preserved mounted content');
        throw new Error('Synthetic detach failure');
      }),
    ).rejects.toThrow('Synthetic detach failure');
    expect(existsSync(target)).toBe(false);
    expect(readFileSync(join(retained, 'mount-marker'), 'utf8')).toBe('preserved mounted content');

    await expect(publishInstaller(join(root, 'invalid.zip'), async () => {})).rejects.toThrow(
      'DMG destination',
    );
    await expect(
      publishInstaller(target, async (staged) => {
        symlinkSync(join(root, 'missing.dmg'), staged);
      }),
    ).rejects.toThrow('not a regular disk image');
    await expect(createBrandedDmg(root, join(root, 'Wrong.app'), target, options)).rejects.toThrow(
      'existing BirdSQL.app',
    );
  });
});
