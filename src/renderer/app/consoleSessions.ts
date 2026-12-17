import { useRef, useState, type SetStateAction } from 'react';
import { sessionApi } from '../api';
import { SessionController } from './sessionController';

export type ConsoleSession = SessionController;

export function newConsoleSession(id = '', changed?: () => void): ConsoleSession {
  return new SessionController(id, sessionApi(id || null), changed);
}

export function consoleSessionKey(
  tab: { databaseSessionId?: string | null } | null | undefined,
): string {
  return tab?.databaseSessionId ?? '';
}

export function sessionHasWork(session: ConsoleSession): boolean {
  return (
    session.drafts.current.size > 0 ||
    session.transactionUnverified ||
    session.transactionRef.current.state !== 'idle'
  );
}

export function useConsoleSessions(key: string) {
  const sessions = useRef(new Map<string, ConsoleSession>());
  const [revision, render] = useState(0);
  let session = sessions.current.get(key);
  if (!session) {
    session = newConsoleSession(key, () => render((revision) => revision + 1));
    sessions.current.set(key, session);
  }
  const current = session;
  const setter =
    <
      K extends
        | 'connection'
        | 'tunnel'
        | 'metadata'
        | 'profileId'
        | 'transaction'
        | 'running'
        | 'connecting'
        | 'refreshing',
    >(
      field: K,
    ) =>
    (value: SetStateAction<ConsoleSession[K]>) =>
      current.set(field, value);
  return {
    revision,
    sessions,
    session: current,
    setConnection: setter('connection'),
    setTunnel: setter('tunnel'),
    setMetadata: setter('metadata'),
    setProfileId: setter('profileId'),
    setTransaction: setter('transaction'),
    setRunning: setter('running'),
    setConnecting: setter('connecting'),
    setRefreshing: setter('refreshing'),
  };
}
