import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, SquarePlus } from 'lucide-react';
import { StopIcon } from '../components/DatabaseIcons';
import type { SessionController } from './sessionController';
import type { WorkspaceTab } from './workspaceTab';

interface QueryActivityProps {
  session: SessionController;
  tabs: WorkspaceTab[];
  activeId: string;
  onShow(id: string): void;
  onCancel(disconnectId?: string): void;
  onNew?(): void;
}

export function QueryActivity({
  session,
  tabs,
  activeId,
  onShow,
  onCancel,
  onNew,
}: QueryActivityProps) {
  const { preparing, running, runningSince, cancelRequested } = session;
  const startedAt = preparing?.startedAt ?? runningSince;
  const ownerId = preparing?.tabId ?? running;
  const owner = tabs.find((tab) => tab.id === ownerId);
  const shared = !!owner && owner.id !== activeId;
  const [now, setNow] = useState(Date.now);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const delay = window.setTimeout(() => setNow(Date.now()), 350);
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      window.clearTimeout(delay);
      window.clearInterval(interval);
    };
  }, [startedAt]);
  const stopping = preparing?.stop.signal.aborted || cancelRequested;
  const stalled = session.stalledQuery;
  const recoveryId = stalled && now - stalled.since >= 5000 ? stalled.id : null;
  if (!startedAt || (!shared && !stopping && now - startedAt < 300)) return null;
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  let label = 'Running query';
  if (preparing) label = session.connecting ? 'Connecting' : 'Preparing query';
  if (recoveryId) label = 'Still running';
  if (stopping) label = preparing ? 'Canceled · Waiting for session' : 'Canceling query';
  if (session.settling) label = 'Updating session';
  return (
    <div className="query-activity" role="group" aria-label="Query activity">
      <LoaderCircle className="spin" size={14} />
      <span role="status">{shared ? 'Session in use' : label}</span>
      {shared && (
        <button
          className="query-owner"
          title={`Show ${owner.name}.sql`}
          onClick={() => onShow(owner.id)}
        >
          Show {owner.name}
        </button>
      )}
      <span role="timer" aria-label="Elapsed time">
        {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
      </span>
      {onNew && (
        <button
          className="subtle-button"
          onClick={onNew}
          title="Open a separate session without interrupting this query"
        >
          <SquarePlus size={14} />
          Independent console
        </button>
      )}
      {recoveryId && (
        <button
          ref={trigger}
          className="subtle-button"
          aria-expanded={confirmId === recoveryId}
          onClick={() => setConfirmId(confirmId === recoveryId ? null : recoveryId)}
        >
          Disconnect…
        </button>
      )}
      <button
        className="subtle-button cancel-button"
        aria-label={shared ? `Cancel query in ${owner.name}` : 'Cancel'}
        title={owner ? `Cancel query in ${owner.name}` : 'Cancel query'}
        disabled={stopping || session.settling}
        onClick={() => onCancel()}
      >
        <StopIcon size={11} fill="currentColor" />
        {stopping ? 'Stopping…' : 'Cancel'}
      </button>
      {recoveryId && confirmId === recoveryId && (
        <div
          className="stalled-query-warning"
          role="group"
          aria-label="Disconnect stalled query"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              setConfirmId(null);
              trigger.current?.focus();
            }
          }}
        >
          <span>
            Disconnect this session for all its tabs? Uncommitted changes can be lost. The server
            may finish a write. Verify its outcome before retrying.
          </span>
          <button
            autoFocus
            className="subtle-button"
            onClick={() => {
              setConfirmId(null);
              trigger.current?.focus();
            }}
          >
            Keep waiting
          </button>
          <button
            className="subtle-button cancel-button"
            onClick={() => {
              setConfirmId(null);
              onCancel(recoveryId);
            }}
          >
            Disconnect session
          </button>
        </div>
      )}
    </div>
  );
}
