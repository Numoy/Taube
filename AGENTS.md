# BirdSQL development

Read `README.md` and `docs/CONTINUING.md` before changing the application. For a new computer, start with `docs/NEW_MAC.md`. Signing and local application state have a separate transfer procedure in `docs/SIGNING_AND_STATE.md`.

## Working rules

- Use Yarn only. `package.json` pins Yarn 4.18.0; preserve `yarn.lock` and `src-tauri/Cargo.lock`.
- Keep commit messages short and omit AI attribution and Co-Authored-By trailers.
- Never create or push a Git tag without asking the user immediately before doing so. A release plan is not tag authorization.
- Use `codex/` for new work branches.
- Do not add source comments unless the user explicitly requests them. Preserve required generated files.
- Trace backend failures from real logs and structured PostgreSQL errors. If Sentry is configured, check its actual event first. This repository currently has no Sentry integration.
- Run relevant typecheck, lint, tests, Rust formatting and strict Clippy gates after code changes. Use the commands in `docs/NEW_MAC.md` and report actual failures and retries.
- Use isolated synthetic PostgreSQL fixtures for mutation tests. Do not run test SQL against the user's saved databases.
- Keep temporary build concurrency bounded and run the full WebKit suite separately from heavy native compilation.

## Compatibility and credentials

- Keep the product name BirdSQL and application identifier `local.fieldwork.postgres`. The internal `fieldwork` crate/executable names are intentional compatibility details.
- Preserve existing projects, SQL files, saved connection metadata and Keychain items. Do not reset application storage to resolve a bug.
- Preserve the frozen credential helper and its source during routine updates. Its exact signed bytes, signing identity and parent validation are part of the credential access boundary.
- Do not regenerate a missing helper, replace a signing certificate, change Keychain ACLs or disable validation as a shortcut around a failed build. Follow the documented restore or deliberate migration path.
- Never commit signing configuration, private keys, certificate archives, passwords, application state, native screenshots or local verification logs. They are intentionally ignored.
- Keep one canonical installed app at `/Applications/BirdSQL.app`. Quit an older instance normally before replacing it. Remove/unregister temporary app copies after verification; preserve the working session while testing.

## Release direction

Public distribution uses the separate Developer ID workflow in `docs/DISTRIBUTION.md`. Do not publish local-only signed builds as a finished public release. Preserve the public signing pin and exact timestamped public helper across updates, separately from the established local channel.

Signed in-app updates use `docs/UPDATES.md`. Preserve the original updater public/private key and its Keychain password. Generate updater archives only after final signing, notarization and stapling. Keep the feed URL and established signing key compatible with installed versions.
