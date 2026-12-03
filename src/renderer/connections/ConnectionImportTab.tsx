import { Download, FileInput, FolderOpen, LoaderCircle, Search } from 'lucide-react';
import { api } from '../api';
import type { ConfigurationCandidate, ImportResult } from '../../shared/types';

interface ConnectionImportTabProps {
  busy: boolean;
  candidates: ConfigurationCandidate[];
  xml: string;
  preview: ImportResult | null;
  checked: Set<string>;
  includePasswords: boolean;
  error: string;
  notice: string;
  onDetect(): void;
  onReadImport(operation: () => ReturnType<typeof api.importDataGripFile>): void;
  onXmlChange(value: string): void;
  onToggleSource(id: string, nextChecked: boolean): void;
  onIncludePasswordsChange(value: boolean): void;
  onConfirmImport(): void;
}

export function ConnectionImportTab({
  busy,
  candidates,
  xml,
  preview,
  checked,
  includePasswords,
  error,
  notice,
  onDetect,
  onReadImport,
  onXmlChange,
  onToggleSource,
  onIncludePasswordsChange,
  onConfirmImport,
}: ConnectionImportTabProps) {
  return (
    <div className="import-panel">
      <h3>Reuse your DataGrip connections</h3>
      <p>
        Import PostgreSQL data sources from a project, an exported settings archive, or copied XML.
      </p>
      <div className="import-methods">
        <button className="subtle-button" disabled={busy} onClick={onDetect}>
          <Search size={15} />
          Find DataGrip configurations
        </button>
        <button
          className="subtle-button"
          disabled={busy}
          onClick={() => onReadImport(() => api.importDataGripFile())}
        >
          <FolderOpen size={15} />
          Choose XML or ZIP…
        </button>
      </div>
      {candidates.length > 0 && (
        <div className="configuration-candidates">
          {candidates.map((candidate) => (
            <button
              key={candidate.path}
              disabled={busy}
              onClick={() => onReadImport(() => api.importDataGripFile(candidate.path))}
            >
              <FileInput size={16} />
              <span>
                <strong>{candidate.label}</strong>
                <small>{candidate.path}</small>
              </span>
              <em>{candidate.count} sources</em>
            </button>
          ))}
        </div>
      )}
      <label className="form-field">
        Paste DataGrip XML
        <textarea
          aria-label="DataGrip XML"
          spellCheck={false}
          placeholder="DataGrip → Copy/Paste → Copy Data Source"
          value={xml}
          onChange={(event) => onXmlChange(event.target.value)}
        />
      </label>
      <button
        className="subtle-button"
        disabled={busy || !xml.trim()}
        onClick={() => onReadImport(() => api.importDataGripXml(xml))}
      >
        <FileInput size={14} />
        Preview copied XML
      </button>
      {preview && (
        <div className="import-preview">
          <h4>Choose data sources to import</h4>
          {preview.sources.map((source) => (
            <label key={source.id}>
              <input
                type="checkbox"
                checked={checked.has(source.id)}
                onChange={(event) => onToggleSource(source.id, event.target.checked)}
              />
              <span>
                <strong>{source.config.name}</strong>
                <small>
                  {source.config.user || 'User required'}@{source.config.host}:{source.config.port}/
                  {source.config.database}
                </small>
                {source.warnings.length > 0 && (
                  <small className="import-review-label">
                    Review {source.warnings.length} setting
                    {source.warnings.length === 1 ? '' : 's'} before connecting
                  </small>
                )}
              </span>
            </label>
          ))}
          <label>
            <input
              type="checkbox"
              checked={includePasswords}
              disabled={busy}
              onChange={(event) => onIncludePasswordsChange(event.target.checked)}
            />
            Include saved passwords from DataGrip
          </label>
          <p className="credential-note">
            Copies only the selected sources’ database and SSH credentials from DataGrip’s macOS
            Keychain entries into BirdSQL’s Keychain. macOS may ask you to allow access. Exported
            settings may require the original DataGrip installation.
          </p>
          {preview.warnings.map((warning, index) => (
            <p className="import-warning" key={index}>
              {warning}
            </p>
          ))}
          <button
            className="primary-button"
            disabled={busy || checked.size === 0}
            onClick={onConfirmImport}
          >
            <Download size={14} />
            Import selected ({checked.size})
          </button>
        </div>
      )}
      {busy && (
        <div className="manager-progress">
          <LoaderCircle size={15} className="spin" />
          Reading configuration…
        </div>
      )}
      {error && (
        <div className="connection-error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <p className="manager-notice" role="status">
          {notice}
        </p>
      )}
    </div>
  );
}
