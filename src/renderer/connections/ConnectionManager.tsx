import { X } from 'lucide-react';
import { api } from '../api';
import { ConnectionQuickStart } from './ConnectionQuickStart';
import { detectConnectionProvider } from './connectionProviders';
import { ConnectionManagerSidebar } from './ConnectionManagerSidebar';
import { ConnectionGeneralTab } from './ConnectionGeneralTab';
import { ConnectionSshTab } from './ConnectionSshTab';
import { ConnectionImportTab } from './ConnectionImportTab';
import {
  ConnectionFormFooter,
  ConnectionPendingDialog,
  ConnectionSourceNotes,
} from './ConnectionFormFooter';
import {
  useConnectionManagerState,
  type ConnectionManagerProps,
} from './useConnectionManagerState';

export function ConnectionManager(props: ConnectionManagerProps) {
  const {
    providerStatus,
    config,
    selectedId,
    tab,
    setTab,
    xml,
    setXml,
    candidates,
    preview,
    includePasswords,
    setIncludePasswords,
    credentialImport,
    checked,
    setChecked,
    busy,
    providerBusy,
    urlPending,
    setUrlPending,
    error,
    setError,
    notice,
    setNotice,
    reviewed,
    setReviewed,
    hostVerified,
    setHostVerified,
    pendingAction,
    setPendingAction,
    filter,
    setFilter,
    testing,
    testedHostKey,
    dialog,
    hostInput,
    operationBusy,
    dirty,
    visibleProfiles,
    ssh,
    hostKey,
    selected,
    warnings,
    blocking,
    changeConfig,
    requestAction,
    requestClose,
    updateSsh,
    passwordManagerBusy,
    updateSecret,
    choose,
    startNew,
    testConnection,
    save,
    readImport,
    detect,
    confirmImport,
    copySavedPasswords,
    duplicateSelected,
    requestRemoveSelected,
    trustHostKey,
  } = useConnectionManagerState(props);

  const routeLabel = ssh.enabled
    ? `SSH via ${ssh.host || 'unconfigured host'}`
    : selected?.sshImportState === 'unresolved'
      ? 'Review imported SSH settings'
      : 'Direct connection';
  const quickConnect = (
    <ConnectionQuickStart
      key={selectedId ?? 'new'}
      onEnterDetails={!selectedId ? () => hostInput.current?.focus() : undefined}
      provider={detectConnectionProvider(config.host)}
      initiallyExpanded={!selectedId}
      ssh={config.ssh}
      disabled={operationBusy || !!pendingAction}
      onPendingChange={setUrlPending}
      onUse={(next, needsPassword) => {
        const credentialSources = {
          sshPassword: config.credentialSources?.sshPassword,
          sshPassphrase: config.credentialSources?.sshPassphrase,
        };
        changeConfig({
          ...next,
          environment: config.environment,
          readOnly: config.readOnly,
          mcpAccess: config.mcpAccess,
          ssh: config.ssh,
          credentialSources: Object.values(credentialSources).some(Boolean)
            ? credentialSources
            : null,
        });
        setNotice(
          needsPassword
            ? 'Connection details filled. Enter the database password below, or choose 1Password.'
            : 'Connection details filled. Review the settings, then connect.',
        );
        requestAnimationFrame(() =>
          dialog.current
            ?.querySelector<HTMLInputElement>(
              needsPassword ? 'input[aria-label="Password"]' : 'input[placeholder="My database"]',
            )
            ?.focus(),
        );
      }}
    />
  );

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <section
        ref={dialog}
        tabIndex={-1}
        className="data-sources-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="connection-title"
      >
        <header className="manager-heading" inert={!!pendingAction}>
          <div>
            <h2 id="connection-title">Data Sources</h2>
          </div>
          <button
            className="icon-button"
            aria-label="Close connection dialog"
            disabled={props.connecting || busy}
            onClick={requestClose}
          >
            <X size={17} />
          </button>
        </header>
        <div className="manager-body" inert={!!pendingAction}>
          <ConnectionManagerSidebar
            profiles={props.profiles}
            visibleProfiles={visibleProfiles}
            selectedId={selectedId}
            filter={filter}
            busy={busy}
            connecting={props.connecting}
            operationBusy={operationBusy}
            onFilterChange={setFilter}
            onAdd={() => requestAction(startNew)}
            onOpenImport={() => requestAction(() => setTab('import'))}
            onDuplicate={duplicateSelected}
            onRemove={requestRemoveSelected}
            onSelect={(profile) => requestAction(() => void choose(profile))}
          />
          <div className="manager-properties">
            <nav className="manager-tabs" aria-label="Data source settings">
              <button
                disabled={operationBusy || !!pendingAction}
                aria-pressed={tab === 'general'}
                className={tab === 'general' ? 'active' : ''}
                onClick={() => setTab('general')}
              >
                General
              </button>
              <button
                disabled={operationBusy || !!pendingAction}
                aria-pressed={tab === 'ssh'}
                className={tab === 'ssh' ? 'active' : ''}
                onClick={() => setTab('ssh')}
              >
                SSH/SSL
              </button>
              <button
                disabled={operationBusy || !!pendingAction}
                aria-pressed={tab === 'import'}
                className={tab === 'import' ? 'active' : ''}
                onClick={() => requestAction(() => setTab('import'))}
              >
                Import DataGrip
              </button>
            </nav>
            {tab !== 'import' ? (
              <form
                className="manager-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!pendingAction) void save(true);
                }}
              >
                <fieldset className="connection-fields" disabled={operationBusy || !!pendingAction}>
                  {tab === 'general' ? (
                    <ConnectionGeneralTab
                      config={config}
                      selectedId={selectedId}
                      selected={selected}
                      routeLabel={routeLabel}
                      hostInputRef={hostInput}
                      quickConnect={quickConnect}
                      onChangeConfig={changeConfig}
                      onOpenSshTab={() => setTab('ssh')}
                      onUpdateSecret={updateSecret}
                      onPasswordManagerBusy={passwordManagerBusy}
                    />
                  ) : (
                    <ConnectionSshTab
                      config={config}
                      ssh={ssh}
                      busy={busy}
                      connecting={props.connecting}
                      providerStatus={providerStatus}
                      onChangeConfig={changeConfig}
                      onUpdateSsh={updateSsh}
                      onUpdateSecret={updateSecret}
                      onPasswordManagerBusy={passwordManagerBusy}
                      onError={setError}
                    />
                  )}
                  <ConnectionSourceNotes
                    selected={selected}
                    warnings={warnings}
                    blocking={blocking}
                    reviewed={reviewed}
                    busy={busy}
                    operationBusy={operationBusy}
                    providerBusy={providerBusy}
                    onReloadFromDataGrip={(sourcePath) =>
                      requestAction(() => {
                        void readImport(() => api.importDataGripFile(sourcePath));
                      })
                    }
                    onCopySavedPasswords={(profile) =>
                      requestAction(() => {
                        void copySavedPasswords(profile);
                      })
                    }
                    onReviewedChange={setReviewed}
                  />
                </fieldset>
                <ConnectionFormFooter
                  blocking={blocking}
                  reviewed={reviewed}
                  busy={busy}
                  connecting={props.connecting}
                  operationBusy={operationBusy}
                  providerBusy={providerBusy}
                  urlPending={urlPending}
                  pendingAction={!!pendingAction}
                  dirty={dirty}
                  testing={testing}
                  error={error}
                  propsError={props.error}
                  notice={notice}
                  credentialImport={credentialImport}
                  hostKey={hostKey}
                  testedHostKey={testedHostKey}
                  hostVerified={hostVerified}
                  onHostVerifiedChange={setHostVerified}
                  onTrustHostKey={trustHostKey}
                  onTestConnection={() => void testConnection()}
                  onCancel={requestClose}
                  onApply={() => void save()}
                />
              </form>
            ) : (
              <ConnectionImportTab
                busy={busy}
                candidates={candidates}
                xml={xml}
                preview={preview}
                checked={checked}
                includePasswords={includePasswords}
                error={error}
                notice={notice}
                onDetect={() => void detect()}
                onReadImport={(operation) => void readImport(operation)}
                onXmlChange={setXml}
                onToggleSource={(id, nextChecked) =>
                  setChecked((previous) => {
                    const next = new Set(previous);
                    if (nextChecked) next.add(id);
                    else next.delete(id);
                    return next;
                  })
                }
                onIncludePasswordsChange={setIncludePasswords}
                onConfirmImport={() => void confirmImport()}
              />
            )}
          </div>
        </div>
        {pendingAction && (
          <ConnectionPendingDialog
            name={config.name || config.database}
            notice={notice}
            error={error}
            propsError={props.error}
            operationBusy={operationBusy}
            onCancel={() => {
              setPendingAction(null);
              setNotice('');
            }}
            onDiscard={() => {
              const action = pendingAction;
              setPendingAction(null);
              action();
            }}
            onConfirm={() => {
              const action = pendingAction;
              if (notice === 'Remove this saved data source?') {
                setPendingAction(null);
                action();
              } else
                void save().then((ok) => {
                  if (ok) {
                    setPendingAction(null);
                    action();
                  }
                });
            }}
          />
        )}
      </section>
    </div>
  );
}
