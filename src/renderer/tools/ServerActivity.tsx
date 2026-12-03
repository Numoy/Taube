import { useCallback, useEffect, useRef, useState } from 'react';
import { Database, RefreshCw, X } from 'lucide-react';
import type {
  BackendSignal,
  Reply,
  ServerActivity as Activity,
  ServerBackend,
} from '../../shared/types';
import './server-activity.css';

interface Props {
  visible: boolean;
  sourceName: string;
  readOnly?: boolean;
  onLoad(lifetime: AbortSignal): Promise<Reply<Activity>>;
  onSignal(signal: BackendSignal, lifetime: AbortSignal): Promise<Reply<Activity>>;
  onClose(): void;
}

export function formatActivityDuration(seconds: number | null) {
  if (seconds === null) return '';
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

export function ServerActivity({
  visible,
  sourceName,
  readOnly,
  onLoad,
  onSignal,
  onClose,
}: Props) {
  const dock = useRef<HTMLElement>(null);
  const [backends, setBackends] = useState<ServerBackend[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [auto, setAuto] = useState(false);
  const [hideIdle, setHideIdle] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [terminating, setTerminating] = useState<number | null>(null);
  const pending = useRef<AbortController | null>(null);
  const actions = useRef({ onLoad, onSignal });
  useEffect(() => {
    actions.current = { onLoad, onSignal };
  });

  const run = useCallback(async (signal?: BackendSignal) => {
    if (pending.current) return;
    const request = new AbortController();
    pending.current = request;
    setBusy(true);
    setTerminating(null);
    try {
      const response = signal
        ? await actions.current.onSignal(signal, request.signal)
        : await actions.current.onLoad(request.signal);
      if (request.signal.aborted) return;
      if (!response.ok) {
        setError(response.error.message);
        return;
      }
      setError('');
      setBackends(response.value.backends);
      if (signal)
        setNotice(
          response.value.signalled
            ? `${signal.terminate ? 'Termination' : 'Cancellation'} was sent to backend ${signal.pid}.`
            : `Backend ${signal.pid} no longer exists.`,
        );
    } catch {
      if (!request.signal.aborted)
        setError('Server activity could not be read. Check the connection and retry.');
    } finally {
      if (pending.current === request) {
        pending.current = null;
        setBusy(false);
      }
    }
  }, []);
  useEffect(() => {
    if (!visible) return;
    dock.current?.focus({ preventScroll: true });
    void run();
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [visible, run]);
  useEffect(() => {
    if (!visible || !auto || terminating !== null) return;
    const timer = window.setInterval(() => {
      void run();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [visible, auto, run, terminating]);

  const shown = backends?.filter((backend) => !hideIdle || backend.state !== 'idle') ?? [];
  const current = shown.find((backend) => backend.pid === selected) ?? null;
  const blocked = (reason: string) => (readOnly ? 'This data source is read only.' : reason);

  return (
    <section
      ref={dock}
      hidden={!visible}
      className="server-activity-dock"
      aria-label="Server activity"
      tabIndex={-1}
      aria-busy={busy}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="server-activity-toolbar">
        <strong className="server-activity-source" title={sourceName}>
          <Database size={13} />
          <span>{sourceName}</span>
        </strong>
        <button className="subtle-button" disabled={busy} onClick={() => void run()}>
          <RefreshCw size={14} className={busy ? 'spin' : undefined} />
          {busy ? 'Reading…' : 'Refresh'}
        </button>
        <label className="server-activity-check">
          <input
            type="checkbox"
            checked={auto}
            onChange={(event) => setAuto(event.target.checked)}
          />
          Refresh every 5 seconds
        </label>
        <label className="server-activity-check">
          <input
            type="checkbox"
            checked={hideIdle}
            onChange={(event) => setHideIdle(event.target.checked)}
          />
          Hide idle
        </label>
        <span className="server-activity-spacer" />
        <button
          className="subtle-button"
          disabled={busy || !current || readOnly || !!error}
          title={blocked('Cancels the running query; the session stays connected.')}
          onClick={() => {
            if (current) void run({ pid: current.pid, terminate: false });
          }}
        >
          Cancel query
        </button>
        {current && terminating === current.pid ? (
          <button
            className="primary-button danger-button"
            disabled={busy || readOnly || !!error}
            onClick={() => void run({ pid: current.pid, terminate: true })}
          >
            Confirm: terminate {current.pid}
          </button>
        ) : (
          <button
            className="subtle-button"
            disabled={busy || !current || readOnly || !!error}
            title={blocked('Closes the session and rolls back its open transaction.')}
            onClick={() => setTerminating(current?.pid ?? null)}
          >
            Terminate session…
          </button>
        )}
        <button
          className="icon-button"
          title="Close server activity"
          aria-label="Close server activity"
          onClick={onClose}
        >
          <X size={15} />
        </button>
      </div>
      {error && (
        <p className="connection-error" role="alert">
          {error}{' '}
          <button className="subtle-button" disabled={busy} onClick={() => void run()}>
            Retry
          </button>
        </p>
      )}
      {notice && !error && (
        <p role="status" className="server-activity-notice">
          {notice}
        </p>
      )}
      <div className="server-activity-content">
        <div className="server-activity-table">
          {backends === null ? (
            !error && <p role="status">Reading server activity…</p>
          ) : shown.length === 0 ? (
            <p>No {hideIdle ? 'active ' : ''}client backends other than this monitor.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>PID</th>
                  <th>User</th>
                  <th>Database</th>
                  <th>Application</th>
                  <th>State</th>
                  <th>For</th>
                  <th>Transaction</th>
                  <th>Waiting on</th>
                  <th>Blocked by</th>
                  <th>Query</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((backend) => (
                  <tr
                    key={backend.pid}
                    aria-selected={backend.pid === selected}
                    className={backend.blockedBy.length ? 'server-activity-blocked' : undefined}
                    onClick={() => {
                      setSelected(backend.pid);
                      setTerminating(null);
                    }}
                  >
                    <td>
                      <button
                        className="server-activity-pid"
                        aria-label={`Select backend ${backend.pid}`}
                        aria-pressed={backend.pid === selected}
                        onClick={() => {
                          setSelected(backend.pid);
                          setTerminating(null);
                        }}
                      >
                        {backend.pid}
                      </button>
                    </td>
                    <td>{backend.user}</td>
                    <td>{backend.database}</td>
                    <td>{backend.application}</td>
                    <td>{backend.state}</td>
                    <td>{formatActivityDuration(backend.stateSeconds)}</td>
                    <td>{formatActivityDuration(backend.transactionSeconds)}</td>
                    <td>{backend.wait}</td>
                    <td>{backend.blockedBy.join(', ')}</td>
                    <td className="server-activity-query" title={backend.query}>
                      {backend.query}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        {current && (
          <section className="server-activity-inspector">
            <h3>
              Selected query <span>PID {current.pid}</span>
            </h3>
            <pre className="server-activity-detail" aria-label="Selected query">
              {current.query || 'No query text is available for this backend.'}
            </pre>
          </section>
        )}
      </div>
      <footer className="server-activity-footer">
        <p>
          {backends ? `${shown.length} of ${backends.length} sessions` : 'Server activity'}
          <span>Other users’ query text requires the pg_read_all_stats role.</span>
        </p>
      </footer>
    </section>
  );
}
