# In-app updates

BirdSQL 0.1.1 introduced signed macOS updates. Users of 0.1.0 must install the [current DMG](https://marvinmaerz.com/projects/birdsql/) manually once to obtain the updater. Existing projects, SQL files and Keychain items remain in place.

The configured feed at [latest.json](https://marvinmaerz.com/downloads/birdsql/latest.json) serves version 0.3.6 as of 24 November 2026. The public archive, signature and installer match the finalized release, and the feed is served as JSON with `Cache-Control: no-cache`. The isolated 0.1.11 → 0.3.6 update and tampering-rejection probe passed; an independent-Mac update remains unverified. See the [verification guide](VERIFICATION.md) for the published artifact hashes and native test scope.

## User flow

The public build checks on startup by default, with a six-hour check interval shared across project windows. The update dialog has a persistent startup-check preference and is available through BirdSQL or Help > Check for Updates. Automatic checks never download, install or restart. A new version appears as an Update button. Download Update verifies the release, then offers Restart and Install.

Installation requires the app to run from `/Applications/BirdSQL.app`. Every open project window must finish operations and successfully save its workspace and completion learning. Pending grid edits, transactions, queries or dialogs cancel installation. Missing acknowledgements cancel after 30 seconds. A failed download, signature, validation or save leaves the current app in place. A failed installation keeps the workspace open and offers a retry or manual DMG replacement.

The implementation uses Tauri updater 2.14.0. HTTPS is required, downgrades are disabled, and the Minisign signature must authenticate the same version announced by the feed. Before installation BirdSQL extracts the archive into an owned temporary directory, rejects unsupported paths/links/permissions and oversized packages, checks the bundle identifier/executable/version, compares the credential helper byte for byte, verifies the pinned Developer ID certificate, and requires Gatekeeper acceptance. The updater verifies the signature again when installing. No direct updater install command is exposed to the webview.

## Signing key and backup

There are two independent signing requirements: Apple Developer ID/notarization and the updater's Ed25519 key. Restore both on a replacement build Mac. The updater public key is committed in `src-tauri/updater-public-key.txt` and embedded in `tauri.conf.json`; neither is a secret. Preserve it for existing installations.

Initial setup was performed once with `yarn updater:setup`. That command now verifies the existing setup and refuses to replace a missing or mismatched key. Transfer these privately:

- `.tools/birdsql-updater/updater.key`: encrypted private updater key.
- `.birdsql-updater.json`: ignored key location/public-key pin and Keychain item names. Adjust only its private file location after an intentional directory move.
- The password in the build Mac's Keychain generic item, service `local.fieldwork.postgres.build.updater-signing`, account `stable`.

An encrypted key without its password cannot sign releases. Keep a separate secure backup of both; use Keychain Access or a secure migration mechanism, without printing secrets into chat, logs or shell history. Do not commit or host any of these files. If the key or password is lost, stop and plan a deliberate migration; generating a new key prevents existing installations from accepting updates.

The exact public credential helper, Developer ID identity and distribution pin must also be restored according to [Signing and state transfer](SIGNING_AND_STATE.md). Routine updates never regenerate or re-sign that helper.

## Prepare a release

Keep all four application version entries in agreement with `yarn version:check` and use a new version for changed release bytes. Run the gates in [Distribution](DISTRIBUTION.md), commit the source, then:

```sh
yarn updater:setup
CARGO_BUILD_JOBS=2 yarn distribution build
yarn distribution notarize
yarn distribution updater
yarn distribution verify
```

On the first run, the updater reads `docs/releases/<version>.txt` when present. Pass `--notes` to use a different file. Use `--base-url https://example.com/releases/` to change the archive download directory. Running the command again preserves the verified notes and archive URL unless you override them. Changing the feed URL embedded in the application requires a new build.

The updater archive is created only after the final helper, notices, Developer ID signature, notarization and stapled ticket are present. Automatic Tauri updater artifacts are deliberately unused because they would precede those steps. The release command cryptographically verifies the resulting signature and version and writes:

- `BirdSQL-VERSION-macos-arm64.app.tar.gz` and `.sig`.
- `latest.json`, the static `darwin-aarch64` manifest with its embedded signature.
- Updated `SHA256SUMS.txt`, `release.json` and `UPDATE-HOSTING.txt`.
- A separate `public/` folder containing only the DMG, archive, signature, feed, checksums, third-party notices and release notes for later upload.

A finalized archive is immutable. Running the updater command again verifies and reuses it; it may update notes/hosting URLs without changing signed app bytes. Public assets are the DMG, updater archive, signature, feed, checksum list, release notes and third-party notices. Build records, notarization logs, private keys and helper caches stay private.

## Host the approved release

1. Upload the versioned archive at the HTTPS URL in `latest.json`. Keep older versioned archives immutable and available.
2. Serve `latest.json` at the configured feed URL as `application/json` with `Cache-Control: no-cache`. Publish it after the archive is available.
3. Keep the signature and checksums alongside the archive and provide the notarized DMG as a manual fallback.
4. Verify a real download and update from an older installed release on an independent Mac, including saved credentials and offline launch. Local fixtures do not establish behavior across all macOS versions.

Run `yarn distribution website` to prepare a verified overlay of the versioned download assets and cache headers. Publish the entire set atomically, retaining older immutable binaries. Keep the download page at `/projects/birdsql/` and the existing binary and feed URLs under `/downloads/birdsql/`. Check that every asset in the published feed is available and matches its checksum.

## Isolated native verification

The opt-in release test uses only a temporary copy of the older app. It checks the real updater's signature/version policy, corrupted payload rejection, frozen-helper validation, app replacement, stapled ticket and Gatekeeper. It never replaces `/Applications/BirdSQL.app` or opens a user's databases.

```sh
BIRDSQL_TEST_UPDATE_RELEASE="$PWD/release/0.3.6-macos-arm64" BIRDSQL_TEST_PREVIOUS_APP="$PWD/release/0.1.11-macos-arm64/BirdSQL.app" BIRDSQL_TEST_UPDATE_SIGNER=ORIGINAL_CERTIFICATE_SHA1 CARGO_BUILD_JOBS=2 yarn rust test --manifest-path src-tauri/Cargo.toml --test updater_release -- --ignored --nocapture
```

Choose the exact release test; do not run all ignored tests. This probe is offline and does not substitute for hosted HTTPS/download or a user-visible restart test.

Primary reference: [Tauri updater](https://v2.tauri.app/plugin/updater/).
