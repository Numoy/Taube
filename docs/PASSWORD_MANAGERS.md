# Password managers and SSH agents

Taube supports four credential sources independently for the database password, SSH password and private-key passphrase:

- **macOS Keychain** retains the existing manually entered credential workflow.
- **1Password** stores an `op://vault/item/field` reference and resolves it through the official 1Password CLI when opening a database session.
- **Environment variable** reads a named variable from Taube's process when connecting.
- **Custom command (CLI / IAM)** executes an absolute executable path directly without a shell (30-second timeout, 64 KiB stdout limit) and uses its trimmed stdout as the credential — useful for ephemeral tokens from `aws rds generate-db-auth-token`, `gcloud`, Vault, or custom secret tools. Portable project exports clear all credential sources.

The native provider layer is `src-tauri/src/secret_sources.rs`; the typed contract is `CredentialSources` / `SecretSource` in `src/shared/types.ts`. Adding another provider requires a deliberate native resolver, validation, UI and tests. This is not a runtime plugin loader.

## 1Password passwords

1. Install [1Password CLI 2](https://developer.1password.com/docs/cli/get-started/) and the 1Password desktop app. Taube discovers the standard macOS CLI locations `/opt/homebrew/bin/op` and `/usr/local/bin/op`, and verifies the executable's 1Password Developer ID signature before running it. Custom shell aliases and arbitrary executable paths are not used.
2. In 1Password, enable **Settings > Developer > Integrate with 1Password CLI**. Follow its normal local authorization flow. Taube never asks for your 1Password account password, Secret Key, service-account token or session token.
3. Open **Data Sources** in Taube and choose **1Password** for the relevant password source.
4. Paste a secret reference copied from 1Password, or use **Choose from 1Password** to select a vault, item and field. Supply an account name/ID if you use multiple accounts; otherwise the CLI's default account is used. The chooser returns only labels, identifiers and references to the UI. Reading the selected item's details uses the CLI natively; field values are discarded from the chooser response.
5. Apply to save the reference, or Test Connection / Connect to resolve and use it. Approve 1Password's desktop prompt when requested. Cancel an authorization in that prompt; Taube also bounds each CLI operation to 90 seconds.

Only the reference/account metadata is saved with the connection. Resolved passwords stay in the native connection path and are not returned to the webview, written to the workspace or copied into Taube's Keychain. Both PostgreSQL sessions use the same resolved value. A fresh connection reads the source again; an already-open session continues until disconnected. The 1Password CLI manages its own authentication/cache behavior.

Linking a field preserves its previous manually stored Keychain credential. Choosing macOS Keychain again restores that manual credential for the same saved target when available; changing endpoints or usernames still enforces the existing target binding. A provider failure stops the operation with `CREDENTIAL_PROVIDER`; Taube does not silently substitute a saved manual password. Raw CLI stderr and field values are excluded from errors. Supplied service-account/Connect/session environment tokens are removed from the child process so this integration uses desktop authorization.

Reference syntax is bounded to the documented three- or four-part field path. Query parameters, binary attachments, custom commands and primary 1Password authentication credentials are not supported as connection sources. Existing DataGrip import remains available for manual Keychain credentials.

On macOS 27, 1Password may require a Files & Folders permission for data shared by 1Password. Follow [1Password's troubleshooting instructions](https://developer.1password.com/docs/cli/app-integration/#troubleshooting) for the application shown in the system prompt; Taube does not change those permissions automatically.

## SSH keys and agents

In **SSH/SSL**, enable the tunnel, select **OpenSSH agent**, then choose **1Password SSH agent** as the agent provider. Taube selects the standard macOS socket:

```text
~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock
```

Enable **Settings > Developer > Use the SSH agent** in 1Password and approve its authentication prompt. This path works independently of 1Password CLI; private keys are used through the agent and are not exported. Existing known-hosts checks and explicit host-key trust remain required.

The default OpenSSH agent and a custom Unix socket remain available for other password managers/agents. Taube tries at most 32 advertised identities; SSH servers may reject earlier after their own authentication limit. For vaults with many keys, configure [1Password's agent key selection/order](https://developer.1password.com/docs/ssh/agent/config/).

If the SSH server uses password authentication, choose its password source separately. File-based private keys can use a linked passphrase. These fields do not replace the database password.

## Other password managers

Choose **Environment variable** and enter a variable name such as `TAUBE_DB_PASSWORD`. The variable's value must be present in the running Taube process. Launch the canonical app executable through the manager's documented environment launcher; starting from the Dock or attaching to an already-running app does not inherit terminal variables. Do not put secret values into command-line arguments or saved connection settings. Missing, empty, invalid UTF-8 or oversized values fail before connecting.

Use a custom agent socket for managers that expose the standard SSH agent protocol. No Bitwarden, KeePassXC or other vault-specific CLI adapter is claimed by the environment/agent connection points.

## Verification limits

Automated checks use isolated synthetic PostgreSQL/SSH fixtures and a synthetic CLI process, with no access to saved user databases or vaults. They cover native provider resolution, exact output, limits/timeouts, shell-argument isolation, error redaction, no fallback, Keychain preservation, chooser metadata, source persistence, session identity and minimum-size UI flows. Live 1Password vault authorization is a separate user-approved check; installation/version detection alone does not establish it.
