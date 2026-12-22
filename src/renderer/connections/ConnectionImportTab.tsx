import { useState } from 'react';
import { Database, Download, FileInput, FolderOpen, LoaderCircle, Search } from 'lucide-react';
import { api } from '../api';
import type {
  ConfigurationCandidate,
  ExternalClientFormat,
  ImportResult,
  LocalPostgresDiscovery,
} from '../../shared/types';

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

const EXTERNAL_FORMATS: { id: ExternalClientFormat; label: string; placeholder: string }[] = [
  { id: 'tableplus', label: 'TablePlus (Connections.plist)', placeholder: '<plist>…</plist>' },
  {
    id: 'dbeaver',
    label: 'DBeaver (data-sources.json)',
    placeholder: '{"connections": { … }}',
  },
  { id: 'pgadmin', label: 'pgAdmin (servers.json)', placeholder: '{"Servers": { … }}' },
  {
    id: 'pgpass',
    label: '.pgpass',
    placeholder: 'hostname:port:database:username:password',
  },
  {
    id: 'pgservice',
    label: 'pg_service.conf',
    placeholder: '[analytics]\nhost=localhost\nport=5432\ndbname=app\nuser=postgres',
  },
];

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
  const [localInstances, setLocalInstances] = useState<LocalPostgresDiscovery[] | null>(null);
  const [scanningLocal, setScanningLocal] = useState(false);
  const [clientFormat, setClientFormat] = useState<ExternalClientFormat>('tableplus');
  const [clientText, setClientText] = useState('');

  async function scanLocalPostgres() {
    setScanningLocal(true);
    const reply = await api.discoverLocalPostgres();
    setScanningLocal(false);
    if (reply.ok) setLocalInstances(reply.value);
  }

  function previewLocalInstance(instance: LocalPostgresDiscovery) {
    const id = `local-discovery:${instance.source}:${instance.host}:${instance.port}:${instance.database}`;
    onReadImport(async () => ({
      ok: true,
      value: {
        sources: [
          {
            id,
            config: {
              name: instance.label,
              host: instance.host,
              port: instance.port,
              database: instance.database,
              user: instance.user,
              password: '',
              tls:
                instance.host.startsWith('/') || instance.host === 'localhost'
                  ? 'disable'
                  : 'prefer',
            },
            sourcePath: null,
            sourceId: null,
            warnings: [],
            requiresPassword: true,
          },
        ],
        warnings: [],
      },
    }));
  }

  const activeFormat = EXTERNAL_FORMATS.find((item) => item.id === clientFormat)!;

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

      <details className="advanced-connection" aria-label="Local PostgreSQL discovery">
        <summary>Local PostgreSQL discovery (Postgres.app, Homebrew, sockets, ~/.pgpass)</summary>
        <div className="import-methods">
          <button
            type="button"
            className="subtle-button"
            disabled={busy || scanningLocal}
            onClick={() => void scanLocalPostgres()}
          >
            <Database size={14} />
            {scanningLocal ? 'Scanning…' : 'Scan local PostgreSQL'}
          </button>
        </div>
        {localInstances !== null &&
          (localInstances.length === 0 ? (
            <p className="credential-note">
              No local PostgreSQL sockets, Postgres.app clusters, Homebrew installations, or .pgpass
              entries were detected.
            </p>
          ) : (
            <div className="configuration-candidates" aria-label="Discovered local PostgreSQL">
              {localInstances.map((instance) => (
                <button
                  type="button"
                  key={`${instance.source}:${instance.host}:${instance.port}:${instance.database}:${instance.user}`}
                  disabled={busy}
                  onClick={() => previewLocalInstance(instance)}
                >
                  <Database size={15} />
                  <span>
                    <strong>{instance.label}</strong>
                    <small>
                      {instance.user}@{instance.host}:{instance.port}/{instance.database}
                    </small>
                  </span>
                  <em>Preview</em>
                </button>
              ))}
            </div>
          ))}
      </details>

      <details className="advanced-connection" aria-label="Other PostgreSQL clients">
        <summary>Import from TablePlus, DBeaver, pgAdmin, .pgpass, or pg_service.conf</summary>
        <label className="form-field">
          Client format
          <select
            aria-label="External client format"
            value={clientFormat}
            onChange={(event) => setClientFormat(event.target.value as ExternalClientFormat)}
          >
            {EXTERNAL_FORMATS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <div className="import-methods">
          <button
            type="button"
            className="subtle-button"
            disabled={busy}
            onClick={() => onReadImport(() => api.importClientFile(clientFormat))}
          >
            <FolderOpen size={14} />
            Choose client file…
          </button>
        </div>
        <label className="form-field">
          Or paste configuration content
          <textarea
            aria-label="External client configuration"
            rows={4}
            spellCheck={false}
            placeholder={activeFormat.placeholder}
            value={clientText}
            onChange={(event) => setClientText(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="subtle-button"
          disabled={busy || !clientText.trim()}
          onClick={() => onReadImport(() => api.importClientText(clientFormat, clientText))}
        >
          <FileInput size={14} />
          Preview client import
        </button>
      </details>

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
            Keychain entries into Taube’s Keychain. macOS may ask you to allow access. Exported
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
