# Public macOS distribution

BirdSQL has a separate Developer ID release channel for direct downloads. The supported installer is Apple Silicon/arm64, with macOS 12 declared as the minimum. Intel and universal builds are rejected until their helper and native behavior are implemented and tested. Signed in-app updates are hosted alongside the installer; see [Updates](UPDATES.md). Manual DMG replacement remains available.

Download the notarized Apple Silicon installer from the [BirdSQL download page](https://marvinmaerz.com/projects/birdsql/). Binary assets and the signed update feed live under `/downloads/birdsql/`. The 0.3.6 installer and update archive checksums are recorded in [Verification](VERIFICATION.md).

Publish the verified contents of the website overlay. Keep signing credentials, local pin files, helper caches and notarization logs on the release host. The generated overlay contains versioned binaries, signatures, checksums, release notes, third-party notices and feed cache headers. The download page itself is maintained separately.

## Version allocation and source identity

From 0.3.7, DMG creation uses the branded [installer design](INSTALLER.md). `yarn installer:preview` exercises the same layout with a copy of an existing signed app without needing the public release identity. Previews are unsigned DMGs and are not release artifacts.

Both local and public builds share one version history. Fetch and merge current `main` before allocating the next version. Run `yarn version:set <version>`, add `docs/releases/<version>.txt`, and commit/push the reservation before packaging. The command updates package.json, tauri.conf.json, Cargo.toml and the application entry in Cargo.lock together and refuses reuse of any recorded version. It does not create tags.

Public packaging requires a clean checkout and rejects source changes during the build. About shows the Git revision; the signed `Contents/Resources/BirdSQL-build.json` includes the version, full revision, dirty flag and source hash. Notarization, release verification and mounted-DMG verification compare that signed resource with the external release record, so copying an unrelated build record cannot silently relabel an app. Older release artifacts without this resource keep their historical verification records; rebuilding them requires a new version.

## Signing channels and first-time setup

`yarn package` continues to use the established local signing workflow. Public releases use `yarn distribution`; they never overwrite `.birdsql-signing.json`, its helper cache or the original helper source.

The public workflow requires an installed **Developer ID Application** certificate/private key, an Apple Developer team, and a working `notarytool` Keychain profile. Apple Distribution and Apple Development certificates are not accepted. `security find-identity -v -p codesigning` lists available fingerprints.

Store notarization credentials through `xcrun notarytool store-credentials` using an existing authorized App Store Connect API key or an Apple ID app-specific password. Enter secrets locally; do not paste them into Git, command history or chat. The following examples use the profile name `BirdSQL-Distribution`.

Initialize the new public channel explicitly, once:

```sh
yarn distribution:setup CERTIFICATE_SHA1 TEAM_ID BirdSQL-Distribution
```

Setup verifies Developer ID identity and notarization access, compiles the unchanged helper source with the exact public parent certificate fingerprint, signs it with hardened runtime and a secure timestamp, and freezes its bytes in `.tools/birdsql-distribution/credentials/birdsql-credentials`. The ignored `.birdsql-distribution.json` pins the signer, team, architecture, source hash, helper hash and Keychain profile. Both channels retain `local.fieldwork.postgres` and the same credential service/account format.

Back up the public pin, exact helper and original Developer ID private identity privately. On later builds, `yarn distribution:setup` without arguments only verifies the existing channel. A missing/changed helper, changed source or changed identity is an error requiring restoration or a deliberate migration. Do not re-sign or regenerate the public helper between updates. Certificate renewal requires a deliberate signer/helper/Keychain migration, not editing the fingerprint to bypass a check.

The first switch from local signing may require the user to authorize the new helper in Keychain. Existing projects, SQL files and Keychain items are retained; the workflow never resets storage or rewrites item ACLs. Silent access to credentials created by an older local signer is not assumed.

## Verify, build and notarize

Start with a clean source revision, and keep `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json` versions in agreement. Do not reuse a finalized public version for changed bytes.

```sh
yarn install --immutable
BIRDSQL_CREDENTIAL_BROKER="$PWD/.tools/birdsql-distribution/credentials/birdsql-credentials" FIELDWORK_POSTGRES_BIN="$(brew --prefix postgresql@17)/bin" RUST_TEST_THREADS=2 CARGO_BUILD_JOBS=2 yarn verify
yarn exec playwright install webkit
yarn test:ui
yarn node scripts/release/test-credential-broker.mjs --distribution
yarn node scripts/release/test-credential-broker.mjs --distribution --installed-helper
CARGO_BUILD_JOBS=2 yarn distribution build
yarn distribution notarize
yarn distribution updater --notes "docs/releases/$(node scripts/version.mjs check).txt"
yarn distribution verify
```

Run WebKit separately from heavy Rust compilation. The native helper probes create only synthetic owned credentials. They test changed signed parent binaries with an unchanged helper, exact credential persistence, malformed requests, a wrong parent identifier and unsafe entitlements. The installed-helper probe may ask for local Keychain authorization and deletes its owned synthetic item. It does not enumerate or read real credentials.

`distribution build` uses a separate Cargo target directory and strips automatic Tauri notarization credentials from its child environment. Tauri builds only an app; the wrapper then installs the frozen helper and generated dependency notices before final Developer ID signing. Local config/helper overrides are rejected. Notarization therefore sees the complete final app.

`distribution notarize` submits an app ZIP to Apple, requires an Accepted result, staples the app, creates a DMG containing the app and an Applications shortcut, signs and notarizes the DMG, and staples its ticket. The final app and DMG must pass Gatekeeper assessment. A pending/rejected submission does not produce a final release manifest. Inspect the ignored notarization logs for Apple's actual diagnostic before retrying a failure. Apple's first review of a new product can take substantially longer than later submissions.

Output is under `release/VERSION-macos-arm64/`:

- `BirdSQL-VERSION-macos-arm64.dmg`: the public installer.
- `SHA256SUMS.txt`: checksums of the final stapled DMG and generated updater files.
- `BirdSQL-VERSION-macos-arm64.app.tar.gz`, `.sig`, `latest.json`, `UPDATE-HOSTING.txt`: signed update assets and hosting instructions, generated after notarization.
- `THIRD-PARTY-NOTICES.txt`: dependency notices for distribution beside the installer.
- `release.json`: architecture, declared minimum OS, source revision/dirty status, signer team, frozen helper hash and accepted Apple submission IDs.
- `BirdSQL.app`: the signed, stapled app used to verify the installer.
- `public/`: only uploadable installer/update files, populated by `distribution updater`; it excludes app staging, pins and diagnostic logs.
- Notarization responses/logs: machine-local diagnostic evidence, not public assets.

Third-party license notices are embedded at `BirdSQL.app/Contents/Resources/THIRD-PARTY-NOTICES.txt` and copied beside the final installer. The generator records installed frontend production dependencies and the locked Rust dependency graph, including available upstream license/notice texts.

Restore the original updater key and its Keychain password before producing updater archives on another Mac. `yarn updater:setup` verifies an existing setup; do not replace the committed public key or an established private key. Follow [Updates](UPDATES.md) for the complete backup and publish order. Use release notes matching the actual version.

## Installation and release checks

Keep `/Applications/BirdSQL.app` as the canonical installed application. Quit a running older instance normally before replacing it. Preserve application support and Keychain state. Use only isolated synthetic PostgreSQL clusters for mutation checks.

Verify a real browser download's SHA-256, Gatekeeper assessment and the DMG/app stapled tickets before publishing broadly. Also test on a clean independent Mac, including an update and offline launch. Build-machine checks do not establish behavior on every supported macOS version, on an Intel Mac or with another user's Keychain. macOS 12 is a declared target; native verification on the current macOS version does not establish a physical macOS 12 test.

The packaging commands create local artifacts. Publish the release assets from the verified overlay prepared by `yarn distribution website` and update the existing download page separately.

Primary references: [Apple Developer ID](https://developer.apple.com/developer-id/), [Apple notarization workflow](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow), [Tauri macOS signing/notarization](https://v2.tauri.app/distribute/sign/macos/).
