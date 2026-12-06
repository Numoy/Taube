import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { resolve, join } from 'node:path';
import { toolchainEnvironment } from '../toolchain.mjs';
import { assertBundleNotRunning } from './credential-broker.mjs';
import {
  loadDistribution,
  distributionEnvironment,
  sha256,
  run,
  capture,
  verifyDistributionSignature,
  assertAccepted,
  thirdPartyNotices,
} from './distribution.mjs';
import { createUpdaterAssets, verifyUpdaterAssets } from './updater.mjs';
import { readBuildInfo, verifyBuildInfo } from '../build-info.mjs';
import { checkVersions } from '../version.mjs';
import { createWebsiteAssets } from './website-release.mjs';
import { createBrandedDmg, publishInstaller, verifyInstallerLayout } from './installer.mjs';

try {
  if (process.platform !== 'darwin') throw new Error('Public macOS packaging requires macOS.');
  const [mode = 'build', ...extra] = process.argv.slice(2);
  if (
    (extra.length && mode !== 'updater') ||
    !['build', 'notarize', 'verify', 'updater', 'website'].includes(mode)
  )
    throw new Error('Usage: yarn distribution [build|notarize|verify|updater|website]');
  const root = process.cwd();
  checkVersions(root);
  const config = loadDistribution(root);
  const env = distributionEnvironment(config, toolchainEnvironment(), root);
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const tauri = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  if (
    tauri.productName !== 'BirdSQL' ||
    tauri.identifier !== config.identifier ||
    tauri.version !== pkg.version ||
    !/^\d+\.\d+\.\d+$/.test(pkg.version)
  )
    throw new Error('BirdSQL name, identifier and versions must agree before distribution.');
  const output = resolve('release', `${pkg.version}-macos-arm64`);
  const app = join(output, 'BirdSQL.app');
  const builtApp = join(env.CARGO_TARGET_DIR, 'release/bundle/macos/BirdSQL.app');
  const helper = join(app, 'Contents/Helpers/birdsql-credentials');
  const dmgName = `BirdSQL-${pkg.version}-macos-arm64.dmg`;
  const dmg = join(output, dmgName);
  const manifest = join(output, 'release.json');
  const buildRecord = join(output, 'build.json');
  const sign = (path, runtime = true) =>
    run('/usr/bin/codesign', [
      '--force',
      '--sign',
      config.identity,
      ...(runtime ? ['--options', 'runtime'] : []),
      '--timestamp',
      path,
    ]);
  const verifyApp = (path = app) => {
    const packagedHelper = join(path, 'Contents/Helpers/birdsql-credentials');
    if (sha256(packagedHelper) !== config.brokerHash)
      throw new Error('Packaged public helper differs from its frozen pin.');
    verifyDistributionSignature(packagedHelper, config);
    verifyDistributionSignature(path, config);
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', path]);
  };
  mkdirSync(output, { recursive: true });
  if (mode === 'build') {
    if (existsSync(manifest))
      throw new Error(
        'This version has already been notarized. Bump all application versions before building another public release.',
      );
    assertBundleNotRunning(app);
    assertBundleNotRunning(builtApp);
    const source = readBuildInfo(root);
    if (source.dirty)
      throw new Error('Commit the release source before building public distribution assets.');
    run(
      process.execPath,
      [resolve('node_modules/@tauri-apps/cli/tauri.js'), 'build', '--bundles', 'app', '--no-sign'],
      { env },
    );
    if (readBuildInfo(root).sourceHash !== source.sourceHash)
      throw new Error('Source changed while building the release.');
    rmSync(app, { recursive: true, force: true });
    run('/usr/bin/ditto', [builtApp, app]);
    mkdirSync(join(app, 'Contents/Helpers'), { recursive: true });
    copyFileSync(env.BIRDSQL_CREDENTIAL_BROKER, helper);
    writeFileSync(
      join(app, 'Contents/Resources/THIRD-PARTY-NOTICES.txt'),
      thirdPartyNotices(root, env),
    );
    writeFileSync(
      join(app, 'Contents/Resources/BirdSQL-build.json'),
      JSON.stringify(source, null, 2) + '\n',
    );
    sign(app);
    verifyApp();
    writeFileSync(
      buildRecord,
      JSON.stringify(
        {
          ...source,
          executableSHA256: sha256(join(app, 'Contents/MacOS/fieldwork')),
          helperSHA256: config.brokerHash,
        },
        null,
        2,
      ) + '\n',
    );
    console.log(
      `Signed app prepared at ${app}. Run yarn distribution notarize to produce the distributable DMG.`,
    );
  } else if (mode === 'notarize') {
    if (existsSync(manifest))
      throw new Error('This release is already finalized. Run yarn distribution verify.');
    verifyApp();
    const build = JSON.parse(readFileSync(buildRecord, 'utf8'));
    verifyBuildInfo(app, build);
    if (build.version !== pkg.version)
      throw new Error('The signed build version does not match the release version.');
    if (
      build.executableSHA256 !== sha256(join(app, 'Contents/MacOS/fieldwork')) ||
      build.helperSHA256 !== config.brokerHash
    )
      throw new Error('The signed app differs from its build record. Rebuild before notarization.');
    const notarize = (path, name, staple = true) => {
      const logPath = join(output, `${name}-notarization.json`);
      const result = spawnSync(
        '/usr/bin/xcrun',
        [
          'notarytool',
          'submit',
          path,
          '--keychain-profile',
          config.notaryProfile,
          '--wait',
          '--output-format',
          'json',
        ],
        { encoding: 'utf8', timeout: 4 * 60 * 60 * 1000 },
      );
      writeFileSync(logPath, result.stdout || result.stderr || String(result.error), {
        mode: 0o600,
      });
      let response;
      try {
        response = JSON.parse(result.stdout);
      } catch {
        throw new Error(`Notarization failed. Inspect ${logPath}.`);
      }
      if (response.status !== 'Accepted' && response.id) {
        const log = capture('/usr/bin/xcrun', [
          'notarytool',
          'log',
          response.id,
          '--keychain-profile',
          config.notaryProfile,
        ]);
        writeFileSync(join(output, `${name}-notarization-details.json`), log, { mode: 0o600 });
      }
      const id = assertAccepted(response);
      if (staple) {
        run('/usr/bin/xcrun', ['stapler', 'staple', path]);
        run('/usr/bin/xcrun', ['stapler', 'validate', path]);
      }
      return id;
    };
    const archive = join(output, 'BirdSQL-notarization.zip');
    rmSync(archive, { force: true });
    run('/usr/bin/ditto', ['-c', '-k', '--keepParent', app, archive]);
    const appSubmission = notarize(archive, 'app', false);
    run('/usr/bin/xcrun', ['stapler', 'staple', app]);
    run('/usr/bin/xcrun', ['stapler', 'validate', app]);
    verifyApp();
    const { installerLayout, dmgSubmission } = await publishInstaller(dmg, async (stagedDmg) => {
      const installerLayout = await createBrandedDmg(root, app, stagedDmg, {
        version: pkg.version,
        minimumMacOS: tauri.bundle.macOS.minimumSystemVersion,
      });
      sign(stagedDmg, false);
      const dmgSubmission = notarize(stagedDmg, 'dmg');
      run('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=2', app]);
      run('/usr/sbin/spctl', [
        '--assess',
        '--type',
        'open',
        '--context',
        'context:primary-signature',
        '--verbose=2',
        stagedDmg,
      ]);
      return { installerLayout, dmgSubmission };
    });
    const checksum = sha256(dmg);
    writeFileSync(join(output, 'SHA256SUMS.txt'), `${checksum}  ${dmgName}\n`);
    copyFileSync(
      join(app, 'Contents/Resources/THIRD-PARTY-NOTICES.txt'),
      join(output, 'THIRD-PARTY-NOTICES.txt'),
    );
    writeFileSync(
      manifest,
      JSON.stringify(
        {
          product: 'BirdSQL',
          version: pkg.version,
          architecture: 'arm64',
          minimumMacOS: tauri.bundle.macOS.minimumSystemVersion,
          filename: dmgName,
          sha256: checksum,
          teamId: config.teamId,
          ...build,
          installerLayout,
          appSubmission,
          dmgSubmission,
          notarizedAt: new Date().toISOString(),
        },
        null,
        2,
      ) + '\n',
    );
    rmSync(archive, { force: true });
    console.log(`Notarized installer ready: ${dmg}`);
  } else if (mode === 'updater') {
    const release = JSON.parse(readFileSync(manifest, 'utf8'));
    verifyBuildInfo(app, release);
    if (release.sha256 !== sha256(dmg)) throw new Error('The notarized installer changed.');
    verifyApp();
    run('/usr/bin/xcrun', ['stapler', 'validate', app]);
    createUpdaterAssets(root, output, release, tauri, extra);
    console.log(
      `Signed updater archive and latest.json prepared in ${output}. Hosting is still required.`,
    );
  } else {
    const release = JSON.parse(readFileSync(manifest, 'utf8'));
    verifyBuildInfo(app, release);
    if (release.version !== pkg.version)
      throw new Error('The release version does not match the application version.');
    if (
      release.filename !== dmgName ||
      release.sha256 !== sha256(dmg) ||
      release.helperSHA256 !== config.brokerHash ||
      release.teamId !== config.teamId ||
      release.executableSHA256 !== sha256(join(app, 'Contents/MacOS/fieldwork'))
    )
      throw new Error(
        'Final release manifest does not match the installer, executable or frozen helper.',
      );
    assertAccepted({ status: 'Accepted', id: release.appSubmission });
    assertAccepted({ status: 'Accepted', id: release.dmgSubmission });
    if (release.updateFilename) verifyUpdaterAssets(output, release, tauri.plugins.updater.pubkey);
    verifyApp();
    for (const path of [app, dmg]) run('/usr/bin/xcrun', ['stapler', 'validate', path]);
    run('/usr/bin/codesign', [
      '--verify',
      '--strict',
      '-R',
      `=anchor apple generic and certificate leaf = H"${config.identity}"`,
      dmg,
    ]);
    run('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=2', app]);
    run('/usr/sbin/spctl', [
      '--assess',
      '--type',
      'open',
      '--context',
      'context:primary-signature',
      '--verbose=2',
      dmg,
    ]);
    const mountpoint = mkdtempSync(join(output, '.installer-verification-'));
    let mounted = false;
    try {
      run('/usr/bin/hdiutil', ['attach', '-readonly', '-nobrowse', '-mountpoint', mountpoint, dmg]);
      mounted = true;
      const installedApp = join(mountpoint, 'BirdSQL.app');
      verifyApp(installedApp);
      verifyBuildInfo(installedApp, release);
      if (release.installerLayout) verifyInstallerLayout(mountpoint, release.installerLayout);
      if (
        sha256(join(installedApp, 'Contents/MacOS/fieldwork')) !== release.executableSHA256 ||
        sha256(join(installedApp, 'Contents/Resources/THIRD-PARTY-NOTICES.txt')) !==
          sha256(join(output, 'THIRD-PARTY-NOTICES.txt')) ||
        readlinkSync(join(mountpoint, 'Applications')) !== '/Applications'
      )
        throw new Error('DMG contents differ from the verified release.');
      run('/usr/bin/xcrun', ['stapler', 'validate', installedApp]);
      run('/usr/sbin/spctl', ['--assess', '--type', 'execute', '--verbose=2', installedApp]);
    } finally {
      if (mounted) run('/usr/bin/hdiutil', ['detach', mountpoint]);
      rmdirSync(mountpoint);
    }
    console.log(`Verified notarized installer: ${dmg}`);
    if (mode === 'website') {
      if (!release.updateFilename)
        throw new Error('Prepare the signed updater before preparing website assets.');
      console.log(
        `Verified website files prepared at ${createWebsiteAssets(output, release)}. Copy them into the existing website; no files were uploaded.`,
      );
    }
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
