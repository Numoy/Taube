import { useCallback, useEffect, useRef, useState } from 'react';
import { version } from '../../../package.json';
import type { UpdateStatus } from '../../shared/types';
import { api } from '../api';
import { listenSafely } from '../app/listenSafely';
import { readStorage, writeStorage } from './storage';

const initial: UpdateStatus = {
  revision: 0,
  phase: 'idle',
  currentVersion: version,
  availableVersion: null,
  notes: null,
  downloaded: 0,
  total: null,
  error: null,
  enabled: false,
};

export function useUpdates(ready: boolean) {
  const [status, setStatus] = useState(initial);
  const snapshot = useRef(initial);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [automatic, setAutomatic] = useState(() => {
    return readStorage('birdsql-auto-updates') !== 'false';
  });
  const checked = useRef(false);
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key === 'birdsql-auto-updates') setAutomatic(event.newValue !== 'false');
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, []);
  const accept = useCallback((value: UpdateStatus) => {
    if (value.revision < snapshot.current.revision) return;
    if (value.revision > snapshot.current.revision) setError('');
    snapshot.current = value;
    setStatus(value);
    if (value.phase === 'ready' && value.error) setOpen(true);
  }, []);
  useEffect(() => {
    if (!ready) return;
    let disposed = false;
    const stop = listenSafely<UpdateStatus>('update-status', (event) => {
      if (!disposed) accept(event.payload);
    });
    void api.updateStatus().then((reply) => {
      if (!disposed && reply.ok) accept(reply.value);
    });
    return () => {
      disposed = true;
      stop();
    };
  }, [ready, accept]);
  useEffect(() => {
    if (!ready || !status.enabled || !automatic || checked.current) return;
    checked.current = true;
    void api.checkUpdates(true).then((reply) => {
      if (reply.ok) accept(reply.value);
    });
  }, [ready, status.enabled, automatic, accept]);
  async function check() {
    setOpen(true);
    setError('');
    const reply = await api.checkUpdates();
    if (reply.ok) accept(reply.value);
    else setError(reply.error.message);
  }
  async function download() {
    setError('');
    const reply = await api.downloadUpdate();
    if (reply.ok) accept(reply.value);
    else setError(reply.error.message);
  }
  async function install() {
    setError('');
    setOpen(false);
    const reply = await api.installUpdate();
    if (!reply.ok) {
      setError(reply.error.message);
      setOpen(true);
    }
  }
  function configureAutomatic(value: boolean) {
    writeStorage('birdsql-auto-updates', String(value));
    setAutomatic(value);
  }
  return {
    status,
    open,
    setOpen,
    error: error || status.error,
    automatic,
    configureAutomatic,
    check,
    download,
    install,
  };
}
