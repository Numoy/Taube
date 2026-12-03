# Verification guide

## GitHub checks

Pull requests and pushes to `main` run **Verify BirdSQL** on macOS. The job installs dependencies from the lockfiles, starts disposable PostgreSQL fixtures for backend integration tests, and runs the WebKit suite. Signing credentials and live database connections are unnecessary for this workflow.

When the repository becomes public, GitHub runs the macOS verification suite, the full OSV dependency inventory and both CodeQL analyses against the default branch. Each workflow also supports a manual run from the Actions tab.

Changes to `main` go through a pull request. The branch must be up to date, review conversations must be resolved, and both `verify` and `New dependency vulnerabilities / osv-scan` must pass. A single maintainer can merge when these requirements are met. The ruleset also blocks force-pushes and deletion of the default branch. The [security policy](../SECURITY.md) describes the separate inventory scan and private reporting channel.

The frontend, Rust backend and WebKit suites use synthetic projects and connections. The backend integration tests exercise real PostgreSQL and SSH paths. WebKit supplies controlled responses through the Tauri command interface. Rust tests in `ipc/tests/` and `projects/tests/creation.rs` also invoke native command handlers with the production capability manifest and isolated files. They cover SQL file choices, window permissions, per-window database sessions and recovery after a project saves but its window fails to open.

## Run the gates

On a Mac with the [development toolchain](NEW_MAC.md), run the following from the repository root:

```sh
yarn install --immutable
FIELDWORK_POSTGRES_BIN="$(brew --prefix postgresql@17)/bin" RUST_TEST_THREADS=2 CARGO_BUILD_JOBS=2 yarn verify
yarn exec playwright install webkit
yarn test:ui
```

`yarn verify` checks the 1,000-line file limit, version consistency, Prettier formatting, TypeScript, ESLint, frontend tests, the production renderer build, Rust formatting, strict all-target Clippy and Rust tests. The renderer is built before compiling Tauri so it can be embedded. Set `FIELDWORK_POSTGRES_BIN` to a directory containing `initdb`, `pg_ctl`, `psql`, `pg_dump` and `pg_restore`. PostgreSQL fixtures own their temporary clusters, databases and ports. No running PostgreSQL service or saved credentials are needed. Run WebKit after native compilation to keep resource use bounded.

Examples for a change to SQL selection or result ownership:

```sh
yarn test tests/unit/sqlStatements.test.ts tests/unit/sqlExecutionOptions.test.ts tests/unit/resultTabs.test.ts
yarn test:ui tests/ui/grid-tab-isolation.spec.ts tests/ui/execution-parity.spec.ts
FIELDWORK_POSTGRES_BIN="$(brew --prefix postgresql@17)/bin" RUST_TEST_THREADS=2 CARGO_BUILD_JOBS=2 yarn rust test --manifest-path src-tauri/Cargo.toml --test live_results
```

## File size and coverage

`yarn check:file-sizes` checks tracked and new hand-written text files, including tests, styles and documentation. It counts blank lines and a final line without a newline. The generated Yarn and Cargo lockfiles stay intact.

For release-independent coverage on macOS, install the LLVM tools for the project's Rust toolchain and run:

```sh
rustup component add llvm-tools-preview
cargo install cargo-llvm-cov --version 0.9.2 --locked
yarn build
FIELDWORK_POSTGRES_BIN="$(brew --prefix postgresql@17)/bin" yarn test:coverage:rust
yarn exec playwright install webkit
yarn test:coverage
yarn coverage:changed origin/main
```

| Report | What counts |
| --- | --- |
| `coverage/frontend/src/index.html` | Executable renderer and shared TypeScript lines. The report merges Vitest and source-mapped WebKit hits. A line executed by both suites counts once. Unused source files count towards the total. |
| `coverage/native-summary.json`, `coverage/native.lcov` | Executable Rust lines in the normal macOS application binary. The report matches these lines against unit and integration test hits. This keeps test bodies, fixtures and third-party code out of the denominator. |
| `coverage/frontend/scripts/index.html` | JavaScript tooling measured by Vitest. Commands that spawn new processes, including signing and packaging, can execute code outside this instrumented process. |

CI publishes the reports and enforces the renderer and tooling minimums in `scripts/coverage-floors.json` and the native minimum in `scripts/native-coverage.mjs`. The application-wide target is 95% line coverage. On pull requests whose base already contains the coverage gate, at least 95% of changed executable lines must be covered in each application language. On the first pull request introducing coverage, CI reports the changed-line measurement and establishes the baseline. Use the HTML views or the LCOV line counts to find untested behavior before raising the minimums. Native UI and signed helper checks have their own procedures below. A line hit records execution and does not prove every branch or outcome.

## Native checks

Use a disposable project and the [native smoke procedure](NATIVE_SMOKE.md) to check selection, cancellation, grid edits, commit/rollback, quit and restart in the installed app. Compare committed rows from a second PostgreSQL session. Run signed-updater and Keychain checks on the appropriate signing channel, using only the individual opt-in probes described in [Distribution](DISTRIBUTION.md) and [Updates](UPDATES.md). Some probes create temporary Keychain items and require local macOS authorization. Model tests require the corresponding downloaded weights. Local release logs, screenshots and signing state remain outside Git.

## Pane navigation in 0.3.7 — 25 November 2026

WebKit checks cover the Explorer toggle, switching between Database Explorer and Query History with the keyboard, opening Data Sources, switching the right pane between AI chat, Files and Structure, and hiding and reopening Services. They check focus on close and preserve the query draft during navigation. Light and dark screenshots at 900×650 and 1380×850 are written to `verification/pane-navigation/` using synthetic data. In the macOS renderer layout the 900-pixel window with AI chat open gives the SQL editor 556 pixels, compared with 490 in the earlier rail layout. With both side panes open at 1380 pixels, the editor is 740 pixels wide.

## AI query quality

The SQL assistant tests use catalogs and expected database results to check grounding, follow-ups, selection ownership and SQL validation. Model responses vary. In a recorded eight-case evaluation of Qwen3-Coder 30B-A3B, six checks passed. One query reversed the direction of a historical rank change. Another joined on a training event without matching the user and omitted a qualifying row. Both errors can occur in syntactically valid SQL. Keep exact expected-row assertions when changing the model or the prompt. See [AI workspace](AI_WORKSPACE.md) for supported checks, repair limits and model selection.

## Installed assistant checks

The default suites use fake assistant processes, a real pseudo-terminal and disposable database fixtures. WebKit covers settings, recipient disclosure, chat isolation, local inline completion, terminal keys and revocation. None of these checks requires a provider account. Run the focused browser scenarios with `yarn test:ui tests/ui/installed-assistants.spec.ts tests/ui/claude-terminal.spec.ts`.

A separate ignored probe sends one message, `Return SELECT 1`, through the installed Codex CLI. It uses the signed-in ChatGPT account and may send its global Codex instructions to OpenAI. Run it only with that account holder’s approval:

```sh
BIRDSQL_TEST_CODEX_LIVE=1 yarn rust test --locked --manifest-path src-tauri/Cargo.toml --lib ai::tests::signed_in_codex_answers_one_synthetic_message -- --ignored --exact
```

## Published Apple Silicon artifacts

These checksums identify the signed and notarized 0.3.6 release from 24 November 2026. The public download and isolated updater checks exercised the Apple Silicon build. The declared minimum deployment target is macOS 12. Physical macOS 12 and Intel compatibility were not verified in that release.

| Public artifact | SHA-256 |
| --- | --- |
| [Apple Silicon DMG](https://marvinmaerz.com/downloads/birdsql/BirdSQL-0.3.6-macos-arm64.dmg) | `7fff3dce6fd99f14da56a30674344371058681579224ee60bdd98dbdf2c90a33` |
| [Signed updater archive](https://marvinmaerz.com/downloads/birdsql/BirdSQL-0.3.6-macos-arm64.app.tar.gz) | `458b794989dbfbcb682cc8392a42649494e1ebeae77acb2cae04c9aa7d61b724` |
