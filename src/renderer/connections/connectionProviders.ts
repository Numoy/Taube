import type { ConnectionConfig } from '../../shared/types';
import { parseConnectionUrl } from './connection';

export const connectionProviders = [
  {
    id: 'postgresql',
    name: 'PostgreSQL',
    mark: 'PG',
    instruction: 'Paste a PostgreSQL connection string, or enter the connection details below.',
    placeholder: 'postgresql://user:password@host:5432/database',
  },
  {
    id: 'supabase',
    name: 'Supabase',
    mark: 'S',
    instruction:
      'In your Supabase project, open Connect and copy the URI for Direct connection. On an IPv4-only network, choose Session pooler instead. Use your database password, not an API key.',
    placeholder: 'postgresql://postgres:[YOUR-PASSWORD]@db.project.supabase.co:5432/postgres',
  },
  {
    id: 'neon',
    name: 'Neon',
    mark: 'N',
    instruction:
      'In the Neon console, open Connect, choose your branch, database and role, then turn Connection pooling off. Copy the connection string.',
    placeholder:
      'postgresql://role:password@ep-example.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require',
  },
  {
    id: 'railway',
    name: 'Railway',
    mark: 'R',
    instruction:
      'Open your Railway PostgreSQL service and copy DATABASE_PUBLIC_URL. The private DATABASE_URL is only reachable inside Railway.',
    placeholder: 'postgresql://postgres:password@example.proxy.rlwy.net:12345/railway',
  },
] as const;

export type ConnectionProviderId = (typeof connectionProviders)[number]['id'];

export function detectConnectionProvider(host: string): ConnectionProviderId {
  const normalized = host.trim().toLowerCase();
  if (normalized.endsWith('.supabase.co') || normalized.endsWith('.pooler.supabase.com'))
    return 'supabase';
  if (normalized.endsWith('.neon.tech')) return 'neon';
  if (normalized.endsWith('.rlwy.net') || normalized.endsWith('.railway.internal'))
    return 'railway';
  return 'postgresql';
}

export function connectionEndpointError(
  config: Pick<ConnectionConfig, 'host' | 'port' | 'ssh'>,
): string | null {
  const host = config.host.trim().toLowerCase();
  const provider = detectConnectionProvider(host);
  if (provider === 'supabase' && config.port === 6543)
    return 'This is a Supabase transaction pooler. In Supabase → Connect, copy the Direct connection or Session pooler URI on port 5432. Taube needs a persistent database session.';
  if (provider === 'neon' && host.split('.')[0].endsWith('-pooler'))
    return 'This is a Neon transaction pooler. In Neon → Connect, turn Connection pooling off and copy the direct connection string. Taube needs a persistent database session.';
  if (host.endsWith('.railway.internal') && !config.ssh?.enabled)
    return 'This Railway address is private. Copy DATABASE_PUBLIC_URL from your PostgreSQL service to connect from this Mac, or configure an SSH tunnel into its network.';
  return null;
}

export function readConnectionString(
  value: string,
  selected: ConnectionProviderId,
  ssh?: ConnectionConfig['ssh'],
): { config: ConnectionConfig; provider: ConnectionProviderId; needsPassword: boolean } {
  let input = value
    .trim()
    .replace(/^psql\s+/, '')
    .replace(/^(?:export\s+)?(?:DATABASE_URL|DATABASE_PUBLIC_URL)\s*=\s*/, '');
  if (
    (input.startsWith("'") && input.endsWith("'")) ||
    (input.startsWith('"') && input.endsWith('"'))
  )
    input = input.slice(1, -1);
  let config: ConnectionConfig;
  try {
    config = parseConnectionUrl(input);
  } catch {
    throw new Error(
      'Paste a complete postgres:// or postgresql:// connection string with a host, user and database. Encode special characters in a password, or leave it out and enter it below.',
    );
  }
  const endpointError = connectionEndpointError({ ...config, ssh });
  if (endpointError) throw new Error(endpointError);
  const url = new URL(input);
  const supported = new Set([
    'sslmode',
    'sslrootcert',
    'sslcert',
    'sslkey',
    'currentSchema',
    'channel_binding',
  ]);
  if ([...url.searchParams.keys()].some((key) => !supported.has(key)))
    throw new Error(
      'This connection string includes unsupported options. Use a plain PostgreSQL URI with sslmode, sslrootcert, currentSchema or channel_binding, or enter the settings manually.',
    );
  if (
    url.hash ||
    url.pathname.slice(1).includes('/') ||
    !Number.isInteger(config.port) ||
    config.port < 1 ||
    config.port > 65535
  )
    throw new Error(
      'Check the connection string. Encode special characters in the database name and password.',
    );
  const detected = detectConnectionProvider(config.host);
  const provider = detected === 'postgresql' ? selected : detected;
  if (
    /^(?:\[(?:YOUR[-_ ]?)?(?:DB[-_ ]?)?PASSWORD\]|<(?:YOUR[-_ ]?)?PASSWORD>|\$\{[^}]+\})$/i.test(
      config.password,
    )
  )
    config.password = '';
  if (provider !== 'postgresql')
    config.name = `${connectionProviders.find((item) => item.id === provider)!.name} · ${config.database}`;
  return { config, provider, needsPassword: !config.password };
}
