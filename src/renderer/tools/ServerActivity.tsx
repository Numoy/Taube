import { useCallback, useEffect, useRef, useState } from 'react';
import { Database, RefreshCw, X } from 'lucide-react';
import type {
  BackendSignal,
  DatabaseHealthSnapshot,
  Reply,
  ServerActivity as Activity,
  ServerBackend,
} from '../../shared/types';
import { ChannelsMonitor } from './ChannelsMonitor';
import { LocksHealthView, SlowQueriesHealthView, StorageHealthView } from './DatabaseHealthViews';
import './server-activity.css';

type MonitorTab = 'sessions' | 'locks' | 'slow' | 'storage' | 'channels';

interface Props {
  visible: boolean;
  sourceName: string;
  readOnly?: boolean;
  onLoad(lifetime: AbortSignal): Promise<Reply<Activity>>;
  onSignal(signal: BackendSignal, lifetime: AbortSignal): Promise<Reply<Activity>>;
  onLoadHealth?(lifetime: AbortSignal): Promise<Reply<DatabaseHealthSnapshot>>;
  onListenChannel?(channel: string): Promise<Reply<string[]>>;
  onUnlistenChannel?(channel: string | null): Promise<Reply<string[]>>;
  onSendNotify?(channel: string, payload: string): Promise<Reply<void>>;
  onOpenQuery?(sql: string): void;
  onCopyText?(text: string): void;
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
  onLoadHealth,
  onListenChannel,
  onUnlistenChannel,
  onSendNotify,
  onOpenQuery,
  onCopyText,
  onClose,
}: Props) {
  const dock = useRef<HTMLElement>(null);
  const [tab, setTab] = useState<MonitorTab>('sessions');
  const [backends, setBackends] = useState<ServerBackend[] | null>(null);
  const [health, setHealth] = useState<DatabaseHealthSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [healthBusy, setHealthBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [auto, setAuto] = useState(false);
  const [hideIdle, setHideIdle] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const [terminating, setTerminating] = useState<number | null>(null);
  const pending = useRef<AbortController | null>(null);
  const healthPending = useRef<AbortController | null>(null);
  const actions = useRef({ onLoad, onSignal, onLoadHealth });
  useEffect(() => {
    actions.current = { onLoad, onSignal, onLoadHealth };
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

  const loadHealth = useCallback(async () => {
    if (!actions.current.onLoadHealth || healthPending.current) return;
    const request = new AbortController();
    healthPending.current = request;
    setHealthBusy(true);
    try {
      const response = await actions.current.onLoadHealth(request.signal);
      if (request.signal.aborted) return;
      if (!response.ok) {
        setError(response.error.message);
        return;
      }
      setError('');
      setHealth(response.value);
    } catch {
      if (!request.signal.aborted)
        setError('Database health metrics could not be read. Check the connection and retry.');
    } finally {
      if (healthPending.current === request) {
        healthPending.current = null;
        setHealthBusy(false);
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
      healthPending.current?.abort();
      healthPending.current = null;
    };
  }, [visible, run]);

  useEffect(() => {
    if (!visible) return;
    if ((tab === 'locks' || tab === 'slow' || tab === 'storage') && health === null) {
      void loadHealth();
    }
  }, [visible, tab, health, loadHealth]);

  useEffect(() => {
    if (!visible || !auto || terminating !== null || tab === 'channels') return;
    const timer = window.setInterval(() => {
      if (tab === 'sessions') void run();
      else void loadHealth();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [visible, auto, run, loadHealth, terminating, tab]);

  const shown = backends?.filter((backend) => !hideIdle || backend.state !== 'idle') ?? [];
  const current = shown.find((backend) => backend.pid === selected) ?? null;
  const blocked = (reason: string) => (readOnly ? 'This data source is read only.' : reason);
  const refreshing = tab === 'sessions' ? busy : healthBusy;
  const refreshActiveTab = () => {
    if (tab === 'sessions') void run();
    else if (tab !== 'channels') void loadHealth();
  };

  return (
    <section
      ref={dock}
      hidden={!visible}
      className="server-activity-dock"
      aria-label="Server activity"
      tabIndex={-1}
      aria-busy={refreshing}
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
        <div className="monitor-subtabs" role="tablist" aria-label="Database monitor sections">
          {(
            [
              ['sessions', 'Sessions'],
              ['locks', 'Locks'],
              ['slow', 'Slow Queries'],
              ['storage', 'Storage & Health'],
              ['channels', 'Channels'],
            ] as [MonitorTab, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={tab === id ? 'monitor-subtab active' : 'monitor-subtab'}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>
        {tab !== 'channels' && (
          <>
            <button className="subtle-button" disabled={refreshing} onClick={refreshActiveTab}>
              <RefreshCw size={14} className={refreshing ? 'spin' : undefined} />
              {refreshing ? 'Reading…' : 'Refresh'}
            </button>
            <label className="server-activity-check">
              <input
                type="checkbox"
                checked={auto}
                onChange={(event) => setAuto(event.target.checked)}
              />
              Refresh every 5 seconds
            </label>
          </>
        )}
        {tab === 'sessions' && (
          <label className="server-activity-check">
            <input
              type="checkbox"
              checked={hideIdle}
              onChange={(event) => setHideIdle(event.target.checked)}
            />
            Hide idle
          </label>
        )}
        <span className="server-activity-spacer" />
        {tab === 'sessions' && (
          <>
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
          </>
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
      {error && tab !== 'channels' && (
        <p className="connection-error" role="alert">
          {error}{' '}
          <button className="subtle-button" disabled={refreshing} onClick={refreshActiveTab}>
            Retry
          </button>
        </p>
      )}
      {notice && !error && tab === 'sessions' && (
        <p role="status" className="server-activity-notice">
          {notice}
        </p>
      )}
      <div className="server-activity-content">
        {tab === 'sessions' && (
          <>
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
          </>
        )}
        {tab === 'locks' && <LocksHealthView snapshot={health} loading={healthBusy} />}
        {tab === 'slow' && (
          <SlowQueriesHealthView snapshot={health} loading={healthBusy} onOpenQuery={onOpenQuery} />
        )}
        {tab === 'storage' && (
          <StorageHealthView snapshot={health} loading={healthBusy} onOpenQuery={onOpenQuery} />
        )}
        {tab === 'channels' && onListenChannel && onUnlistenChannel && onSendNotify && (
          <ChannelsMonitor
            readOnly={readOnly}
            onListen={onListenChannel}
            onUnlisten={onUnlistenChannel}
            onSendNotify={onSendNotify}
            onCopyText={onCopyText}
          />
        )}
      </div>
      <footer className="server-activity-footer">
        <p>
          {tab === 'sessions'
            ? backends
              ? `${shown.length} of ${backends.length} sessions`
              : 'Server activity'
            : tab === 'locks'
              ? `${health?.locks.length ?? 0} locks inspected`
              : tab === 'slow'
                ? `${health?.slowQueries.length ?? 0} statements`
                : tab === 'storage'
                  ? `${health?.storage.length ?? 0} tables · ${health?.unusedIndexes.length ?? 0} unused indexes`
                  : 'PostgreSQL LISTEN / NOTIFY live stream'}
          <span>Other users’ query text requires the pg_read_all_stats role.</span>
        </p>
      </footer>
    </section>
  );
}
