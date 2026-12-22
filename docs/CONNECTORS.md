# Hosted PostgreSQL connections

Open **Data Sources → General → Quick connect**, choose a service, paste its connection string and choose **Use URL**. Taube fills the host, port, database, user, TLS and supported authentication options. Review the fields and choose **Connect**. No driver download or provider API token is needed.

The connection string input is masked and cleared after applying it. Passwords use the existing macOS Keychain flow; saved project settings contain no URL or password. A missing password or Supabase's `[YOUR-PASSWORD]` placeholder leaves the password field empty and focuses it. Choose **Password source → 1Password** or **Environment variable** to use an external credential source instead.

Applying a new URL replaces the database credential source, so a previous database's linked password is not reused. Existing SSH routing and SSH credential references are retained. Applying settings does not execute SQL.

## Service setup

| Service | Copy from | Connection choice |
| --- | --- | --- |
| Supabase | Project dashboard → Connect → URI | Direct connection; use Session pooler on port 5432 if the Mac's network cannot reach IPv6. |
| Neon | Console → Connect → choose branch, database and role | Turn Connection pooling off and copy the direct connection string. Copied `psql 'postgresql://…'` examples work too. |
| Railway | PostgreSQL service → Variables → `DATABASE_PUBLIC_URL` | Use the external TCP proxy host and port. The private `DATABASE_URL` is only reachable inside Railway. |
| Other PostgreSQL | Database provider's PostgreSQL URI | Paste the URI or fill in the ordinary connection fields manually. |

Supabase uses the database password, not a publishable, anon or service-role API key. Taube does not sign into provider accounts or change provider networking. If Railway has no public endpoint, configure the intended access in Railway before using its public URL.

Private Railway endpoints can also be used through an explicitly configured SSH tunnel into the private network. Quick connect retains that tunnel and accepts the private URI when SSH is enabled.

Taube uses persistent query and control sessions, prepared statements and session settings. Known Supabase transaction endpoints on port 6543 and Neon `-pooler` endpoints are rejected with instructions for selecting a compatible connection. Supabase session-pooler usernames such as `postgres.project-ref` are preserved exactly.

## TLS and connection options

Remote URIs without an explicit SSL mode default to certificate and hostname verification. Explicit `sslmode` values retain their meaning. If a Supabase direct endpoint requires its project CA certificate, download the certificate from the dashboard and set **Advanced connection settings → Root CA certificate**. Taube does not disable verification automatically.

Supported URI options are `sslmode`, `sslrootcert`, `sslcert`, `sslkey`, `currentSchema` and `channel_binding`. Other options are rejected rather than silently discarded. For mutual TLS (mTLS), configure **Client certificate (mTLS)** and **Client private key (mTLS)** (PKCS#8 PEM) under **Advanced connection settings**. For local Unix domain sockets, enter the socket directory (such as `/tmp`) or full `.s.PGSQL.<port>` socket path in **Host**.

Open **Data Sources → Import** to scan for local PostgreSQL clusters (Postgres.app, Homebrew, Unix sockets, `~/.pgpass`, `~/.pg_service.conf`) or import connections from DataGrip, TablePlus (`Connections.plist`), DBeaver (`data-sources.json`), pgAdmin (`servers.json`), `.pgpass`, and `pg_service.conf`.

Percent-encode special characters in URL passwords, or leave the password out and enter it in the separate field. Raw URIs, single/double-quoted URIs, `psql '…'` and `DATABASE_URL=…` / `DATABASE_PUBLIC_URL=…` wrappers are accepted. No pasted command is executed.

## Verification and limits

The automated UI uses synthetic provider addresses. Native authentication tests use an isolated local PostgreSQL cluster, including required channel binding over TLS on both sessions and rejection when TLS is disabled. These checks do not prove connectivity to a user's hosted account, private network, certificate authority or IP allowlist. No provider credentials, real vault entries or saved databases are used for these tests.

Provider instructions were checked on 21 October 2026 against the official [Supabase connection guide](https://supabase.com/docs/guides/database/connecting-to-postgres), [Supabase SSL guide](https://supabase.com/docs/guides/platform/ssl-enforcement), [Neon connection guide](https://neon.com/docs/connect/connect-from-any-app) and [Railway PostgreSQL guide](https://docs.railway.com/databases/postgresql).
