import { useEffect, useRef, useState } from 'react';
import { Download, LoaderCircle, X } from 'lucide-react';
import type { AiCloudConfig, AiCloudStatus, AiProviderChoice } from '../../shared/ai';
import { api } from '../api';
import { InstalledAssistantSettings } from './InstalledAssistantSettings';
import type { useAiWorkspace } from './useAiWorkspace';
import { useDialogFocus } from '../components/useDialogFocus';
import './ai-settings.css';

const defaultCloud: AiCloudConfig = {
  enabled: false,
  baseUrl: '',
  model: '',
  inlineModel: '',
  approvedForSqlSchema: false,
  secretSource: null,
};

const shortTabLabels: Record<AiProviderChoice, string> = {
  local: 'Local',
  claude: 'Claude Code',
  codex: 'OpenAI Codex',
  gemini: 'Antigravity',
  cloud: 'Cloud API',
};

const cloudPresets = [
  { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4.1' },
  {
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'anthropic/claude-sonnet-4',
  },
  { label: 'Local Ollama', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5-coder:14b' },
];

export function AiSettings({
  ai,
  onClose,
}: {
  ai: ReturnType<typeof useAiWorkspace>;
  onClose(): void;
}) {
  const dialog = useDialogFocus<HTMLDivElement>(true, {
    onEscape: () => {
      if (!busy) onClose();
    },
  });
  const [config, setConfig] = useState(() => ai.cloud?.config ?? defaultCloud);
  const [draftRevision, setDraftRevision] = useState(() => ai.cloud?.revision ?? null);
  const [key, setKey] = useState<string | null>(null);
  const [auth, setAuth] = useState<'session' | 'environment' | 'onepassword'>(
    config.secretSource?.provider === 'environment' ||
      config.secretSource?.provider === 'onepassword'
      ? config.secretSource.provider
      : 'session',
  );
  const [reference, setReference] = useState(
    config.secretSource?.provider === 'environment'
      ? config.secretSource.variable
      : config.secretSource?.provider === 'onepassword'
        ? config.secretSource.reference
        : '',
  );
  const [account, setAccount] = useState(
    config.secretSource?.provider === 'onepassword' ? (config.secretSource.account ?? '') : '',
  );
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef<string | null>(null);
  const saving = useRef(false);
  const alive = useRef(true);
  const dirty = useRef(false);
  const [canceling, setCanceling] = useState(false);
  const model = ai.status?.models.find((item) => item.id === ai.modelId);
  const installedChoice = ai.choice !== 'local' && ai.choice !== 'cloud';
  const savedKey = ai.cloud?.sessionKeyPresent && ai.cloud.config.baseUrl === config.baseUrl;
  const staleDraft = dirty.current && !!ai.cloud && ai.cloud.revision !== draftRevision;
  const changed = () => {
    dirty.current = true;
    setSaved(false);
  };
  const update = (change: Partial<AiCloudConfig>) => {
    setConfig((value) => ({ ...value, ...change }));
    changed();
  };
  function loadCloudDraft(status: AiCloudStatus) {
    const source = status.config.secretSource;
    setConfig(status.config);
    setDraftRevision(status.revision);
    setKey(null);
    setAuth(
      source?.provider === 'environment' || source?.provider === 'onepassword'
        ? source.provider
        : 'session',
    );
    setReference(
      source?.provider === 'environment'
        ? source.variable
        : source?.provider === 'onepassword'
          ? source.reference
          : '',
    );
    setAccount(source?.provider === 'onepassword' ? source.account : '');
    dirty.current = false;
  }
  function resetCredentialInputs(provider: typeof auth) {
    setAuth(provider);
    setReference('');
    setAccount('');
    setKey('');
  }
  useEffect(() => {
    if (ai.cloud && !dirty.current && !saving.current) loadCloudDraft(ai.cloud);
  }, [ai.cloud]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (pending.current) void api.cancelAssistant(pending.current);
    };
  }, []);
  async function download() {
    if (!model || busy || pending.current || saving.current) return;
    const id = crypto.randomUUID();
    pending.current = id;
    setBusy(true);
    setError('');
    try {
      const result = await api.downloadAssistantModel(id, model.id);
      if (!alive.current || pending.current !== id) return;
      if (!result.ok) setError(result.error.message);
      await ai.refresh();
    } catch (failure) {
      if (alive.current && pending.current === id)
        setError(failure instanceof Error ? failure.message : 'The model download failed.');
    } finally {
      if (pending.current === id) {
        pending.current = null;
        if (alive.current) {
          setBusy(false);
          setCanceling(false);
        }
      }
    }
  }
  async function saveCloud() {
    if (busy || pending.current || saving.current || draftRevision === null || staleDraft) return;
    saving.current = true;
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const secretSource =
        auth === 'environment'
          ? { provider: 'environment' as const, variable: reference.trim() }
          : auth === 'onepassword'
            ? {
                provider: 'onepassword' as const,
                reference: reference.trim(),
                account: account.trim(),
              }
            : null;
      const result = await api.configureAiCloud(
        {
          ...config,
          baseUrl: config.baseUrl.trim(),
          model: config.model.trim(),
          inlineModel: config.inlineModel.trim(),
          secretSource,
        },
        auth === 'session' ? key : null,
        draftRevision,
      );
      if (!alive.current) return;
      if (!result.ok) {
        setError(result.error.message);
        await ai.refresh();
        return;
      }
      loadCloudDraft(result.value);
      ai.setCloud(result.value);
      setSaved(true);
    } catch (failure) {
      if (alive.current)
        setError(
          failure instanceof Error ? failure.message : 'Could not save AI provider settings.',
        );
    } finally {
      saving.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function configureInstalled(approved: boolean) {
    if (busy || saving.current || ai.choice === 'local' || ai.choice === 'cloud') return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      const failure = await ai.configureInstalled(ai.choice, approved);
      if (alive.current && failure) setError(failure);
    } catch (failure) {
      if (alive.current)
        setError(failure instanceof Error ? failure.message : 'Could not update assistant access.');
    } finally {
      saving.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function cancelDownload() {
    const id = pending.current;
    if (!id || canceling) return;
    setCanceling(true);
    const reply = await api.cancelAssistant(id);
    if (alive.current && pending.current === id && !reply.ok) {
      setCanceling(false);
      setError(reply.error.message);
    }
  }
  return (
    <div className="modal-backdrop">
      <div
        ref={dialog}
        tabIndex={-1}
        className="ai-settings"
        role="dialog"
        aria-modal="true"
        aria-label="AI settings"
      >
        <header>
          <div>
            <h2>AI settings</h2>
            <p>Choose a provider for SQL chat and configure automatic typing suggestions.</p>
          </div>
          <button
            className="icon-button"
            aria-label="Close AI settings"
            disabled={busy}
            onClick={onClose}
          >
            <X size={17} />
          </button>
        </header>
        <div className="ai-settings-body">
          <div className="ai-provider-tabs" role="tablist" aria-label="AI provider">
            {ai.providerOptions.map((option, index) => {
              const selected = ai.choice === option.id;
              return (
                <button
                  key={option.id}
                  id={`ai-provider-tab-${option.id}`}
                  type="button"
                  role="tab"
                  tabIndex={selected ? 0 : -1}
                  aria-selected={selected}
                  aria-controls={`ai-provider-panel-${option.id}`}
                  disabled={busy}
                  className={`ai-provider-tab ${selected ? 'selected' : ''}`}
                  onClick={() => {
                    ai.setProvider(option.id);
                    setError('');
                    setSaved(false);
                  }}
                  onKeyDown={(event) => {
                    if (busy) return;
                    const count = ai.providerOptions.length;
                    const nextIndex =
                      event.key === 'ArrowRight' || event.key === 'ArrowDown'
                        ? (index + 1) % count
                        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
                          ? (index - 1 + count) % count
                          : event.key === 'Home'
                            ? 0
                            : event.key === 'End'
                              ? count - 1
                              : -1;
                    if (nextIndex < 0) return;
                    event.preventDefault();
                    const next = ai.providerOptions[nextIndex];
                    if (!next) return;
                    ai.setProvider(next.id);
                    setError('');
                    setSaved(false);
                    const tabs =
                      event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                        '[role="tab"]',
                      );
                    tabs?.[nextIndex]?.focus();
                  }}
                >
                  <span className="ai-provider-tab-top">
                    <i className={`ai-tab-dot ${option.statusTone}`} aria-hidden="true" />
                    <strong>{shortTabLabels[option.id]}</strong>
                  </span>
                  <small className={option.statusTone}>{option.statusTag}</small>
                </button>
              );
            })}
          </div>

          <div
            id={`ai-provider-panel-${ai.choice}`}
            className="ai-provider-card"
            role="tabpanel"
            aria-labelledby={`ai-provider-tab-${ai.choice}`}
          >
            {ai.choice === 'local' ? (
              <>
                <h3>Local model</h3>
                <p>
                  SQL and schema stay on this Mac. The first request loads the model; subsequent
                  requests reuse it.
                </p>
                <label className="form-field">
                  Model
                  <select
                    aria-label="AI local model"
                    value={ai.modelId}
                    disabled={busy || !ai.status}
                    onChange={(event) => ai.setModel(event.target.value)}
                  >
                    {!ai.status && <option value="">Loading models…</option>}
                    {ai.status?.models.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                        {item.ready ? ' · Downloaded' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                {model && (
                  <div className="ai-model-status">
                    <span>
                      {model.ready
                        ? 'Ready for chat and automatic completion'
                        : model.phase === 'downloading' || model.phase === 'verifying'
                          ? `${model.phase === 'verifying' ? 'Verifying' : 'Downloading'} · ${(model.downloaded / 1e9).toFixed(1)} / ${(model.bytes / 1e9).toFixed(1)} GB`
                          : `${(model.bytes / 1e9).toFixed(1)} GB download · ${model.memoryGB} GB memory recommended`}
                    </span>
                    {!model.ready && (
                      <button
                        className="primary-button"
                        disabled={busy || !!ai.status?.busy}
                        onClick={() => void download()}
                      >
                        {busy ? (
                          <LoaderCircle size={14} className="spin" />
                        ) : (
                          <Download size={14} />
                        )}
                        Download model
                      </button>
                    )}
                    {pending.current && (
                      <button
                        className="subtle-button"
                        disabled={canceling}
                        onClick={() => void cancelDownload()}
                      >
                        {canceling ? 'Canceling…' : 'Cancel download'}
                      </button>
                    )}
                  </div>
                )}
              </>
            ) : ai.choice === 'cloud' ? (
              <>
                <div className="ai-cloud-header">
                  <div>
                    <h3>Compatible cloud provider</h3>
                    <p>OpenAI-compatible Chat Completions API.</p>
                  </div>
                  <div className="ai-cloud-presets" role="group" aria-label="Endpoint presets">
                    {cloudPresets.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        className="subtle-button"
                        disabled={busy}
                        onClick={() => {
                          update({
                            baseUrl: preset.baseUrl,
                            model: config.model || preset.model,
                            approvedForSqlSchema: false,
                            secretSource: null,
                          });
                          resetCredentialInputs('session');
                        }}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
                <label className="form-field">
                  Base URL
                  <input
                    aria-label="AI base URL"
                    placeholder="https://api.example.com/v1"
                    value={config.baseUrl}
                    disabled={busy}
                    onChange={(event) => {
                      update({
                        baseUrl: event.target.value,
                        approvedForSqlSchema: false,
                        secretSource: null,
                      });
                      resetCredentialInputs('session');
                    }}
                  />
                </label>
                <div className="ai-settings-models">
                  <label className="form-field">
                    Chat model
                    <input
                      aria-label="AI chat model"
                      value={config.model}
                      disabled={busy}
                      onChange={(event) => update({ model: event.target.value })}
                    />
                  </label>
                  <label className="form-field">
                    Completion model (optional)
                    <input
                      aria-label="AI completion model"
                      placeholder="Same as chat"
                      value={config.inlineModel}
                      disabled={busy}
                      onChange={(event) => update({ inlineModel: event.target.value })}
                    />
                  </label>
                </div>
                <label className="form-field">
                  API key source
                  <select
                    aria-label="AI key source"
                    value={auth}
                    disabled={busy}
                    onChange={(event) => {
                      resetCredentialInputs(event.target.value as typeof auth);
                      changed();
                    }}
                  >
                    <option value="session">For this app session</option>
                    <option value="environment">Environment variable</option>
                    <option value="onepassword">1Password reference</option>
                  </select>
                </label>
                {auth === 'session' ? (
                  <>
                    <label className="form-field">
                      API key
                      <input
                        aria-label="AI API key"
                        type="password"
                        autoComplete="off"
                        spellCheck={false}
                        value={key ?? ''}
                        disabled={busy}
                        placeholder={
                          savedKey && key === null
                            ? 'Key is set for this session'
                            : 'Enter locally here'
                        }
                        onChange={(event) => {
                          setKey(event.target.value);
                          changed();
                        }}
                      />
                    </label>
                    {savedKey && key !== '' && (
                      <button
                        className="subtle-button"
                        disabled={busy}
                        onClick={() => {
                          setKey('');
                          changed();
                        }}
                      >
                        Clear session key
                      </button>
                    )}
                    <p>
                      {savedKey && key === ''
                        ? 'Saving will remove the session key from this endpoint.'
                        : 'Optional session key stays in memory until Taube quits. Use a reference to persist after restart.'}
                    </p>
                  </>
                ) : (
                  <>
                    <label className="form-field">
                      {auth === 'environment' ? 'Variable name' : 'Secret reference'}
                      <input
                        aria-label="AI secret reference"
                        placeholder={
                          auth === 'environment' ? 'TAUBE_AI_API_KEY' : 'op://vault/item/field'
                        }
                        value={reference}
                        disabled={busy}
                        onChange={(event) => {
                          setReference(event.target.value);
                          changed();
                        }}
                      />
                    </label>
                    {auth === 'onepassword' && (
                      <label className="form-field">
                        1Password account (optional)
                        <input
                          aria-label="AI 1Password account"
                          value={account}
                          disabled={busy}
                          onChange={(event) => {
                            setAccount(event.target.value);
                            changed();
                          }}
                        />
                      </label>
                    )}
                    <p>
                      Only the reference is saved. Taube resolves its value locally when needed.
                    </p>
                  </>
                )}
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={config.approvedForSqlSchema}
                    disabled={busy}
                    aria-describedby="ai-cloud-schema-scope"
                    onChange={(event) => update({ approvedForSqlSchema: event.target.checked })}
                  />
                  Allow sending SQL, chat messages and database catalog metadata to this endpoint
                </label>
                <p id="ai-cloud-schema-scope">
                  Sends SQL draft, table structures (DDL, keys, comments, enums), and attached
                  errors or plans. Excludes row values and database credentials.
                </p>
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={config.enabled}
                    disabled={busy}
                    onChange={(event) => update({ enabled: event.target.checked })}
                  />
                  Enable this cloud provider
                </label>
                <div className="ai-cloud-save-row">
                  <button
                    className="primary-button"
                    disabled={busy || draftRevision === null || staleDraft}
                    onClick={() => void saveCloud()}
                  >
                    {busy ? 'Saving…' : 'Save cloud settings'}
                  </button>
                  {saved && (
                    <span className="ai-settings-saved" role="status">
                      Settings saved
                    </span>
                  )}
                </div>
                {staleDraft && ai.cloud && (
                  <div>
                    <p>
                      Saved cloud settings changed. You can review your draft before discarding it.
                    </p>
                    <button
                      className="subtle-button"
                      disabled={busy}
                      onClick={() => {
                        if (ai.cloud) loadCloudDraft(ai.cloud);
                        setError('');
                        setSaved(false);
                      }}
                    >
                      Discard draft and reload settings
                    </button>
                  </div>
                )}
              </>
            ) : (
              <>
                <InstalledAssistantSettings
                  provider={ai.choice}
                  status={ai.installed.status}
                  busy={busy}
                  onConfigure={(approved) => void configureInstalled(approved)}
                />
                {ai.installed.error && (
                  <p className="connection-error" role="alert">
                    {ai.installed.error}
                  </p>
                )}
              </>
            )}
          </div>

          <div className="ai-inline-card">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={ai.inlineEnabled}
                onChange={(event) => ai.setInlineEnabled(event.target.checked)}
              />
              Suggest SQL automatically while typing
            </label>
            <p>
              {installedChoice
                ? model?.ready
                  ? `Suggestions use ${model.label} on this Mac.`
                  : 'Suggestions stay on this Mac. Choose Local above to download a model.'
                : 'Suggestions use the current SQL and relevant cached schema.'}{' '}
              Tab accepts · Escape dismisses.
            </p>
          </div>

          <details>
            <summary>How suggestions are checked</summary>
            <p>
              Inline suggestions use cached schema and are not checked against PostgreSQL. Chat and
              Build Query show when PostgreSQL has checked a proposal’s syntax and references. These
              checks do not verify joins, comparisons or whether the SQL answers your question.
              Applying a suggestion edits the SQL; only Run executes it.
            </p>
          </details>
          {(error || ai.error) && (
            <p className="connection-error" role="alert">
              {error || ai.error}
            </p>
          )}
        </div>
        <footer className="dialog-actions">
          <button className="subtle-button" disabled={busy} onClick={() => void ai.refresh()}>
            Refresh status
          </button>
          <button className="primary-button" disabled={busy} onClick={onClose}>
            Done
          </button>
        </footer>
      </div>
    </div>
  );
}
