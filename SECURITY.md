# Security

## Report a vulnerability

Use **Security → Report a vulnerability** on GitHub when that option is available. You can also email the maintainer using the **Email** link on the [BirdSQL project page](https://marvinmaerz.com/projects/birdsql/). Please send vulnerability reports privately.

Include the BirdSQL version, macOS version, affected feature and a minimal example using a disposable database. Describe what you expected, what happened and whether the issue requires a particular connection mode. Remove credentials, tokens, private keys, live connection strings, SQL from production and customer data.

## Dependency alerts

The repository configures Dependabot for Yarn, Cargo and GitHub Actions. The security workflow checks lockfile changes in pull requests and scans the complete dependency inventory on the default branch and on a schedule. It downloads the public advisory databases for local matching.

On each GitHub repository that hosts this code, enable the dependency graph, Dependabot alerts and Dependabot security updates. For a public repository, also enable private vulnerability reporting, secret scanning and push protection. These settings and notification subscriptions belong to each repository and account. Maintainers can choose **Watch → Custom → Security alerts** and configure email delivery in their GitHub notification settings.

On public repositories, CodeQL also checks the JavaScript, TypeScript and Rust source in pull requests, on pushes to `main`, and weekly. Both CodeQL jobs run on Ubuntu with `build-mode: none`, so Rust analysis inspects the source without a compiled macOS target.

## Local verification

With OSV-Scanner v2 installed, run the same inventory check locally. The first run downloads advisory databases. Newly disclosed advisories can change the result without a code change.

```sh
osv-scanner scan source --offline --download-offline-databases --lockfile=yarn.lock --lockfile=src-tauri/Cargo.lock
```

### Known lockfile findings

On 2 December 2026, OSV-Scanner checked the Yarn and Cargo lockfiles prior to BirdSQL 0.3.8 (see `SECURITY.md` history and CI runs). After BirdSQL pinned the `tar` dependency used by `node-gyp` to `8.0.4`, no Yarn advisories remained.

The only Cargo finding was an unmaintained dependency, `chrono 0.4.45`. It enters the WebAssembly dependency tree through `russh-util`. The Apple Silicon macOS dependency tree excludes it. To compare the two targets, run `cargo tree --locked --manifest-path src-tauri/Cargo.toml --target TARGET -i chrono@0.4.45` for `wasm32-unknown-unknown` and `aarch64-apple-darwin`. [RustSec advisory](https://rustsec.org/advisories/RUSTSEC-2026-0543.html)

Run the OSV-Scanner command above against the current 0.3.8 lockfiles (`yarn.lock` and `src-tauri/Cargo.lock`) to verify against newly published advisories; the macOS 0.3.6 download predates those dependency updates.
