import { LockKeyhole } from 'lucide-react';
import type { ConnectionConfig } from '../../shared/types';
import '../components/preferences.css';

export function ConnectionContextBadge({
  config,
  compact = false,
}: {
  config: ConnectionConfig | null | undefined;
  compact?: boolean;
}) {
  if (!config?.environment && !config?.readOnly) return null;
  const names = { development: 'Development', staging: 'Staging', production: 'Production' };
  return (
    <span className={`connection-context ${compact ? 'compact' : ''}`}>
      {config.environment && (
        <span
          className={`environment-badge environment-${config.environment}`}
          title={`${names[config.environment]} database`}
        >
          {compact
            ? { development: 'Dev', staging: 'Staging', production: 'Prod' }[config.environment]
            : names[config.environment]}
        </span>
      )}
      {config.readOnly && (
        <span className="readonly-badge" title="BirdSQL read-only connection">
          <LockKeyhole size={11} />
          {!compact && 'Read only'}
        </span>
      )}
    </span>
  );
}
