import { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { InstalledAssistantStatus } from '../../shared/ai';
import { api } from '../api';

export function useInstalledAssistants() {
  const [status, setStatus] = useState<InstalledAssistantStatus | null>(null);
  const [error, setError] = useState('');
  const latest = useRef(-1);
  const refreshId = useRef(0);
  const alive = useRef(true);
  const receive = useCallback((value: InstalledAssistantStatus) => {
    if (!alive.current || value.revision < latest.current) return;
    latest.current = value.revision;
    refreshId.current++;
    setStatus(value);
    setError('');
  }, []);
  const refresh = useCallback(async () => {
    const id = ++refreshId.current;
    const result = await api.installedAssistantStatus();
    if (!alive.current || refreshId.current !== id) return;
    if (result.ok && result.value && Array.isArray(result.value.providers)) receive(result.value);
    else {
      setStatus(null);
      setError(result.ok ? 'Installed assistant status is unavailable.' : result.error.message);
    }
  }, [receive]);
  useEffect(() => {
    alive.current = true;
    let disposed = false;
    let stop: (() => void) | undefined;
    void listen<InstalledAssistantStatus>('installed-assistants-changed', (event) => {
      if (!disposed) receive(event.payload);
    })
      .then((unlisten) => {
        if (disposed) {
          unlisten();
          return;
        }
        stop = unlisten;
        void refresh();
      })
      .catch(() => {
        if (!disposed)
          setError('Installed assistant settings could not be monitored. Reopen BirdSQL to retry.');
      });
    const req = refreshId;
    window.addEventListener('focus', refresh);
    return () => {
      alive.current = false;
      disposed = true;
      req.current++;
      stop?.();
      window.removeEventListener('focus', refresh);
    };
  }, [receive, refresh]);
  return { status, error, refresh, receive };
}
