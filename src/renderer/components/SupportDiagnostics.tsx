import { useEffect, useRef, useState } from 'react';
import { Download, FileText, RefreshCw, X } from 'lucide-react';
import type { SupportDiagnostics as DiagnosticReport } from '../../shared/diagnostics';
import { api } from '../api';
import { useDialogFocus } from './useDialogFocus';
import './support-diagnostics.css';

export function SupportDiagnostics({ onClose }: { onClose: () => void }) {
  const dialog = useDialogFocus<HTMLElement>(true);
  const alive = useRef(true);
  const [report, setReport] = useState<DiagnosticReport | null>(null);
  const [request, setRequest] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    let disposed = false;
    void api
      .supportDiagnostics()
      .then((response) => {
        if (disposed) return;
        setLoading(false);
        if (response.ok) setReport(response.value);
        else setError('The diagnostic report could not be loaded. Try again.');
      })
      .catch(() => {
        if (disposed) return;
        setLoading(false);
        setError('The diagnostic report could not be loaded. Try again.');
      });
    return () => {
      disposed = true;
    };
  }, [request]);
  async function save() {
    if (saving) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const response = await api.exportSupportDiagnostics();
      if (!alive.current) return;
      if (!response.ok)
        setError(
          'The diagnostic report could not be saved. Choose another destination and try again.',
        );
      else if (response.value)
        setNotice('Diagnostic report saved. Nothing was sent automatically.');
    } catch {
      if (alive.current)
        setError(
          'The diagnostic report could not be saved. Choose another destination and try again.',
        );
    } finally {
      if (alive.current) setSaving(false);
    }
  }
  return (
    <div className="modal-backdrop">
      <section
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Support diagnostics"
        className="confirm-dialog support-diagnostics"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (!saving) onClose();
          }
        }}
      >
        <header>
          <div>
            <FileText size={18} />
            <h2>Support diagnostics</h2>
          </div>
          <button
            className="icon-button"
            aria-label="Close diagnostics"
            disabled={saving}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>
        <div className="support-diagnostics-body">
          <p>
            Save a technical report to share when reporting a problem. It includes the app build,
            system version, memory and local-model status.
          </p>
          <p className="support-diagnostics-privacy">
            SQL, database contents, connection details, passwords, file paths and logs are excluded.
            No database is contacted and nothing is uploaded.
          </p>
          {loading && <p role="status">Collecting technical details…</p>}
          {report && (
            <>
              <dl>
                <div>
                  <dt>BirdSQL</dt>
                  <dd>
                    {report.appVersion} ·{' '}
                    {report.revision?.slice(0, 7) ?? 'Build identity unavailable'}
                  </dd>
                </div>
                <div>
                  <dt>System</dt>
                  <dd>
                    {report.operatingSystem} {report.operatingSystemVersion ?? ''} ·{' '}
                    {report.architecture}
                  </dd>
                </div>
                <div>
                  <dt>Local AI</dt>
                  <dd>
                    {report.localAiAvailable
                      ? `${report.models.filter((model) => model.ready).length} model(s) ready${report.localAiBusy ? ' · Working' : ''}`
                      : 'Status unavailable'}
                  </dd>
                </div>
              </dl>
              <details>
                <summary>Preview report</summary>
                <pre aria-label="Diagnostic report preview" tabIndex={0}>
                  {JSON.stringify(report, null, 2)}
                </pre>
              </details>
              <p className="support-diagnostics-note">
                Model status is refreshed when saving. You choose where the report is saved and who
                receives it.
              </p>
            </>
          )}
          {error && (
            <p role="alert" className="connection-error">
              {error}
            </p>
          )}
          {notice && <p role="status">{notice}</p>}
        </div>
        <footer className="dialog-actions">
          <button
            className="subtle-button"
            disabled={loading || saving}
            onClick={() => {
              setLoading(true);
              setError('');
              setNotice('');
              setRequest((value) => value + 1);
            }}
          >
            <RefreshCw size={14} />
            Refresh
          </button>
          <button
            className="primary-button"
            disabled={loading || saving || !report}
            onClick={() => void save()}
          >
            <Download size={14} />
            {saving ? 'Saving…' : 'Save report…'}
          </button>
        </footer>
      </section>
    </div>
  );
}
