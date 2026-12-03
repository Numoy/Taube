import { Database, LoaderCircle, RefreshCw, Save, ShieldCheck } from 'lucide-react';
import type { DataGripCredentialImportStatus, ImportedSource } from '../../shared/types';

interface ConnectionSourceNotesProps {
  selected: ImportedSource | undefined;
  warnings: string[];
  blocking: boolean;
  reviewed: boolean;
  busy: boolean;
  operationBusy: boolean;
  providerBusy: boolean;
  onReloadFromDataGrip(sourcePath: string): void;
  onCopySavedPasswords(selected: ImportedSource): void;
  onReviewedChange(value: boolean): void;
}

export function ConnectionSourceNotes({
  selected,
  warnings,
  blocking,
  reviewed,
  busy,
  operationBusy,
  providerBusy,
  onReloadFromDataGrip,
  onCopySavedPasswords,
  onReviewedChange,
}: ConnectionSourceNotesProps) {
  return (
    <>
      {selected && (selected.sourcePath || selected.sourceId) && (
        <div className="source-origin">
          <span>DataGrip source: {selected.sourcePath ?? `Copied XML · ${selected.sourceId}`}</span>
          {selected.sourcePath && (
            <button
              type="button"
              className="subtle-button"
              disabled={busy}
              onClick={() => onReloadFromDataGrip(selected.sourcePath!)}
            >
              <RefreshCw size={13} />
              Reload from DataGrip
            </button>
          )}
          {selected.sourceId && (
            <button
              type="button"
              className="subtle-button"
              disabled={operationBusy}
              onClick={() => onCopySavedPasswords(selected)}
            >
              <ShieldCheck size={13} />
              Import saved passwords from DataGrip
            </button>
          )}
        </div>
      )}
      {selected?.sourceId && (
        <p className="credential-note">
          Copies this data source’s saved database password and SSH credentials from DataGrip’s
          macOS Keychain entries into BirdSQL’s Keychain. Copied XML is matched to the original data
          source ID and connection settings. macOS may ask you to allow access.
        </p>
      )}
      {warnings.length > 0 && (
        <div className="import-warnings">
          {warnings.map((warning, index) => (
            <p key={index}>{warning.replace(/^Blocking:\s*/, '')}</p>
          ))}
          {blocking && (
            <label>
              <input
                type="checkbox"
                checked={reviewed}
                onChange={(event) => onReviewedChange(event.target.checked)}
              />
              I have adjusted this connection and handled unsupported settings separately.
            </label>
          )}
        </div>
      )}
      <p className="credential-note" role={providerBusy ? 'status' : undefined}>
        {providerBusy
          ? 'Approve or cancel the request in 1Password. BirdSQL waits up to 90 seconds.'
          : 'Apply saves credential references and stores manually entered passwords in macOS Keychain. Linked passwords are read only when connecting.'}
      </p>
    </>
  );
}

interface ConnectionFormFooterProps {
  blocking: boolean;
  reviewed: boolean;
  busy: boolean;
  connecting: boolean;
  operationBusy: boolean;
  providerBusy: boolean;
  urlPending: boolean;
  pendingAction: boolean;
  dirty: boolean;
  testing: boolean;
  error: string;
  propsError: string;
  notice: string;
  credentialImport: DataGripCredentialImportStatus[];
  hostKey: { host: string; port: number; fingerprint: string } | null;
  testedHostKey: { host: string; port: number; fingerprint: string } | null;
  hostVerified: boolean;
  onHostVerifiedChange(value: boolean): void;
  onTrustHostKey(): void;
  onTestConnection(): void;
  onCancel(): void;
  onApply(): void;
}

export function ConnectionFormFooter({
  blocking,
  reviewed,
  busy,
  connecting,
  operationBusy,
  providerBusy,
  urlPending,
  pendingAction,
  dirty,
  testing,
  error,
  propsError,
  notice,
  credentialImport,
  hostKey,
  testedHostKey,
  hostVerified,
  onHostVerifiedChange,
  onTrustHostKey,
  onTestConnection,
  onCancel,
  onApply,
}: ConnectionFormFooterProps) {
  return (
    <>
      {(error || propsError) && (
        <div className="connection-error" role="alert">
          {propsError || error}
        </div>
      )}
      {notice && (
        <p className="manager-notice" role="status">
          {notice}
        </p>
      )}
      {credentialImport.length > 0 && (
        <div className="manager-notice" role="status" aria-label="Saved password import results">
          {credentialImport.map((result) => (
            <div key={result.profileId}>
              <strong>{result.name}</strong>
              <p>
                {[
                  result.databasePassword && 'database password',
                  result.sshPassword && 'SSH password',
                  result.sshPassphrase && 'SSH key passphrase',
                ].filter(Boolean).length
                  ? `Copied: ${[result.databasePassword && 'database password', result.sshPassword && 'SSH password', result.sshPassphrase && 'SSH key passphrase'].filter(Boolean).join(', ')}.`
                  : 'No saved passwords were copied.'}
              </p>
              {result.warnings.map((warning, index) => (
                <p key={index}>{warning}</p>
              ))}
            </div>
          ))}
        </div>
      )}
      {hostKey && (
        <div className="ssh-host-verification" role="region" aria-label="SSH host verification">
          <h4>Verify the SSH server key</h4>
          <p>
            {hostKey.host}:{hostKey.port}
          </p>
          <code>{hostKey.fingerprint}</code>
          <label>
            <input
              type="checkbox"
              checked={hostVerified}
              onChange={(event) => onHostVerifiedChange(event.target.checked)}
            />
            I verified this fingerprint with the server administrator.
          </label>
          <button
            type="button"
            className="primary-button"
            disabled={!hostVerified || busy || connecting}
            onClick={onTrustHostKey}
          >
            <ShieldCheck size={14} />
            {testedHostKey ? 'Trust fingerprint and test' : 'Trust fingerprint and connect'}
          </button>
        </div>
      )}
      <div className="dialog-actions">
        <button
          type="button"
          className="subtle-button connection-test"
          disabled={operationBusy || urlPending || pendingAction || (blocking && !reviewed)}
          onClick={onTestConnection}
        >
          {testing ? <LoaderCircle className="spin" size={14} /> : <ShieldCheck size={14} />}
          {testing ? 'Testing…' : 'Test Connection'}
        </button>
        <button type="button" className="subtle-button" disabled={operationBusy} onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="subtle-button"
          disabled={busy || connecting || urlPending || !dirty || pendingAction}
          onClick={onApply}
        >
          <Save size={14} />
          Apply
        </button>
        <button
          type="submit"
          className="primary-button"
          disabled={busy || connecting || urlPending || pendingAction || (blocking && !reviewed)}
        >
          {busy || connecting ? (
            <LoaderCircle className="spin" size={14} />
          ) : (
            <Database size={14} />
          )}
          {connecting
            ? 'Connecting…'
            : providerBusy
              ? 'Authorizing…'
              : busy && !testing
                ? 'Applying…'
                : 'Connect'}
        </button>
      </div>
    </>
  );
}

interface ConnectionPendingDialogProps {
  name: string;
  notice: string;
  error: string;
  propsError: string;
  operationBusy: boolean;
  onCancel(): void;
  onDiscard(): void;
  onConfirm(): void;
}

export function ConnectionPendingDialog({
  name,
  notice,
  error,
  propsError,
  operationBusy,
  onCancel,
  onDiscard,
  onConfirm,
}: ConnectionPendingDialogProps) {
  const removing = notice === 'Remove this saved data source?';
  return (
    <div
      className="connection-pending"
      role="alertdialog"
      aria-label={removing ? 'Remove data source' : 'Unsaved data source changes'}
    >
      <p>{removing ? `Remove ${name}?` : `Apply changes to ${name} before continuing?`}</p>
      {(propsError || error) && (
        <div className="connection-error" role="alert">
          {propsError || error}
        </div>
      )}
      <div className="dialog-actions">
        <button autoFocus className="subtle-button" disabled={operationBusy} onClick={onCancel}>
          Cancel
        </button>
        {!removing && (
          <button className="subtle-button" disabled={operationBusy} onClick={onDiscard}>
            Discard
          </button>
        )}
        <button className="primary-button" disabled={operationBusy} onClick={onConfirm}>
          {removing ? 'Remove' : 'Apply changes'}
        </button>
      </div>
    </div>
  );
}
