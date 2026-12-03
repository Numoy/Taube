# Set up a macOS development environment

Clone the repository or download its source archive to run BirdSQL in development. The archive build shows “Build archive” in About. Signed packaging requires a Git checkout so the release can record its exact revision. Signing identities, the frozen credential-helper binary and your saved database projects are separate from the development setup.

## 1. Install prerequisites

Install Xcode Command Line Tools or launch a full installation of Xcode once to finish its setup.

```sh
xcode-select --install
```

From the BirdSQL source directory, install the build tools with [Homebrew](https://brew.sh/). The [Node 24 formula](https://formulae.brew.sh/formula/node@24) includes Corepack.

```sh
brew install node@24 postgresql@17 cmake
export PATH="$(brew --prefix node@24)/bin:$PATH"
mkdir -p .tools/corepack-bin
corepack enable --install-directory "$PWD/.tools/corepack-bin" yarn
export PATH="$PWD/.tools/corepack-bin:$PATH"
```

The checkout-local shim lets BirdSQL and its build scripts use the Yarn version in `package.json`, including on a Mac with another Yarn installed. Run the two `export PATH` commands again from the source directory in a new shell.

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
rustup toolchain install
yarn --version
yarn install --immutable
```

The repository pins Rust `1.99.1` with `rustfmt` and `clippy` in [rust-toolchain.toml](../rust-toolchain.toml), so `rustup` selects it automatically inside the checkout. `scripts/toolchain.mjs` uses the Rust tools on `PATH` in a fresh checkout.

The on-device assistant adds a C++/CMake build for llama.cpp. Use a current Apple compiler/SDK pair and CMake (4.2.3 was verified). The native build resolves and statically links the active Apple compiler runtime for Metal availability checks. The toolchain wrapper selects the active `xcrun` SDK, passes it explicitly to CMake, defaults to the app's macOS 12 deployment target and bounds CMake concurrency to two jobs. This avoids mixing a newer Command Line Tools SDK with an older Xcode linker. End users do not need CMake, Ollama or Xcode; the runtime and Metal shader source are embedded in the application.

DDL export and backups use a local `pg_dump` executable at least as new as the selected server. Restore uses compatible `pg_restore` or `psql` tools. See [PostgreSQL backup and restore](POSTGRES_TOOLS.md) and [DDL export](DDL_EXPORT.md) for detection paths and client path overrides.

1Password integration is optional at runtime and is not required for the synthetic test suite. To use it, follow [Password managers and SSH agents](PASSWORD_MANAGERS.md) to install the official CLI and enable its desktop integration. The 1Password SSH agent can be used independently of the CLI.

## 3. Start the desktop app

The development app uses the same application identifier and saved workspace as the installed app. Finish any transactions and quit the installed app before starting a development session. Use a disposable project and database for manual editing tests.

```sh
yarn start
```

This builds the frontend and starts the native Tauri development app. It does not require `.birdsql-signing.json` or the frozen release helper. Debug builds without an embedded helper use the native Keychain development path; they do not verify the release-helper update contract. A development build can therefore need its own Keychain approval.

`yarn build` builds the frontend. Release maintainers use `yarn package` for local signed builds and the [distribution workflow](DISTRIBUTION.md) for a public installer.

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
| Wrong Yarn version or `corepack` missing | From the source directory, repeat the Node and Yarn path setup in step 1. `yarn --version` should match `packageManager` in `package.json`. |
| `cargo` missing | rustup installation and `PATH`; ensure the Rust tools are on the current shell’s search path. |
| Edition/compiler error | `yarn rust --version`, installed Rust toolchain and the per-directory rustup override. |
| `initdb` missing | Set `FIELDWORK_POSTGRES_BIN` to the Homebrew formula's `bin` directory. |
| Port already in use in a test fixture | Keep `RUST_TEST_THREADS=2`, inspect the actual fixture log and rerun the affected gate. |
| Build asks to recreate the helper | Stop; restore the original helper and signing identity as documented. |
| Editor/database UI works but packaging fails | Debug development and signed packaging have different prerequisites. |
| Database authentication fails | Preserve SQLSTATE and connection-stage diagnostics; database and SSH credentials are distinct. Reimporting XML alone does not transfer passwords. |

For a first pull request, use the [contributor guide](../CONTRIBUTING.md) to find the relevant source and tests.
