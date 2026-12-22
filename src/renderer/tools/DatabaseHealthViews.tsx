import { ExternalLink } from 'lucide-react';
import type { DatabaseHealthSnapshot } from '../../shared/types';
import { schemaQualified } from './schemaDesign';

export function formatStorageBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}

export function LocksHealthView({
  snapshot,
  loading,
}: {
  snapshot: DatabaseHealthSnapshot | null;
  loading: boolean;
}) {
  if (!snapshot) {
    return <p className="monitor-empty">{loading ? 'Reading lock tree…' : 'No lock data yet.'}</p>;
  }
  if (snapshot.locks.length === 0) {
    return <p className="monitor-empty">No active relation locks or waiting sessions.</p>;
  }
  return (
    <div className="server-activity-table">
      <table aria-label="Database locks">
        <thead>
          <tr>
            <th>PID</th>
            <th>Status</th>
            <th>Blocked by</th>
            <th>Relation</th>
            <th>Mode</th>
            <th>Type</th>
            <th>Wait</th>
            <th>User</th>
            <th>Query</th>
          </tr>
        </thead>
        <tbody>
          {snapshot.locks.map((entry, index) => (
            <tr
              key={`${entry.pid}-${entry.relation}-${entry.mode}-${index}`}
              className={
                !entry.granted || entry.blockedBy.length ? 'server-activity-blocked' : undefined
              }
            >
              <td>{entry.pid}</td>
              <td>{entry.granted ? 'Granted' : 'Waiting'}</td>
              <td>{entry.blockedBy.join(', ') || '—'}</td>
              <td>{entry.relation}</td>
              <td>{entry.mode}</td>
              <td>{entry.lockType}</td>
              <td>{entry.waitSeconds > 0 ? `${entry.waitSeconds}s` : '—'}</td>
              <td>{entry.user}</td>
              <td className="server-activity-query" title={entry.query}>
                {entry.query}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function SlowQueriesHealthView({
  snapshot,
  loading,
  onOpenQuery,
}: {
  snapshot: DatabaseHealthSnapshot | null;
  loading: boolean;
  onOpenQuery?(sql: string): void;
}) {
  if (!snapshot) {
    return (
      <p className="monitor-empty">
        {loading ? 'Reading pg_stat_statements…' : 'No query statistics yet.'}
      </p>
    );
  }
  if (!snapshot.slowQueriesAvailable) {
    return (
      <p className="monitor-empty">
        {snapshot.slowQueriesNote ?? 'pg_stat_statements is not available on this database.'}
      </p>
    );
  }
  if (snapshot.slowQueries.length === 0) {
    return <p className="monitor-empty">No recorded statements in pg_stat_statements yet.</p>;
  }
  return (
    <div className="server-activity-table">
      <table aria-label="Slow queries">
        <thead>
          <tr>
            <th>Calls</th>
            <th>Total (ms)</th>
            <th>Mean (ms)</th>
            <th>Rows</th>
            <th>Cache hit</th>
            <th>Query</th>
            {onOpenQuery && <th />}
          </tr>
        </thead>
        <tbody>
          {snapshot.slowQueries.map((entry, index) => (
            <tr key={`${entry.queryId}-${index}`}>
              <td>{entry.calls.toLocaleString()}</td>
              <td>{entry.totalTimeMs.toFixed(1)}</td>
              <td>{entry.meanTimeMs.toFixed(2)}</td>
              <td>{entry.rows.toLocaleString()}</td>
              <td>{entry.sharedHitRatio === null ? '—' : `${entry.sharedHitRatio.toFixed(1)}%`}</td>
              <td className="server-activity-query" title={entry.query}>
                {entry.query}
              </td>
              {onOpenQuery && (
                <td>
                  <button
                    type="button"
                    className="subtle-button"
                    onClick={() => onOpenQuery(entry.query)}
                  >
                    <ExternalLink size={12} />
                    Open
                  </button>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function StorageHealthView({
  snapshot,
  loading,
  onOpenQuery,
}: {
  snapshot: DatabaseHealthSnapshot | null;
  loading: boolean;
  onOpenQuery?(sql: string): void;
}) {
  if (!snapshot) {
    return (
      <p className="monitor-empty">
        {loading ? 'Reading storage and health metrics…' : 'No health data yet.'}
      </p>
    );
  }
  return (
    <div className="monitor-health-scroll">
      <div className="monitor-kpi-row">
        <div className="monitor-kpi-card">
          <span>Buffer cache hit ratio</span>
          <strong>
            {snapshot.cacheHitRatio === null ? '—' : `${snapshot.cacheHitRatio.toFixed(2)}%`}
          </strong>
        </div>
        <div className="monitor-kpi-card">
          <span>Tables inspected</span>
          <strong>{snapshot.storage.length}</strong>
        </div>
        <div className="monitor-kpi-card">
          <span>Unused non-unique indexes</span>
          <strong>{snapshot.unusedIndexes.length}</strong>
        </div>
        <div className="monitor-kpi-card">
          <span>Active maintenance ops</span>
          <strong>{snapshot.progress.length}</strong>
        </div>
      </div>

      {snapshot.progress.length > 0 && (
        <section className="monitor-health-section">
          <h4>Running operations (VACUUM / INDEX / ANALYZE)</h4>
          <div className="server-activity-table">
            <table aria-label="Running maintenance operations">
              <thead>
                <tr>
                  <th>Operation</th>
                  <th>PID</th>
                  <th>Relation</th>
                  <th>Phase</th>
                  <th>Progress</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.progress.map((item) => (
                  <tr key={`${item.kind}-${item.pid}`}>
                    <td>{item.kind}</td>
                    <td>{item.pid}</td>
                    <td>{item.relation || item.database}</td>
                    <td>{item.phase}</td>
                    <td>{item.percent === null ? '—' : `${item.percent.toFixed(1)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="monitor-health-section">
        <h4>Largest tables &amp; dead tuple bloat</h4>
        {snapshot.storage.length === 0 ? (
          <p className="monitor-empty">No user tables found in pg_stat_user_tables.</p>
        ) : (
          <div className="server-activity-table">
            <table aria-label="Table storage and bloat">
              <thead>
                <tr>
                  <th>Table</th>
                  <th>Total</th>
                  <th>Table</th>
                  <th>Indexes</th>
                  <th>Live tuples</th>
                  <th>Dead tuples</th>
                  <th>Dead %</th>
                </tr>
              </thead>
              <tbody>
                {snapshot.storage.map((item) => (
                  <tr
                    key={`${item.schema}.${item.name}`}
                    className={item.deadRatio >= 20 ? 'server-activity-blocked' : undefined}
                  >
                    <td>
                      {item.schema}.{item.name}
                    </td>
                    <td>{formatStorageBytes(item.totalBytes)}</td>
                    <td>{formatStorageBytes(item.tableBytes)}</td>
                    <td>{formatStorageBytes(item.indexBytes)}</td>
                    <td>{item.liveTuples.toLocaleString()}</td>
                    <td>{item.deadTuples.toLocaleString()}</td>
                    <td>{item.deadRatio.toFixed(1)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="monitor-health-section">
        <h4>Unused indexes (0 scans, excluding primary &amp; unique)</h4>
        {snapshot.unusedIndexes.length === 0 ? (
          <p className="monitor-empty">No unused non-unique indexes detected.</p>
        ) : (
          <div className="server-activity-table">
            <table aria-label="Unused indexes">
              <thead>
                <tr>
                  <th>Index</th>
                  <th>Table</th>
                  <th>Size</th>
                  <th>Scans</th>
                  {onOpenQuery && <th />}
                </tr>
              </thead>
              <tbody>
                {snapshot.unusedIndexes.map((item) => (
                  <tr key={`${item.schema}.${item.index}`}>
                    <td>{item.index}</td>
                    <td>
                      {item.schema}.{item.table}
                    </td>
                    <td>{formatStorageBytes(item.sizeBytes)}</td>
                    <td>{item.scans}</td>
                    {onOpenQuery && (
                      <td>
                        <button
                          type="button"
                          className="subtle-button"
                          onClick={() =>
                            onOpenQuery(
                              `DROP INDEX CONCURRENTLY ${schemaQualified(item.schema, item.index)};`,
                            )
                          }
                        >
                          Drop SQL
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
