# Security

## Report a vulnerability

Use **Security → Report a vulnerability** on GitHub when that option is available. You can also email the maintainer using the **Email** link on the [BirdSQL project page](https://marvinmaerz.com/projects/birdsql/). Please send vulnerability reports privately.

Include the BirdSQL version, macOS version, affected feature and a minimal example using a disposable database. Describe what you expected, what happened and whether the issue requires a particular connection mode. Remove credentials, tokens, private keys, live connection strings, SQL from production and customer data.

## Dependency alerts

The repository configures Dependabot for Yarn, Cargo and GitHub Actions. The security workflow checks lockfile changes in pull requests and scans the complete dependency inventory on the default branch and on a schedule. It downloads the public advisory databases for local matching.

On each GitHub repository that hosts this code, enable the dependency graph, Dependabot alerts and Dependabot security updates. For a public repository, also enable private vulnerability reporting, secret scanning and push protection. These settings and notification subscriptions belong to each repository and account. Maintainers can choose **Watch → Custom → Security alerts** and configure email delivery in their GitHub notification settings.

On public repositories, CodeQL also checks the JavaScript, TypeScript and Rust source in pull requests, on pushes to `main`, and weekly.

## Local verification

With OSV-Scanner v2 installed, run the same inventory check locally. The first run downloads advisory databases. Newly disclosed advisories can change the result without a code change.

```sh
osv-scanner scan source --offline --download-offline-databases --lockfile=yarn.lock --lockfile=src-tauri/Cargo.lock
```

### Known lockfile findings

On 2 December 2026, OSV-Scanner found no Yarn advisories after BirdSQL pinned the tar dependency used by node-gyp to 8.0.4. The Cargo scan reported the following three dependencies. None appears in the dependency tree for `aarch64-apple-darwin`. Maintainers can repeat the target check with `cargo tree --locked --manifest-path src-tauri/Cargo.toml --target aarch64-apple-darwin -i PACKAGE`. The inventory workflow reports these findings so that future changes to the platform or dependency graph receive review.

| Dependency | Where it enters the lockfile | Advisory |
| --- | --- | --- |
| `glib 0.18.5` | Linux GTK bindings. The iterator soundness fix is in the 0.20 series. | [RustSec advisory](https://rustsec.org/advisories/RUSTSEC-2024-0429.html) |
| `proc-macro-error 1.0.4` | Linux GTK build dependencies. The crate is unmaintained. | [RustSec advisory](https://rustsec.org/advisories/RUSTSEC-2024-0370.html) |
| `chrono 0.4.45` | A WebAssembly-specific SSH dependency. The crate is flagged as unmaintained. | [RustSec advisory](https://rustsec.org/advisories/RUSTSEC-2026-0543.html) |

These results describe the lockfiles for BirdSQL 0.3.7. The macOS 0.3.6 download predates these dependency updates.
