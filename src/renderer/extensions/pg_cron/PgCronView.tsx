import type { ExtensionResultViewProps } from '../types';
import '../extensions-extra.css';

export function describeCronExpression(expr: string): string {
  const trimmed = expr.trim();
  if (/^\d+\s+seconds?$/i.test(trimmed)) return `Every ${trimmed}`;
  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5) return trimmed;
  const [min, hour, dom, month, dow] = parts;
  if (trimmed === '* * * * *') return 'Every minute';
  if (min.startsWith('*/') && hour === '*' && dom === '*' && month === '*' && dow === '*')
    return `Every ${min.slice(2)} minutes`;
  if (hour === '*' && dom === '*' && month === '*' && dow === '*') return `Hourly at minute ${min}`;
  if (dom === '*' && month === '*' && dow === '*' && /^\d+$/.test(min) && /^\d+$/.test(hour))
    return `Daily at ${hour.padStart(2, '0')}:${min.padStart(2, '0')} UTC`;
  if (dom === '*' && month === '*' && dow !== '*')
    return `Weekly (day ${dow}) at ${hour}:${min.padStart(2, '0')} UTC`;
  return `At ${min} ${hour} ${dom} ${month} ${dow}`;
}

export default function PgCronView({
  statement,
  rows,
  onSelectRow,
  onInspectRow,
}: ExtensionResultViewProps) {
  const colIndex = (name: string) =>
    statement.columns.findIndex((col) => col.name.toLowerCase() === name);
  const jobIdIdx = colIndex('jobid');
  const scheduleIdx = colIndex('schedule');
  const commandIdx = colIndex('command');
  const activeIdx = colIndex('active');
  const statusIdx = colIndex('status');
  const startIdx = colIndex('start_time');
  const returnIdx = colIndex('return_message');

  return (
    <section className="ext-result-panel" aria-label="pg_cron schedule view">
      <div className="ext-result-toolbar">
        <strong>pg_cron</strong>
        <span className="ext-result-meta">
          {rows.length.toLocaleString()} entr{rows.length === 1 ? 'y' : 'ies'}
        </span>
      </div>
      <div className="ext-cron-list">
        {rows.map((row, index) => {
          const schedule =
            scheduleIdx >= 0 && row[scheduleIdx] != null ? String(row[scheduleIdx]) : null;
          const command = commandIdx >= 0 && row[commandIdx] != null ? String(row[commandIdx]) : '';
          const status = statusIdx >= 0 && row[statusIdx] != null ? String(row[statusIdx]) : null;
          const active =
            activeIdx >= 0 ? String(row[activeIdx]) !== 'f' && row[activeIdx] !== false : null;
          const jobId = jobIdIdx >= 0 ? String(row[jobIdIdx] ?? '') : `#${index + 1}`;
          return (
            <div
              key={index}
              className="ext-cron-card"
              onClick={() => onSelectRow(index)}
              onDoubleClick={() => onInspectRow(index)}
            >
              <div className="ext-cron-head">
                <strong>Job {jobId}</strong>
                {schedule && (
                  <span className="ext-cron-schedule" title={schedule}>
                    {describeCronExpression(schedule)} (<code>{schedule}</code>)
                  </span>
                )}
                {active !== null && (
                  <span className={`ext-badge ${active ? 'ok' : 'muted'}`}>
                    {active ? 'Active' : 'Paused'}
                  </span>
                )}
                {status && (
                  <span
                    className={`ext-badge ${status === 'succeeded' ? 'ok' : status === 'failed' ? 'error' : 'muted'}`}
                  >
                    {status}
                  </span>
                )}
                {startIdx >= 0 && row[startIdx] != null && (
                  <small className="ext-result-meta">{String(row[startIdx])}</small>
                )}
              </div>
              {command && <pre className="ext-cron-sql">{command}</pre>}
              {returnIdx >= 0 && row[returnIdx] != null && (
                <p className="ext-cron-message">{String(row[returnIdx])}</p>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
