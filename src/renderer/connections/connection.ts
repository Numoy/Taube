import type {
  AppError,
  ChannelBindingMode,
  ConnectionConfig,
  ImportedSource,
  TlsMode,
} from '../../shared/types';
export function parseConnectionUrl(value: string): ConnectionConfig {
  const url = new URL(value.trim());
  if (!['postgres:', 'postgresql:'].includes(url.protocol))
    throw new Error('Use a postgres:// or postgresql:// connection URL.');
  if (!url.hostname || !url.username || url.pathname.length < 2)
    throw new Error('The URL needs a host, username, and database name.');
  const ssl = url.searchParams.get('sslmode');
  const modes: Record<string, TlsMode> = {
    disable: 'disable',
    prefer: 'prefer',
    require: 'require',
    'verify-ca': 'verifyca',
    'verify-full': 'verify',
  };
  if (ssl && !(ssl in modes))
    throw new Error('Use sslmode disable, prefer, require, verify-ca, or verify-full.');
  const database = decodeURIComponent(url.pathname.slice(1));
  const binding = url.searchParams.get('channel_binding');
  if (binding && !['disable', 'prefer', 'require'].includes(binding))
    throw new Error('Use channel_binding disable, prefer, or require.');
  return {
    name: database,
    host: url.hostname.replace(/^\[|\]$/g, ''),
    port: url.port ? Number(url.port) : 5432,
    database,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    tls: ssl
      ? modes[ssl]
      : ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
        ? 'disable'
        : 'verify',
    searchPath: url.searchParams.get('currentSchema') ?? undefined,
    sslRootCert: url.searchParams.get('sslrootcert') ?? undefined,
    sslClientCert: url.searchParams.get('sslcert') ?? undefined,
    sslClientKey: url.searchParams.get('sslkey') ?? undefined,
    ...(binding ? { channelBinding: binding as ChannelBindingMode } : {}),
  };
}

export function connectionErrorText(error: AppError, config: ConnectionConfig): string {
  const credentials =
    error.code === '28P01'
      ? config.credentialSources?.databasePassword
        ? 'The linked credential source supplied this connection’s database password. Check its reference and current value, or change Password source in Data Sources.'
        : config.password
          ? 'A database password was supplied for this attempt. Check Host, Port, Database and User against your database settings, and confirm the current database password. An SSH password is separate.'
          : 'No database password was supplied for this attempt. Enter the database password in General, choose a linked password source, or use Import saved passwords from DataGrip for an imported data source. An SSH password is separate.'
      : null;
  return [
    error.message,
    error.code ? (/^[A-Z0-9]{5}$/.test(error.code) ? `SQLSTATE ${error.code}` : error.code) : null,
    error.detail,
    error.hint,
    credentials,
  ]
    .filter(Boolean)
    .join(' ');
}

export function sourceSettingsBlocked(source: ImportedSource) {
  return (
    source.sshImportState === 'unresolved' ||
    source.warnings.some((warning) => warning.startsWith('Blocking:'))
  );
}
