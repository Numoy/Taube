# Set up a macOS development environment

Clone the repository or download its source archive to run BirdSQL in development. The archive build shows “Build archive” in About. Signed packaging requires a Git checkout so the release can record its exact revision. Signing identities, the frozen credential-helper binary and your saved database projects are separate from the development setup.

## 1. Install prerequisites

Install Xcode Command Line Tools, Homebrew, Node 24, Corepack, CMake and PostgreSQL binaries. Full Xcode also works; launch it once to finish its setup if you install it.

```sh
xcode-select --install
```

After installing [Homebrew](https://brew.sh/):

```sh
brew install node@24 corepack postgresql@17 cmake
export PATH="$(brew --prefix node@24)/bin:$PATH"
corepack enable
```

Keep the Node 24 path in your shell configuration if another Node version is also installed. Corepack selects the Yarn version from this repository; do not install dependencies with another package manager.

Install Rust with [rustup](https://rust-lang.org/tools/install/). Restart your terminal or load the environment configured by the installer so `cargo`, `rustc` and `rustup` are available. The following versions have been used for verification.

| Component | Verified version |
| --- | --- |
| Node | 24.10.0 |
| Yarn | 4.18.0, pinned in `package.json` |
| Rust / Cargo | 1.99.1 |
| PostgreSQL test binaries | 17.11 |
| Architecture | Apple Silicon / arm64 |
| Native verification environment | macOS 27.0.1, Xcode 26.2 / SDK 26.2 |

These are the observed baseline, not a claim that older macOS versions or Intel have been natively verified. The app currently declares macOS 12 as its minimum deployment target.

## 2. Select the toolchain

Run these commands from the root of your Git checkout.

```sh
rustup toolchain install 1.99.1 --profile minimal --component rustfmt --component clippy
rustup override set 1.99.1
yarn --version
yarn install --immutable
```

`scripts/toolchain.mjs` uses the Rust tools on `PATH` in a fresh checkout.

The on-device assistant adds a C++/CMake build for llama.cpp. Use a current Apple compiler/SDK pair and CMake (4.2.3 was verified). The native build resolves and statically links the active Apple compiler runtime for Metal availability checks. The toolchain wrapper selects the active `xcrun` SDK, passes it explicitly to CMake, defaults to the app's macOS 12 deployment target and bounds CMake concurrency to two jobs. This avoids mixing a newer Command Line Tools SDK with an older Xcode linker. End users do not need CMake, Ollama or Xcode; the runtime and Metal shader source are embedded in the application.

DDL export and backups use a local `pg_dump` executable at least as new as the selected server. Restore uses compatible `pg_restore` or `psql` tools. See [PostgreSQL backup and restore](POSTGRES_TOOLS.md) and [DDL export](DDL_EXPORT.md) for detection paths and client path overrides.

1Password integration is optional at runtime and is not required for the synthetic test suite. To use it, follow [Password managers and SSH agents](PASSWORD_MANAGERS.md) to install the official CLI and enable its desktop integration. The 1Password SSH agent can be used independently of the CLI.

## 3. Run development without signing migration

Quit any installed BirdSQL instance first, then run:

```sh
yarn start
```

This builds the frontend and starts the native Tauri development app. It does not require `.birdsql-signing.json` or the frozen release helper. Debug builds without an embedded helper use the native Keychain development path; they do not verify the release-helper update contract. A development build can therefore need its own Keychain approval.

`yarn build` builds only the frontend. `yarn package` is a different, signed-release workflow: read [Signing and state transfer](SIGNING_AND_STATE.md) before using it to update the existing installation.

Do not carry shell overrides such as `TAURI_CONFIG`, `CARGO_TARGET_DIR` or `BIRDSQL_CREDENTIAL_BROKER` from an old review build into a normal development session.

## 4. Run the checks

```sh
FIELDWORK_POSTGRES_BIN="$(brew --prefix postgresql@17)/bin" RUST_TEST_THREADS=2 CARGO_BUILD_JOBS=2 yarn verify
yarn exec playwright install webkit
yarn test:ui
```

The PostgreSQL directory override works with both Apple Silicon and Intel Homebrew prefixes. It must contain `initdb`, `pg_ctl`, `psql`, `pg_dump` and `pg_restore`. The fixtures start their own temporary loopback clusters; starting a Homebrew PostgreSQL service is unnecessary. The earlier verification baseline used PostgreSQL 14.24. The test binary version is independent of the database server a user connects to.

`yarn verify` builds the frontend before compiling Rust because Tauri embeds `dist/renderer`. A fresh checkout must not depend on an ignored `dist` folder left by an earlier build.

Rust fixtures also use the macOS-provided `openssl`, `ssh-agent`, `ssh-add` and `ssh-keygen` tools. Native Swift/helper checks require `xcrun swiftc` and `codesign`. The ignored Rust probes are intentionally excluded from ordinary verification; read [Verification](VERIFICATION.md) before opting into native Keychain probes and [Updates](UPDATES.md) for the isolated release probe.

WebKit uses controlled Tauri IPC, not your saved databases. Run it after native compilation finishes to avoid host resource saturation. A real native desktop check needs an unlocked Mac; use an isolated review app and synthetic database rather than your working session.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `corepack` or `yarn` missing | Homebrew Corepack installation, Node path and `corepack enable`; Yarn should report 4.18.0 inside the clone. |
| `cargo` missing | rustup installation and `PATH`; ensure the Rust tools are on the current shell’s search path. |
| Edition/compiler error | `yarn rust --version`, installed Rust toolchain and the per-directory rustup override. |
| `initdb` missing | Set `FIELDWORK_POSTGRES_BIN` to the Homebrew formula's `bin` directory. |
| Port already in use in a test fixture | Keep `RUST_TEST_THREADS=2`, inspect the actual fixture log and rerun the affected gate. |
| Build asks to recreate the helper | Stop; restore the original helper and signing identity as documented. |
| Editor/database UI works but packaging fails | Debug development and signed packaging have different prerequisites. |
| Database authentication fails | Preserve SQLSTATE and connection-stage diagnostics; database and SSH credentials are distinct. Reimporting XML alone does not transfer passwords. |

## Development and distribution

Read [Architecture](CONTINUING.md) for session, editor and credential ownership. Release maintainers should use the existing Developer ID and updater identities described in [Distribution](DISTRIBUTION.md) and [Updates](UPDATES.md).

## Current data-workflow tooling

Read [Data workflows](DATA_WORKFLOWS.md) for filters, complete exports, typed edits/imports and incremental metadata. The repository runs ordinary macOS gates in `.github/workflows/verify.yml`. For real signed-app checks, [Native smoke checks](NATIVE_SMOKE.md) supplies an isolated fixture and preserves existing projects. `yarn version:check` validates all app versions; allocate a new release once from current `main` with `yarn version:set`, commit/push the reservation, then package. The installed About dialog and signed build resource identify its exact source revision.
