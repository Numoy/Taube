# Signing identity and local state transfer

## Choose the workflow first

| Goal | What is required |
| --- | --- |
| Edit code, run frontend tests or use `yarn start` | Git checkout and development tools. No signing-key transfer is needed. |
| Build a separate local installation with its own identity | Deliberately create a new identity; it is not a seamless update to the existing Keychain identity. |
| Continue producing updates for the existing BirdSQL installation | Original private signing identity, pin configuration and exact frozen helper described below. |
| Publish a public installer | Separate Developer ID pin and frozen public helper; see [Distribution](DISTRIBUTION.md). |
| Sign in-app update archives | Original encrypted updater key, ignored updater pin and its Keychain password; see [Updates](UPDATES.md). |

## Preserve the existing signing identity

The established signing identity is named **BirdSQL Local Signing**. Routine updates must retain it. `yarn signing:setup` creates an identity if no original identity is found; do not run it first on a new Mac when your goal is to preserve the old installation's identity.

Transfer these items privately, outside Git:

| Item on the old build machine | Purpose |
| --- | --- |
| The BirdSQL Local Signing certificate and its matching private key in the login Keychain | Sign new parent builds using the same identity. |
| `.birdsql-signing.json` | Pins certificate fingerprint, Keychain path and helper hash. |
| `.tools/birdsql-credentials/birdsql-credentials` | The exact already-signed helper binary. |
| `.tools/birdsql-credentials/metadata.json` | Pins helper source hash, certificate identity and binary hash. |

Use Keychain Access or an approved secure Mac migration workflow to transfer the original certificate/private-key identity. If exporting a password-protected certificate archive, enter its password locally and transfer it separately from the source repository. The dedicated private key is protected, so macOS approval can be required for export, import and signing. Do not send passwords through chat or commit an archive.

Copy only the two helper files above into the same relative directory in the new checkout. Do not copy the old Cargo caches, signing-policy utility app, temporary Keychains or verification fixtures.

The `keychain` field in the transferred pin file is an absolute local path. If your home directory differs, update that field without changing `identity` or `brokerHash`:

```sh
yarn node --input-type=module -e 'import {readFileSync,writeFileSync} from "node:fs"; import {homedir} from "node:os"; import {join} from "node:path"; const path=".birdsql-signing.json"; const pin=JSON.parse(readFileSync(path,"utf8")); pin.keychain=join(homedir(),"Library/Keychains/login.keychain-db"); writeFileSync(path,JSON.stringify(pin,null,2)+"\n",{mode:0o600});'
chmod 600 .birdsql-signing.json .tools/birdsql-credentials/metadata.json
chmod 755 .tools/birdsql-credentials/birdsql-credentials
security find-identity -v -p codesigning
shasum -a 256 .tools/birdsql-credentials/birdsql-credentials
codesign --verify --strict .tools/birdsql-credentials/birdsql-credentials
yarn node scripts/release/protect-signing-key.mjs inspect
```

Compare the certificate fingerprint to `identity` and the binary hash to `brokerHash`. The private key must be paired with that exact certificate. Inspect local trust and Keychain availability if the identity is missing or invalid; do not silently create a replacement. `inspect` reports policy and does not export the key. Signing-policy changes are a separate operation requiring local macOS authorization.

The old helper was built for arm64. Its current packaging wrapper supports a matching host architecture only. Moving to an Intel Mac is sufficient for source development but is not a supported unchanged-helper packaging migration. A universal or separate-architecture helper requires deliberate implementation and verification.

## Build an update after restoring the identity

```sh
yarn signing:setup
CARGO_BUILD_JOBS=2 yarn package
```

After a correct restore, signing setup should report that the pinned identity already exists. Packaging should reuse the frozen helper; it must not regenerate or re-sign it. Keep `src-tauri/broker/BirdSQLCredentials.swift` unchanged for routine parent-app updates: its source hash is checked against the transferred metadata.

Approve signing requests locally when macOS asks. The signing key deliberately requires authorization; avoid granting automatic private-key access simply to silence that prompt. Runtime database reconnects use the credential helper, not the signing key.

The output is `src-tauri/target/release/bundle/macos/BirdSQL.app` unless a separate Cargo target directory was explicitly chosen. Verify it before installing:

```sh
codesign --verify --deep --strict src-tauri/target/release/bundle/macos/BirdSQL.app
shasum -a 256 src-tauri/target/release/bundle/macos/BirdSQL.app/Contents/Helpers/birdsql-credentials
```

Quit the installed app normally, replace `/Applications/BirdSQL.app` with the verified update, and remove/unregister leftover staging/review copies. Do not modify the bundle while it is running. Never bypass a frozen-helper mismatch, allow a different parent signature, or remove helper validation to get a package out.

If the helper binary was lost, its exact bytes can be recovered from a trusted existing installation at `/Applications/BirdSQL.app/Contents/Helpers/birdsql-credentials`. The matching pin/metadata still need verification against the certificate and current helper source; recovery is not permission to regenerate a different helper.

## Move saved application state separately

The public channel uses `.birdsql-distribution.json` and `.tools/birdsql-distribution/credentials/birdsql-credentials`. Back these up privately together with the same Developer ID certificate/private key. Restore those exact bytes before producing public updates on another Mac; do not run first-time distribution setup to replace them. Its notarization Keychain profile must be configured separately on the new Mac. Never substitute the old local helper into a public build.

The first move from a locally signed installation to Developer ID retains the application identifier, data directory and credential service/accounts. It introduces a different, explicitly pinned helper signer. Existing Keychain items may require local authorization for that helper; no credential enumeration, automatic ACL rewrite or silent certificate migration is performed. The old local helper and pin remain available for the old channel. Synthetic public-helper tests verify persistence across subsequent parent updates with the unchanged public helper; they do not establish silent access to an old local helper's items.

Before transfer, finish or revert local grid edits, commit or roll back transactions, save external SQL files and quit BirdSQL normally on both Macs. Active database sessions, transactions and unsubmitted row drafts cannot be migrated through Git or a workspace file.

The stable app-data directory is:

```text
~/Library/Application Support/local.fieldwork.postgres/
```

Important files include:

- `projects.json`: projects, source metadata, console SQL/drafts, history, cached catalog data and pinned-result recipes.
- `connections.json`: legacy connection metadata used for migration.
- `completion-learning.json`: accepted-completion history and preferences.
- `project-sql-folders.json`: attached SQL directory paths by project.

Transfer this directory through a private backup/device-migration channel, not the repository. External SQL files and attached folders need their own transfer; reattach folders whose absolute paths changed. A workspace file does not contain the database/SSH passwords. Some webview appearance preferences also live outside these JSON files.

Database passwords, SSH passwords and key passphrases live in macOS Keychain, scoped by application, project/profile and connection target. Migrate or reauthorize the relevant Keychain items through a secure local workflow. If importing from DataGrip on the new Mac, its settings files alone do not transfer saved passwords; the corresponding Keychain entries and explicit credential-copy action are also needed.

SSH key files, `~/.ssh/config`, trusted host entries and an available SSH agent are separate from BirdSQL's Git checkout. Transfer only the keys/configurations you actually need through a secure channel. Do not copy an old `SSH_AUTH_SOCK` path; start or use the agent on the new Mac.
