import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { capture } from './distribution.mjs';
import { createBrandedDmg } from './installer.mjs';

try {
  const [source = '/Applications/BirdSQL.app', ...extra] = process.argv.slice(2);
  if (extra.length || process.platform !== 'darwin')
    throw new Error('Usage on macOS: yarn installer:preview [path/to/BirdSQL.app]');
  const app = resolve(source),
    plist = join(app, 'Contents/Info.plist');
  const field = (name) =>
    capture('/usr/bin/plutil', ['-extract', name, 'raw', '-o', '-', plist]).trim();
  if (field('CFBundleIdentifier') !== 'local.fieldwork.postgres')
    throw new Error('Choose an existing signed BirdSQL application.');
  const version = field('CFBundleShortVersionString'),
    minimumMacOS = field('LSMinimumSystemVersion');
  const directory = resolve('verification/installer');
  mkdirSync(directory, { recursive: true });
  const output = mkdtempSync(join(directory, 'preview-'));
  const target = join(output, 'BirdSQL-installer-preview.dmg');
  const layout = await createBrandedDmg(process.cwd(), app, target, { version, minimumMacOS });
  writeFileSync(
    join(output, 'preview.json'),
    JSON.stringify({ preview: true, applicationVersion: version, layout }, null, 2) + '\n',
  );
  console.log(
    `Installer preview: ${target}\nContains the existing BirdSQL ${version} app. This preview DMG is unsigned and is not a public release. The installed app was not changed.`,
  );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
