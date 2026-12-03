import { FolderOpen, ShieldCheck } from 'lucide-react';
import { api } from '../api';
import type {
  ConnectionConfig,
  PasswordManagerStatus,
  SecretSource,
  SshAuthMode,
  SshConfig,
  TlsMode,
} from '../../shared/types';
import { SecretInput } from './SecretInput';

interface ConnectionSshTabProps {
  config: ConnectionConfig;
  ssh: SshConfig;
  busy: boolean;
  connecting: boolean;
  providerStatus: PasswordManagerStatus | null;
  onChangeConfig(next: ConnectionConfig): void;
  onUpdateSsh(patch: Partial<SshConfig>): void;
  onUpdateSecret(
    field: 'sshPassword' | 'sshPassphrase',
    password: string,
    source: SecretSource | null,
  ): void;
  onPasswordManagerBusy(busy: boolean): void;
  onError(message: string): void;
}

export function ConnectionSshTab({
  config,
  ssh,
  busy,
  connecting,
  providerStatus,
  onChangeConfig,
  onUpdateSsh,
  onUpdateSecret,
  onPasswordManagerBusy,
  onError,
}: ConnectionSshTabProps) {
  return (
    <div className="ssh-properties">
      <h3>
        <ShieldCheck size={17} />
        SSH tunnel
      </h3>
      <label className="ssh-enabled">
        <input
          type="checkbox"
          checked={ssh.enabled}
          onChange={(event) => onUpdateSsh({ enabled: event.target.checked })}
        />
        Use SSH tunnel
      </label>
      <p className="credential-note">
        The database host and port in General are reached from the SSH server.
      </p>
      <fieldset disabled={!ssh.enabled || busy || connecting}>
        <div className="form-row host-row">
          <label className="form-field">
            SSH host
            <input
              required={ssh.enabled}
              value={ssh.host}
              placeholder="bastion.example.com"
              onChange={(event) => onUpdateSsh({ host: event.target.value })}
            />
          </label>
          <label className="form-field">
            SSH port
            <input
              required={ssh.enabled}
              type="number"
              min="1"
              max="65535"
              value={ssh.port}
              onChange={(event) => onUpdateSsh({ port: Number(event.target.value) })}
            />
          </label>
        </div>
        <label className="form-field">
          SSH username
          <input
            required={ssh.enabled}
            autoComplete="off"
            value={ssh.user}
            onChange={(event) => onUpdateSsh({ user: event.target.value })}
          />
        </label>
        <label className="form-field">
          SSH authentication
          <select
            aria-label="SSH authentication"
            value={ssh.auth}
            onChange={(event) => onUpdateSsh({ auth: event.target.value as SshAuthMode })}
          >
            <option value="agent">OpenSSH agent</option>
            <option value="key">Private key</option>
            <option value="password">Password</option>
          </select>
        </label>
        {ssh.auth === 'key' && (
          <>
            <label className="form-field">
              Private key file
              <div className="ssh-key-picker">
                <input
                  aria-label="Private key file"
                  required={ssh.enabled}
                  value={ssh.privateKey ?? ''}
                  placeholder="~/.ssh/id_ed25519"
                  onChange={(event) => onUpdateSsh({ privateKey: event.target.value || null })}
                />
                <button
                  type="button"
                  className="subtle-button"
                  aria-label="Choose SSH private key"
                  onClick={() => {
                    void api.chooseSshKey().then((result) => {
                      if (!result.ok) onError(result.error.message);
                      else if (result.value) onUpdateSsh({ privateKey: result.value });
                    });
                  }}
                >
                  <FolderOpen size={14} />
                  Choose…
                </button>
              </div>
            </label>
            <SecretInput
              label="Key passphrase"
              password={ssh.passphrase}
              source={config.credentialSources?.sshPassphrase}
              onChange={(password, source) => onUpdateSecret('sshPassphrase', password, source)}
              onBusy={onPasswordManagerBusy}
            />
          </>
        )}
        {ssh.auth === 'password' && (
          <SecretInput
            label="SSH password"
            password={ssh.password}
            source={config.credentialSources?.sshPassword}
            onChange={(password, source) => onUpdateSecret('sshPassword', password, source)}
            onBusy={onPasswordManagerBusy}
          />
        )}
        {ssh.auth === 'agent' && (
          <>
            <label className="form-field">
              Agent provider
              <select
                aria-label="SSH agent provider"
                value={
                  ssh.agentSocketPath ===
                  '~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock'
                    ? 'onepassword'
                    : ssh.agentSocketPath
                      ? 'custom'
                      : 'default'
                }
                onChange={(event) =>
                  onUpdateSsh({
                    agentSocketPath:
                      event.target.value === 'onepassword'
                        ? '~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock'
                        : event.target.value === 'custom'
                          ? '~/.ssh/agent.sock'
                          : null,
                  })
                }
              >
                <option value="default">Default OpenSSH agent</option>
                <option value="onepassword">1Password SSH agent</option>
                <option value="custom">Custom agent socket</option>
              </select>
            </label>
            <label className="form-field">
              SSH agent socket
              <input
                placeholder="Default: SSH_AUTH_SOCK"
                value={ssh.agentSocketPath ?? ''}
                onChange={(event) => onUpdateSsh({ agentSocketPath: event.target.value || null })}
              />
            </label>
            <p className="credential-note">
              Uses the local SSH agent or selected socket. For 1Password, enable Settings &gt;
              Developer &gt; Use the SSH agent and approve its authentication prompt. Private keys
              remain in the agent.
            </p>
            {ssh.agentSocketPath ===
              '~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock' && (
              <>
                <p className="credential-note" role="status">
                  {providerStatus?.onepasswordAgentAvailable
                    ? '1Password agent socket detected.'
                    : 'Enable the SSH agent in 1Password. This feature works independently of 1Password CLI.'}
                </p>
                <button
                  type="button"
                  className="subtle-button"
                  onClick={() => void api.openPasswordManagerHelp('ssh')}
                >
                  1Password SSH setup
                </button>
              </>
            )}
          </>
        )}
        <details className="advanced-connection">
          <summary>Host verification</summary>
          <label className="form-field">
            Known hosts file
            <input
              placeholder="~/.ssh/known_hosts"
              value={ssh.knownHostsPath ?? ''}
              onChange={(event) => onUpdateSsh({ knownHostsPath: event.target.value || null })}
            />
          </label>
          <label className="form-field">
            Trusted host key fingerprint
            <input
              placeholder="SHA256:…"
              value={ssh.hostKeyFingerprint ?? ''}
              onChange={(event) => onUpdateSsh({ hostKeyFingerprint: event.target.value || null })}
            />
          </label>
        </details>
      </fieldset>
      <h3>SSL</h3>
      <div className="form-row">
        <label className="form-field">
          TLS
          <select
            aria-label="TLS"
            value={config.tls}
            onChange={(event) => onChangeConfig({ ...config, tls: event.target.value as TlsMode })}
          >
            <option value="prefer">Prefer TLS</option>
            <option value="disable">Off — local or trusted network</option>
            <option value="require">Required — encryption only</option>
            <option value="verifyca">Verify server certificate</option>
            <option value="verify">Verify certificate and hostname</option>
          </select>
        </label>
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
      </div>
      <p className="credential-note">
        Server keys are verified before authentication. New keys require your approval; changed keys
        block the connection. SSH passwords and key passphrases use their selected credential
        source.
      </p>
    </div>
  );
}
