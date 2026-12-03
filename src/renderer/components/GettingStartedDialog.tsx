import { Database, FileInput, KeyRound, Sparkles, X } from 'lucide-react';
import { useDialogFocus } from './useDialogFocus';
import './getting-started.css';

interface GettingStartedProps {
  onConnect(): void;
  onImport(): void;
  onAiSettings(): void;
  onClose(): void;
}

export function GettingStarted({
  onConnect,
  onImport,
  onAiSettings,
  onClose,
}: GettingStartedProps) {
  const dialog = useDialogFocus<HTMLElement>(true);
  return (
    <div className="modal-backdrop">
      <section
        ref={dialog}
        tabIndex={-1}
        className="getting-started-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="getting-started-title"
        aria-describedby="getting-started-description"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <header className="getting-started-header">
          <div>
            <h2 id="getting-started-title">Get started with BirdSQL</h2>
            <p id="getting-started-description">
              Connect to PostgreSQL, then explore tables and write SQL.
            </p>
          </div>
          <button className="icon-button" aria-label="Close getting started" onClick={onClose}>
            <X size={18} />
          </button>
        </header>
        <div className="getting-started-body">
          <div className="getting-started-connection">
            <Database size={22} aria-hidden="true" />
            <div>
              <h3>Connect to your database</h3>
              <p>
                Enter a connection string or database details. Add TLS and an SSH tunnel when
                needed.
              </p>
              <button className="primary-button" onClick={onConnect}>
                Add PostgreSQL connection
              </button>
            </div>
          </div>
          <div className="getting-started-import">
            <FileInput size={20} aria-hidden="true" />
            <div>
              <h3>Already using DataGrip?</h3>
              <p>
                Import supported connections and SSH settings from a project, settings archive or
                copied XML.
              </p>
              <button className="subtle-button" onClick={onImport}>
                Import from DataGrip
              </button>
            </div>
          </div>
          <p className="getting-started-keychain">
            <KeyRound size={16} aria-hidden="true" />
            <span>
              Saved database and SSH passwords stay in macOS Keychain. Import can copy DataGrip’s
              saved passwords when they are available on this Mac; macOS may ask you to allow
              access.
            </span>
          </p>
          <div className="getting-started-ai">
            <Sparkles size={20} aria-hidden="true" />
            <div>
              <h3>
                AI chat and suggestions <span>Optional</span>
              </h3>
              <p>
                Local AI needs a separate model download. Review its size and memory requirements in
                AI settings. Cloud use requires your setup and approval.
              </p>
              <button className="subtle-button" onClick={onAiSettings}>
                Open AI settings
              </button>
            </div>
          </div>
        </div>
        <footer className="getting-started-footer">
          <p>Reopen this guide from Help → Getting Started.</p>
          <button className="subtle-button" onClick={onClose}>
            Continue to workspace
          </button>
        </footer>
      </section>
    </div>
  );
}
