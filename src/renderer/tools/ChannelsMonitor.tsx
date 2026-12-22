import { useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Pause, Play, Radio, Send, Trash2, X } from 'lucide-react';
import { api } from '../api';
import type { PgChannelNotification, Reply } from '../../shared/types';

interface ChannelsMonitorProps {
  readOnly?: boolean;
  onListen(channel: string): Promise<Reply<string[]>>;
  onUnlisten(channel: string | null): Promise<Reply<string[]>>;
  onSendNotify(channel: string, payload: string): Promise<Reply<void>>;
  onCopyText?(text: string): void;
}

interface ChannelEvent extends PgChannelNotification {
  id: number;
}

function formatEventTime(raw: string): string {
  const millis = Number(raw);
  if (!Number.isFinite(millis) || millis <= 0) return raw;
  const date = new Date(millis);
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const ms = String(date.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

export function formatNotificationPayload(payload: string): { pretty: string; isJson: boolean } {
  const trimmed = payload.trim();
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) {
    return { pretty: payload, isJson: false };
  }
  try {
    return { pretty: JSON.stringify(JSON.parse(trimmed), null, 2), isJson: true };
  } catch {
    return { pretty: payload, isJson: false };
  }
}

export function ChannelsMonitor({
  readOnly,
  onListen,
  onUnlisten,
  onSendNotify,
  onCopyText,
}: ChannelsMonitorProps) {
  const [channelInput, setChannelInput] = useState('');
  const [channels, setChannels] = useState<string[]>([]);
  const [events, setEvents] = useState<ChannelEvent[]>([]);
  const [paused, setPaused] = useState(false);
  const [filter, setFilter] = useState('');
  const [sendChannel, setSendChannel] = useState('');
  const [sendPayload, setSendPayload] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pausedRef = useRef(false);
  const nextId = useRef(1);
  const activeCount = useRef(0);
  const unlistenRef = useRef(onUnlisten);
  pausedRef.current = paused;
  activeCount.current = channels.length;
  unlistenRef.current = onUnlisten;

  useEffect(() => {
    let active = true;
    let stop: (() => void) | null = null;
    void api
      .onChannelNotification((notification) => {
        if (!active || pausedRef.current) return;
        setEvents((previous) => [
          { ...notification, id: nextId.current++ },
          ...previous.slice(0, 499),
        ]);
      })
      .then((unlisten) => {
        if (active) stop = unlisten;
        else unlisten();
      });
    return () => {
      active = false;
      stop?.();
      if (activeCount.current > 0) void unlistenRef.current(null);
    };
  }, []);

  const visibleEvents = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return events;
    return events.filter(
      (item) =>
        item.channel.toLowerCase().includes(query) ||
        item.payload.toLowerCase().includes(query) ||
        String(item.pid).includes(query),
    );
  }, [events, filter]);

  async function subscribe() {
    const target = channelInput.trim();
    if (!target || busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await onListen(target);
      if (!response.ok) {
        setError(response.error.message);
        return;
      }
      setChannels(response.value);
      setChannelInput('');
      if (!sendChannel) setSendChannel(target);
      setNotice(`Listening on "${target}".`);
    } finally {
      setBusy(false);
    }
  }

  async function unsubscribe(channel: string | null) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await onUnlisten(channel);
      if (!response.ok) {
        setError(response.error.message);
        return;
      }
      setChannels(response.value);
      setNotice(channel ? `Stopped listening on "${channel}".` : 'Stopped all channel listeners.');
    } finally {
      setBusy(false);
    }
  }

  async function send() {
    const target = sendChannel.trim();
    if (!target || busy || readOnly) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const response = await onSendNotify(target, sendPayload);
      if (!response.ok) {
        setError(response.error.message);
        return;
      }
      setNotice(`Sent NOTIFY to "${target}".`);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="monitor-channels" aria-label="LISTEN and NOTIFY channels">
      <div className="monitor-channels-bar">
        <form
          className="monitor-channels-form"
          onSubmit={(event) => {
            event.preventDefault();
            void subscribe();
          }}
        >
          <input
            aria-label="Channel to listen on"
            placeholder="Channel name (e.g. orders_events)"
            value={channelInput}
            onChange={(event) => setChannelInput(event.target.value)}
          />
          <button type="submit" className="primary-button" disabled={busy || !channelInput.trim()}>
            <Radio size={13} />
            Listen
          </button>
        </form>
        <input
          className="monitor-channels-filter"
          aria-label="Filter notifications"
          placeholder="Filter events…"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        <button
          type="button"
          className="subtle-button"
          onClick={() => setPaused((value) => !value)}
        >
          {paused ? <Play size={13} /> : <Pause size={13} />}
          {paused ? 'Resume' : 'Pause'}
        </button>
        <button
          type="button"
          className="subtle-button"
          disabled={!events.length}
          onClick={() => setEvents([])}
        >
          <Trash2 size={13} />
          Clear
        </button>
        {channels.length > 0 && (
          <button
            type="button"
            className="subtle-button"
            disabled={busy}
            onClick={() => void unsubscribe(null)}
          >
            Unlisten all
          </button>
        )}
      </div>

      {channels.length > 0 && (
        <div className="monitor-channel-chips" aria-label="Subscribed channels">
          {channels.map((channel) => (
            <span key={channel} className="monitor-channel-chip">
              <code>{channel}</code>
              <button
                type="button"
                aria-label={`Unlisten ${channel}`}
                disabled={busy}
                onClick={() => void unsubscribe(channel)}
              >
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}

      {error && (
        <p className="connection-error" role="alert">
          {error}
        </p>
      )}
      {notice && !error && (
        <p className="server-activity-notice" role="status">
          {notice}
        </p>
      )}

      <div className="monitor-channels-body">
        <div className="monitor-channels-log">
          {visibleEvents.length === 0 ? (
            <p className="monitor-empty">
              {channels.length === 0
                ? 'Subscribe to one or more channels to stream live PostgreSQL NOTIFY events.'
                : 'Waiting for notifications…'}
            </p>
          ) : (
            <ul className="monitor-event-list" aria-label="Received notifications">
              {visibleEvents.map((item) => {
                const formatted = formatNotificationPayload(item.payload);
                return (
                  <li key={item.id} className="monitor-event-item">
                    <div className="monitor-event-head">
                      <span className="monitor-event-time">{formatEventTime(item.receivedAt)}</span>
                      <code className="monitor-event-channel">{item.channel}</code>
                      <span className="monitor-event-pid">PID {item.pid}</span>
                      {formatted.isJson && <span className="monitor-badge">JSON</span>}
                      {onCopyText && (
                        <button
                          type="button"
                          className="icon-button"
                          aria-label={`Copy payload ${item.id}`}
                          title="Copy payload"
                          onClick={() => onCopyText(item.payload)}
                        >
                          <Copy size={12} />
                        </button>
                      )}
                    </div>
                    <pre className="monitor-event-payload">
                      {formatted.pretty || '(empty payload)'}
                    </pre>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <form
          className="monitor-notify-sender"
          aria-label="Send NOTIFY"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <h4>Send NOTIFY</h4>
          <label>
            Channel
            <input
              aria-label="Notify channel"
              placeholder="orders_events"
              value={sendChannel}
              disabled={readOnly}
              onChange={(event) => setSendChannel(event.target.value)}
            />
          </label>
          <label>
            Payload
            <textarea
              aria-label="Notify payload"
              rows={5}
              placeholder='{"event":"created"}'
              value={sendPayload}
              disabled={readOnly}
              onChange={(event) => setSendPayload(event.target.value)}
            />
          </label>
          <button
            type="submit"
            className="primary-button"
            disabled={busy || readOnly || !sendChannel.trim()}
            title={readOnly ? 'This data source is read only.' : 'Send PostgreSQL NOTIFY'}
          >
            <Send size={13} />
            Send NOTIFY
          </button>
          {readOnly && <p className="monitor-hint">Read-only data sources cannot send NOTIFY.</p>}
        </form>
      </div>
    </div>
  );
}
