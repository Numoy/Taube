import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { AiCloudStatus, AiProvider } from '../shared/ai';
import type { AssistantStatus } from '../shared/types';
import { api } from './api';

function stored(key: string): string | null { try { return localStorage.getItem(key); } catch { return null; } }

export function preferredAiModel(status: AssistantStatus | null | undefined, explicit: string | null): string {
  if (!status || !Array.isArray(status.models)) return '';
  if (status.models.some(model => model.id === explicit)) return explicit!;
  const recommended = status.models.find(model => model.id === (status.memoryGB >= 16 ? 'qwen-coder-7b' : 'qwen-coder-compact'));
  return (recommended?.ready ? recommended.id : null) ?? status.models.find(model => model.ready)?.id ?? recommended?.id ?? status.models[0]?.id ?? '';
}

export function cloudAiReady(cloud: AiCloudStatus | null): boolean {
  if (!cloud?.config.enabled || !cloud.config.approvedForSqlSchema || !cloud.config.model.trim()) return false;
  if (cloud.config.baseUrl.length > 2048 || [...cloud.config.baseUrl].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) return false;
  let url: URL;
  try { url = new URL(cloud.config.baseUrl); } catch { return false; }
  const loopback = ['localhost', '[::1]'].includes(url.hostname) || /^127\.\d+\.\d+\.\d+$/.test(url.hostname);
  if (url.username || url.password || url.hash || url.search || url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return false;
  return true;
}

export function useAiWorkspace() {
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [cloud, updateCloud] = useState<AiCloudStatus | null>(null);
  const [kind, setKind] = useState<'local' | 'cloud'>(() => stored('birdsql-ai-provider') === 'cloud' ? 'cloud' : 'local');
  const [modelId, setModelId] = useState(() => stored('birdsql-local-model') ?? '');
  const [inlineEnabled, setInlineEnabled] = useState(() => stored('birdsql-ai-inline') !== 'false');
  const [error, setError] = useState('');
  const alive = useRef(true);
  const revision = useRef({ refresh: 0, local: 0, cloud: 0 });
  const localStatus = useRef(status); localStatus.current = status;
  const remember = useCallback((key: string, value: string) => {
    try { localStorage.setItem(key, value); }
    catch { setError('AI preferences could not be saved. Changes apply to this window until it closes.'); }
  }, []);
  const receiveLocal = useCallback((value: AssistantStatus | null | undefined) => {
    if (!value || !Array.isArray(value.models)) { setStatus(null); setModelId(''); return false; }
    setStatus(value);
    setModelId(preferredAiModel(value, stored('birdsql-local-model')));
    return true;
  }, []);
  const refresh = useCallback(async () => {
    const current = { ...revision.current, refresh: ++revision.current.refresh };
    try {
      const [localReply, cloudReply] = await Promise.all([api.assistantStatus(), api.aiCloudStatus()]);
      if (!alive.current || current.refresh !== revision.current.refresh) return;
      const errors: string[] = [];
      if (current.local === revision.current.local) {
        if (!localReply.ok) errors.push(localReply.error.message);
        else if (!receiveLocal(localReply.value)) errors.push('Local AI status is unavailable. Refresh status to retry.');
      }
      if (current.cloud === revision.current.cloud) {
        if (!cloudReply.ok) errors.push(cloudReply.error.message);
        else if (cloudReply.value?.config) updateCloud(cloudReply.value);
        else { updateCloud(null); errors.push('Cloud AI status is unavailable. Refresh status to retry.'); }
      }
      setError(errors.join(' '));
    } catch {
      if (alive.current && current.refresh === revision.current.refresh) setError('AI status is unavailable. Refresh status to retry.');
    }
  }, [receiveLocal]);
  const setCloud = useCallback((value: AiCloudStatus) => {
    revision.current.cloud++;
    updateCloud(value);
    remember('birdsql-ai-cloud-revision', crypto.randomUUID());
  }, [remember]);
  useEffect(() => {
    alive.current = true;
    void refresh();
    let disposed = false;
    let stop: (() => void) | undefined;
    void listen<AssistantStatus>('assistant-status', event => { if (!disposed) { revision.current.local++; if (!receiveLocal(event.payload)) setError('Local AI status is unavailable. Refresh status to retry.'); } }).then(value => { if (disposed) value(); else stop = value; }).catch(() => { if (!disposed) setError('AI model status is unavailable. Open AI settings to retry.'); });
    const onFocus = () => void refresh();
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea && event.storageArea !== localStorage) return;
      if (event.key === null || event.key === 'birdsql-ai-provider') setKind(stored('birdsql-ai-provider') === 'cloud' ? 'cloud' : 'local');
      if (event.key === null || event.key === 'birdsql-local-model') setModelId(localStatus.current ? preferredAiModel(localStatus.current, stored('birdsql-local-model')) : stored('birdsql-local-model') ?? '');
      if (event.key === null || event.key === 'birdsql-ai-inline') setInlineEnabled(stored('birdsql-ai-inline') !== 'false');
      if (event.key === null || event.key === 'birdsql-ai-cloud-revision') { revision.current.cloud++; void refresh(); }
    };
    window.addEventListener('focus', onFocus); window.addEventListener('storage', onStorage);
    return () => { alive.current = false; disposed = true; revision.current.refresh++; stop?.(); window.removeEventListener('focus', onFocus); window.removeEventListener('storage', onStorage); };
  }, [refresh, receiveLocal]);
  const model = status?.models.find(item => item.id === modelId);
  const provider = useMemo<AiProvider>(() => kind === 'local' ? { kind, modelId } : { kind }, [kind, modelId]);
  const ready = kind === 'local' ? !!model?.ready : cloudAiReady(cloud);
  const unavailableReason = kind === 'local' ? !status ? 'Loading local models…' : 'Download a local model in AI settings to enable chat and automatic suggestions.' : 'Configure and enable a cloud provider in AI settings.';
  return {
    status, cloud, provider, modelId, ready, inlineEnabled, error, refresh, setCloud,
    providerLabel: kind === 'local' ? model?.label ?? 'Local AI' : cloud?.config.model || 'Cloud AI',
    unavailableReason,
    setProvider: (value: 'local' | 'cloud') => { remember('birdsql-ai-provider', value); setKind(value); },
    setModel: (value: string) => { remember('birdsql-local-model', value); setModelId(value); },
    setInlineEnabled: (value: boolean) => { remember('birdsql-ai-inline', String(value)); setInlineEnabled(value); },
  };
}
