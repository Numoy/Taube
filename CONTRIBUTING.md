# Contributing to BirdSQL

For a bug report, include the BirdSQL version from **Help → About BirdSQL**, the macOS and PostgreSQL versions, and the shortest steps that reproduce the problem. For a source build, include the **Build** value from the same dialog. A few rows of invented data and the SQL that creates them are often enough. Preview any diagnostics before sharing them. Send security or credential-handling reports privately. [Open an issue](https://github.com/Numoy/BirdSQL/issues/new/choose) · [Code of conduct](CODE_OF_CONDUCT.md) · [Changelog](CHANGELOG.md) · [Security reporting](SECURITY.md)

## Run a change

Develop on a Mac with Node 24, the project’s pinned Yarn and Rust toolchain, and PostgreSQL 17 command-line tools. The setup guide covers installation and starting the desktop app. [macOS setup](docs/NEW_MAC.md)

| What you’re changing | Where to start | Where to test |
| --- | --- | --- |
| Editor, completion or a workspace interaction | [Renderer](src/renderer) and [shared types](src/shared) | [Unit tests](tests) for SQL and state logic, [WebKit tests](tests/ui) for typing, focus and tab changes |
| Query execution, transactions, grid edits or SSH | [Rust backend](src-tauri/src) | [Rust integration tests](src-tauri/tests) with disposable PostgreSQL servers |
| A command that crosses the desktop boundary | [Renderer API](src/renderer/api.ts), [native commands](src-tauri/src/ipc) and [capabilities](src-tauri/capabilities) | Exercise the command in Rust and its visible behavior in WebKit |

For a query or grid bug, identify the originating console, database session and result tab. Switching tabs while work is in flight is a good way to test that the response reaches its owner. The architecture guide explains which state each window, session and result owns. [Architecture](docs/ARCHITECTURE.md)

## Send a pull request

Target `main`. Describe the observed behavior, how to reproduce it and which tests you ran. For a database fix, include the setup SQL or fixture and the expected rows or transaction state. For a visible UI change, a screenshot with a synthetic project helps reviewers see the result.

To refresh the README screenshot, run `yarn test:ui tests/ui/execution-workspace-flow.spec.ts --grep 1380px`. The test captures `verification/execution-workspace/1380-dark-pending.png` after submitting an edit. Review the image before copying it to `docs/images/workspace.png`.

Keep hand-written files at or below 1,000 physical lines. When a module outgrows one responsibility, give its related behavior and tests a home together. CI checks the limit and requires 95% line coverage on future changes to the renderer and Rust application.

Run `yarn format` to format frontend/script files and `yarn verify` for the frontend and backend gates, then `yarn test:ui` for WebKit. Both run in GitHub CI. The verification guide includes PostgreSQL setup, WebKit installation, focused test commands and the separate installed-app checks. [Verification](docs/VERIFICATION.md)
