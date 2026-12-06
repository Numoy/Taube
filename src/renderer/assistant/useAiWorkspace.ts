import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import type {
  AiCloudStatus,
  AiInlineProvider,
  AiProvider,
  AiProviderChoice,
  InstalledAssistantId,
} from '../../shared/ai';
import type { AssistantStatus } from '../../shared/types';
import { api } from '../api';
import { useInstalledAssistants } from './useInstalledAssistants';

function stored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export const installedLabels = {
  codex: 'OpenAI Codex',
  gemini: 'Google Antigravity',
  claude: 'Claude Code',
} satisfies Record<InstalledAssistantId, string>;
function preferredProvider(): AiProviderChoice {
  const value = stored('birdsql-ai-provider');
  return value === 'cloud' || value === 'codex' || value === 'gemini' || value === 'claude'
    ? value
    : 'local';
}

export function preferredAiModel(
  status: AssistantStatus | null | undefined,
  explicit: string | null,
): string {
  if (!status || !Array.isArray(status.models)) return '';
  if (status.models.some((model) => model.id === explicit)) return explicit!;
  const recommended = status.models.find(
    (model) => model.id === (status.memoryGB >= 16 ? 'qwen-coder-7b' : 'qwen-coder-compact'),
  );
  return (
    (recommended?.ready ? recommended.id : null) ??
    status.models.find((model) => model.ready)?.id ??
    recommended?.id ??
    status.models[0]?.id ??
    ''
  );
}

export function cloudAiReady(cloud: AiCloudStatus | null): boolean {
  if (!cloud?.config.enabled || !cloud.config.approvedForSqlSchema || !cloud.config.model.trim())
    return false;
  if (
    cloud.config.baseUrl.length > 2048 ||
    [...cloud.config.baseUrl].some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    )
  )
    return false;
  let url: URL;
  try {
    url = new URL(cloud.config.baseUrl);
  } catch {
    return false;
  }
  const loopback =
    ['localhost', '[::1]'].includes(url.hostname) || /^127\.\d+\.\d+\.\d+$/.test(url.hostname);
  if (
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
  )
    return false;
  return true;
}

export function useAiWorkspace() {
  const [status, setStatus] = useState<AssistantStatus | null>(null);
  const [cloud, updateCloud] = useState<AiCloudStatus | null>(null);
  const [choice, setChoice] = useState<AiProviderChoice>(preferredProvider);
  const installed = useInstalledAssistants();
  const refreshInstalled = installed.refresh;
  const [modelId, setModelId] = useState(() => stored('birdsql-local-model') ?? '');
  const [inlineEnabled, setInlineEnabled] = useState(() => stored('birdsql-ai-inline') !== 'false');
  const [error, setError] = useState('');
  const alive = useRef(true);
  const revision = useRef({ refresh: 0, local: 0, cloud: 0 });
  const localStatus = useRef(status);
  localStatus.current = status;
  const remember = useCallback((key: string, value: string) => {
    try {
      localStorage.setItem(key, value);
    } catch {
      setError('AI preferences could not be saved. Changes apply to this window until it closes.');
    }
  }, []);
  const receiveLocal = useCallback((value: AssistantStatus | null | undefined) => {
    if (!value || !Array.isArray(value.models)) {
      setStatus(null);
      setModelId('');
      return false;
    }
    setStatus(value);
    setModelId(preferredAiModel(value, stored('birdsql-local-model')));
    return true;
  }, []);
  const refresh = useCallback(async () => {
    const current = { ...revision.current, refresh: ++revision.current.refresh };
    try {
      const [localReply, cloudReply] = await Promise.all([
        api.assistantStatus(),
        api.aiCloudStatus(),
      ]);
      if (!alive.current || current.refresh !== revision.current.refresh) return;
      const errors: string[] = [];
      if (current.local === revision.current.local) {
        if (!localReply.ok) errors.push(localReply.error.message);
        else if (!receiveLocal(localReply.value))
          errors.push('Local AI status is unavailable. Refresh status to retry.');
      }
      if (current.cloud === revision.current.cloud) {
        if (!cloudReply.ok) errors.push(cloudReply.error.message);
        else if (cloudReply.value?.config) updateCloud(cloudReply.value);
        else {
          updateCloud(null);
          errors.push('Cloud AI status is unavailable. Refresh status to retry.');
        }
      }
      setError(errors.join(' '));
    } catch {
      if (alive.current && current.refresh === revision.current.refresh)
        setError('AI status is unavailable. Refresh status to retry.');
    }
  }, [receiveLocal]);
  const setCloud = useCallback(
    (value: AiCloudStatus) => {
      revision.current.cloud++;
      updateCloud(value);
      remember('birdsql-ai-cloud-revision', crypto.randomUUID());
    },
    [remember],
  );
  useEffect(() => {
    alive.current = true;
    void refresh();
    let disposed = false;
    let stop: (() => void) | undefined;
    void listen<AssistantStatus>('assistant-status', (event) => {
      if (!disposed) {
        revision.current.local++;
        if (!receiveLocal(event.payload))
          setError('Local AI status is unavailable. Refresh status to retry.');
      }
    })
      .then((value) => {
        if (disposed) value();
        else stop = value;
      })
      .catch(() => {
        if (!disposed) setError('AI model status is unavailable. Open AI settings to retry.');
      });
    let lastFocusRefresh = 0;
    const onFocus = () => {
      const now = Date.now();
      if (now - lastFocusRefresh < 1500) return;
      lastFocusRefresh = now;
      void refresh();
      void refreshInstalled();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.storageArea && event.storageArea !== localStorage) return;
      if (event.key === null || event.key === 'birdsql-local-model')
        setModelId(
          localStatus.current
            ? preferredAiModel(localStatus.current, stored('birdsql-local-model'))
            : (stored('birdsql-local-model') ?? ''),
        );
      if (event.key === null || event.key === 'birdsql-ai-inline')
        setInlineEnabled(stored('birdsql-ai-inline') !== 'false');
      if (event.key === null || event.key === 'birdsql-ai-cloud-revision') {
        revision.current.cloud++;
        void refresh();
      }
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('storage', onStorage);
    const rev = revision.current;
    return () => {
      alive.current = false;
      disposed = true;
      rev.refresh++;
      stop?.();
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('storage', onStorage);
    };
  }, [refresh, refreshInstalled, receiveLocal]);
  const model = status?.models.find((item) => item.id === modelId);
  const inlineProvider = useMemo<AiInlineProvider>(
    () => (choice === 'cloud' ? { kind: 'cloud' } : { kind: 'local', modelId }),
    [choice, modelId],
  );
  const inlineReady = inlineProvider.kind === 'local' ? !!model?.ready : cloudAiReady(cloud);
  let inlineUnavailable = 'Configure and enable a cloud provider in AI settings.';
  if (inlineProvider.kind === 'local') {
    inlineUnavailable = status
      ? 'Download a local model in AI settings for automatic suggestions.'
      : 'Loading local models…';
  }
  const grant = installed.status?.providers.find((item) => item.id === choice);
  const grantRevision = grant?.revision ?? -1;
  const provider = useMemo<AiProvider>(() => {
    if (choice === 'codex' || choice === 'gemini' || choice === 'claude')
      return { kind: 'installed', provider: choice, revision: grantRevision };
    return inlineProvider;
  }, [choice, grantRevision, inlineProvider]);
  let providerLabel = model?.label ?? 'Local AI';
  let ready = inlineReady;
  let unavailableReason = inlineUnavailable;
  if (choice === 'local' && status) {
    unavailableReason =
      'Download a local model in AI settings to enable chat and automatic suggestions.';
  } else if (choice === 'cloud') {
    providerLabel = cloud?.config.model || 'Cloud AI';
  } else if (choice !== 'local') {
    providerLabel = installedLabels[choice];
    ready = !!grant?.approved && grant.installed;
    unavailableReason = `Allow ${providerLabel} to share SQL and table structures.`;
    if (!grant) unavailableReason = 'Check installed assistant status in AI settings.';
    else if (!grant.installed)
      unavailableReason = `Install ${providerLabel} and sign in to its CLI, then refresh AI settings.`;
  }
  const installedAuth =
    choice === 'claude' || choice === 'codex' || choice === 'gemini'
      ? {
          installed: grant?.installed ?? false,
          approved: grant?.approved ?? false,
          authenticated: grant?.authenticated ?? null,
          authDetail: grant?.authDetail ?? null,
          binaryPath: grant?.binaryPath ?? null,
        }
      : null;
  const authWarning =
    installedAuth && installedAuth.installed && installedAuth.authenticated === false
      ? installedAuth.authDetail || `Sign in to ${providerLabel} in Terminal.`
      : null;
  const providerOptions = useMemo(() => {
    const localReady = !!model?.ready;
    const cloudReady = cloudAiReady(cloud);
    const cliOption = (id: InstalledAssistantId) => {
      const item = installed.status?.providers.find((entry) => entry.id === id);
      const label = installedLabels[id];
      if (!item) {
        return {
          id,
          label,
          category: 'installed' as const,
          ready: false,
          statusTag: 'Checking…',
          statusTone: 'off' as const,
          detail: 'Checking CLI installation',
        };
      }
      if (!item.installed) {
        return {
          id,
          label,
          category: 'installed' as const,
          ready: false,
          statusTag: 'Not found',
          statusTone: 'off' as const,
          detail: 'CLI not found on this Mac',
        };
      }
      if (item.authenticated === false) {
        return {
          id,
          label,
          category: 'installed' as const,
          ready: false,
          statusTag: 'Sign in',
          statusTone: 'warning' as const,
          detail: item.authDetail || 'Sign in from Terminal',
        };
      }
      if (!item.approved) {
        return {
          id,
          label,
          category: 'installed' as const,
          ready: false,
          statusTag: 'Allow',
          statusTone: 'warning' as const,
          detail: 'Permission required',
        };
      }
      return {
        id,
        label,
        category: 'installed' as const,
        ready: true,
        statusTag: 'Ready',
        statusTone: 'ready' as const,
        detail: item.authDetail || 'Installed CLI ready',
      };
    };
    return [
      {
        id: 'local' as const,
        label: model?.label ?? 'Local AI',
        category: 'local' as const,
        ready: localReady,
        statusTag: localReady ? 'Ready' : 'Download',
        statusTone: localReady ? ('ready' as const) : ('off' as const),
        detail: localReady ? 'On this Mac' : 'Download a local model',
      },
      cliOption('claude'),
      cliOption('codex'),
      cliOption('gemini'),
      {
        id: 'cloud' as const,
        label: cloud?.config.model.trim() || 'Cloud API',
        category: 'cloud' as const,
        ready: cloudReady,
        statusTag: cloudReady ? 'Ready' : 'Set up',
        statusTone: cloudReady ? ('ready' as const) : ('off' as const),
        detail:
          cloudReady && cloud ? new URL(cloud.config.baseUrl).origin : 'OpenAI-compatible API',
      },
    ];
  }, [model, cloud, installed.status]);
  const configureInstalled = useCallback(
    async (id: InstalledAssistantId, approved: boolean): Promise<string | null> => {
      if (!installed.status) return 'Installed assistant status is not ready yet.';
      const response = await api.configureInstalledAssistant(
        id,
        approved,
        installed.status.revision,
      );
      if (response.ok) {
        installed.receive(response.value);
        return null;
      }
      await installed.refresh();
      return response.error.message;
    },
    [installed],
  );
  let recipient = providerLabel;
  if (choice === 'cloud' && cloud && ready) recipient = new URL(cloud.config.baseUrl).origin;
  return {
    status,
    cloud,
    choice,
    provider,
    providerLabel,
    providerOptions,
    installedAuth,
    authWarning,
    recipient,
    modelId,
    ready,
    inlineEnabled,
    inlineProvider,
    inlineReady,
    inlineUnavailable,
    error,
    refresh: () => Promise.all([refresh(), installed.refresh()]),
    installed,
    configureInstalled,
    grantRevision,
    setCloud,
    unavailableReason,
    setProvider: (value: AiProviderChoice) => {
      remember('birdsql-ai-provider', value);
      setChoice(value);
    },
    setModel: (value: string) => {
      remember('birdsql-local-model', value);
      setModelId(value);
    },
    setInlineEnabled: (value: boolean) => {
      remember('birdsql-ai-inline', String(value));
      setInlineEnabled(value);
    },
  };
}
