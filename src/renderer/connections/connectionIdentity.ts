import type { ConnectionConfig } from '../../shared/types';

export function sessionIdentity(config: ConnectionConfig): string {
  return JSON.stringify({
    name: '',
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: '',
    credentialSources:
      config.credentialSources && Object.values(config.credentialSources).some(Boolean)
        ? {
            databasePassword: config.credentialSources.databasePassword ?? null,
            sshPassword: config.credentialSources.sshPassword ?? null,
            sshPassphrase: config.credentialSources.sshPassphrase ?? null,
          }
        : null,
    tls: config.tls,
    readOnly: config.readOnly === true,
    channelBinding: config.channelBinding ?? 'prefer',
    searchPath: config.searchPath ?? null,
    sslRootCert: config.sslRootCert ?? null,
    sslClientCert: config.sslClientCert ?? null,
    sslClientKey: config.sslClientKey ?? null,
    ssh: config.ssh?.enabled
      ? {
          enabled: true,
          host: config.ssh.host,
          port: config.ssh.port,
          user: config.ssh.user,
          auth: config.ssh.auth,
          privateKey: config.ssh.privateKey ?? null,
          password: '',
          passphrase: '',
          knownHostsPath: config.ssh.knownHostsPath ?? null,
          hostKeyFingerprint: config.ssh.hostKeyFingerprint ?? null,
          agentSocketPath: config.ssh.agentSocketPath ?? null,
        }
      : null,
  });
}

export function serverIdentity(config: ConnectionConfig): string {
  return sessionIdentity({ ...config, searchPath: null });
}

export function matchesSessionIdentity(
  target: string | null | undefined,
  config: ConnectionConfig,
): boolean {
  if (!target) return false;
  try {
    return sessionIdentity(JSON.parse(target) as ConnectionConfig) === sessionIdentity(config);
  } catch {
    return false;
  }
}
