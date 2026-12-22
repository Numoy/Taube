import type { ReactNode, RefObject } from 'react';
import { Database, ShieldCheck } from 'lucide-react';
import type { ConnectionConfig, ImportedSource, SecretSource, TlsMode } from '../../shared/types';
import { connectionProviders, detectConnectionProvider } from './connectionProviders';
import { SecretInput } from './SecretInput';

interface ConnectionGeneralTabProps {
  config: ConnectionConfig;
  selectedId: string | null;
  selected: ImportedSource | undefined;
  routeLabel: string;
  hostInputRef: RefObject<HTMLInputElement | null>;
  quickConnect: ReactNode;
  onChangeConfig(next: ConnectionConfig): void;
  onOpenSshTab(): void;
  onUpdateSecret(field: 'databasePassword', password: string, source: SecretSource | null): void;
  onPasswordManagerBusy(busy: boolean): void;
}

export function ConnectionGeneralTab({
  config,
  selectedId,
  selected,
  routeLabel,
  hostInputRef,
  quickConnect,
  onChangeConfig,
  onOpenSshTab,
  onUpdateSecret,
  onPasswordManagerBusy,
}: ConnectionGeneralTabProps) {
  return (
    <>
      {!selectedId && quickConnect}
      <div className="connection-general">
        <div className="connection-route">
          <span>
            <Database size={15} aria-hidden="true" />
            {
              connectionProviders.find(
                (provider) => provider.id === detectConnectionProvider(config.host),
              )!.name
            }
          </span>
          <button
            type="button"
            className="subtle-button"
            title="Open SSH settings"
            onClick={onOpenSshTab}
          >
            <ShieldCheck size={13} aria-hidden="true" />
            {routeLabel}
          </button>
        </div>
        <div className="connection-details-grid">
          <label className="form-field connection-name-field">
            Connection name
            <input
              autoFocus={!!selectedId}
              placeholder="My database"
              value={config.name}
              onChange={(event) => onChangeConfig({ ...config, name: event.target.value })}
            />
          </label>
          <div className="form-row host-row">
            <label className="form-field">
              Host
              <input
                ref={hostInputRef}
                required
                placeholder="localhost or /tmp (Unix socket)"
                value={config.host}
                onChange={(event) => onChangeConfig({ ...config, host: event.target.value })}
              />
            </label>
            <label className="form-field">
              Port
              <input
                required
                type="number"
                min="1"
                max="65535"
                value={config.port}
                onChange={(event) =>
                  onChangeConfig({ ...config, port: Number(event.target.value) })
                }
              />
            </label>
          </div>
          <label className="form-field">
            Database
            <input
              required
              value={config.database}
              onChange={(event) => onChangeConfig({ ...config, database: event.target.value })}
            />
          </label>
          <label className="form-field">
            User
            <input
              required
              value={config.user}
              autoComplete="off"
              onChange={(event) => onChangeConfig({ ...config, user: event.target.value })}
            />
          </label>
        </div>
        <div className="connection-section-label">Authentication</div>
        <SecretInput
          label="Password"
          password={config.password}
          source={config.credentialSources?.databasePassword}
          onChange={(password, source) => onUpdateSecret('databasePassword', password, source)}
          onBusy={onPasswordManagerBusy}
        />
        {selected?.sourceId && !config.password && !config.credentialSources?.databasePassword && (
          <p className="credential-note" role="status">
            No database password is saved in Taube for this connection. Use Import saved passwords
            from DataGrip below.
          </p>
        )}
        <div className="connection-section-label">Connection options</div>
        <div className="form-row connection-options">
          <label className="form-field">
            TLS
            <select
              aria-label="TLS"
              value={config.tls}
              onChange={(event) =>
                onChangeConfig({ ...config, tls: event.target.value as TlsMode })
              }
            >
              <option value="prefer">Prefer TLS</option>
              <option value="disable">Off — local or trusted network</option>
              <option value="require">Required — encryption only</option>
              <option value="verifyca">Verify server certificate</option>
              <option value="verify">Verify certificate and hostname</option>
            </select>
          </label>
          <label className="form-field">
            Search path
            <input
              placeholder="public"
              value={config.searchPath ?? ''}
              onChange={(event) =>
                onChangeConfig({ ...config, searchPath: event.target.value || null })
              }
            />
          </label>
        </div>
        <div className="connection-policy">
          <label className="form-field">
            Environment
            <select
              aria-label="Connection environment"
              value={config.environment ?? ''}
              onChange={(event) =>
                onChangeConfig({
                  ...config,
                  environment: (event.target.value || null) as ConnectionConfig['environment'],
                  readOnly: event.target.value === 'production' || config.readOnly,
                })
              }
            >
              <option value="">Unspecified</option>
              <option value="development">Development</option>
              <option value="staging">Staging</option>
              <option value="production">Production</option>
            </select>
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={!!config.readOnly}
              onChange={(event) => onChangeConfig({ ...config, readOnly: event.target.checked })}
            />
            Read-only connection
          </label>
          <p className="credential-note">
            Blocks SQL writes, grid changes and restores in Taube. Use a PostgreSQL role with
            read-only privileges for a database-wide permission boundary.
          </p>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={!!config.mcpAccess}
              onChange={(event) => onChangeConfig({ ...config, mcpAccess: event.target.checked })}
            />
            Allow MCP clients to read this database
          </label>
          <p className="credential-note">
            Off by default. While Taube is running, clients of its MCP server such as Claude can
            list tables and run read-only queries here with the saved credentials. Returned rows are
            sent to that client and its model provider.
          </p>
        </div>
        <details
          className="advanced-connection"
          open={!!(config.sslRootCert || config.sslClientCert || config.sslClientKey)}
        >
          <summary>Advanced connection settings</summary>
          <label className="form-field">
            Root CA certificate
            <input
              placeholder="Path to a PEM or DER certificate"
              value={config.sslRootCert ?? ''}
              onChange={(event) =>
                onChangeConfig({ ...config, sslRootCert: event.target.value || null })
              }
            />
          </label>
          <label className="form-field">
            Client certificate (mTLS)
            <input
              aria-label="Client certificate (mTLS)"
              placeholder="Path to PEM client certificate"
              value={config.sslClientCert ?? ''}
              onChange={(event) =>
                onChangeConfig({ ...config, sslClientCert: event.target.value || null })
              }
            />
          </label>
          <label className="form-field">
            Client private key (mTLS)
            <input
              aria-label="Client private key (mTLS)"
              placeholder="Path to PKCS#8 PEM private key"
              value={config.sslClientKey ?? ''}
              onChange={(event) =>
                onChangeConfig({ ...config, sslClientKey: event.target.value || null })
              }
            />
          </label>
          <label className="form-field">
            Channel binding
            <select
              aria-label="Channel binding"
              value={config.channelBinding ?? 'prefer'}
              onChange={(event) =>
                onChangeConfig({
                  ...config,
                  channelBinding: event.target.value as ConnectionConfig['channelBinding'],
                })
              }
            >
              <option value="prefer">Prefer</option>
              <option value="require">Require</option>
              <option value="disable">Disable</option>
            </select>
          </label>
        </details>
      </div>
      {selectedId && quickConnect}
    </>
  );
}
