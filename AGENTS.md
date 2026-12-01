# Working on BirdSQL

Use the [contributor guide](CONTRIBUTING.md) to set up the toolchain and choose tests. The [architecture guide](docs/ARCHITECTURE.md) explains how windows, sessions and result tabs own their state.

## Development

- Use the Yarn version in `package.json` and preserve both `yarn.lock` and `src-tauri/Cargo.lock`.
- Use the `codex/` prefix for agent work branches. Keep commit messages short and omit attribution trailers. Ask the maintainer immediately before creating or pushing any Git tag.
- Add source comments only when explicitly requested. Preserve required generated files.
- Diagnose backend errors from logs and the PostgreSQL error response. If Sentry is configured, check the event first.
- Use disposable PostgreSQL fixtures for mutation tests. Run typechecking, lint, formatting, strict Clippy and the affected test suites. Keep native compilation concurrency bounded and run the full WebKit suite separately. Report any failed checks and their outcome. [Verification](docs/VERIFICATION.md)

## Compatibility

Keep the `local.fieldwork.postgres` application identifier and the internal `fieldwork` names. Existing installations depend on them. Preserve SQL files, projects, connection metadata and Keychain entries when changing persistence or diagnosing an issue.

The signed credential helper validates its parent. Keep its source, signed bytes, signing identity and Keychain access controls intact across routine updates. If the helper is missing, restore the pinned copy from the signing Mac. [Signing and state transfer](docs/SIGNING_AND_STATE.md)

Use an isolated app for native tests and preserve the working session. Quit the installed app normally before replacing it at `/Applications/BirdSQL.app`. Unregister temporary app copies after testing. Keep signing material, private configuration, application state, native screenshots and verification logs outside Git.

## Releases

Public builds use Developer ID signing and the frozen public helper. Preserve the existing updater signing key, its Keychain password and the feed URL. Create update archives only after final signing, notarization and stapling. [Distribution](docs/DISTRIBUTION.md) · [Updates](docs/UPDATES.md)
