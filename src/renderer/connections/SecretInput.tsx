import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, X } from 'lucide-react';
import type { PasswordManagerStatus, SecretBrowseResult, SecretSource } from '../../shared/types';
import { api } from '../api';
import './secret-input.css';

interface PickerPage {
  browse: SecretBrowseResult;
  vaultId: string | null;
  path: string[];
  filter: string;
}

export function SecretInput({
  label,
  password,
  source,
  onChange,
  onBusy,
}: {
  label: string;
  password: string;
  source?: SecretSource | null;
  onChange(password: string, source: SecretSource | null): void;
  onBusy(busy: boolean): void;
}) {
  const [status, setStatus] = useState<PasswordManagerStatus | null>(null);
  const [browse, setBrowse] = useState<SecretBrowseResult | null>(null);
  const [vaultId, setVaultId] = useState<string | null>(null);
  const [path, setPath] = useState<string[]>([]);
  const [history, setHistory] = useState<PickerPage[]>([]);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState('');
  const [browsing, setBrowsing] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const chooser = useRef<HTMLButtonElement>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (source?.provider === 'onepassword')
      void api.passwordManagerStatus().then((reply) => {
        if (alive.current && reply.ok) setStatus(reply.value);
      });
  }, [source?.provider]);
  useEffect(() => {
    if (browse && !browsing) search.current?.focus();
  }, [browse, browsing]);
  async function load(nextVault: string | null, item: string | null, choiceLabel?: string) {
    if (source?.provider !== 'onepassword') return;
    onBusy(true);
    setBrowsing(true);
    setError('');
    try {
      const result = await api.browseOnepassword({
        account: source.account,
        vaultId: nextVault,
        itemId: item,
      });
      if (!alive.current) return;
      if (!result.ok) setError(result.error.message);
      else {
        setHistory((previous) =>
          choiceLabel && browse ? [...previous, { browse, vaultId, path, filter }] : [],
        );
        setPath(choiceLabel ? [...path, choiceLabel] : []);
        setBrowse(result.value);
        setVaultId(nextVault);
        setFilter('');
      }
    } finally {
      if (alive.current) {
        setBrowsing(false);
        onBusy(false);
      }
    }
  }
  function closeChooser() {
    setBrowse(null);
    setHistory([]);
    chooser.current?.focus();
  }
  function goBack() {
    const previous = history.at(-1);
    if (!previous) return;
    setBrowse(previous.browse);
    setVaultId(previous.vaultId);
    setPath(previous.path);
    setFilter(previous.filter);
    setHistory(history.slice(0, -1));
    setError('');
  }
  const choices =
    browse?.choices.filter((choice) =>
      choice.label.toLocaleLowerCase().includes(filter.toLocaleLowerCase()),
    ) ?? [];
  return (
    <div className="secret-input">
      <label className="form-field">
        {label} source
        <select
          aria-label={`${label} source`}
          value={source?.provider ?? 'keychain'}
          onChange={(event) => {
            setBrowse(null);
            setError('');
            onChange(
              '',
              event.target.value === 'onepassword'
                ? { provider: 'onepassword', reference: '', account: '' }
                : event.target.value === 'environment'
                  ? { provider: 'environment', variable: '' }
                  : event.target.value === 'command'
                    ? { provider: 'command', program: '', args: [] }
                    : null,
            );
          }}
        >
          <option value="keychain">macOS Keychain</option>
          <option value="onepassword">1Password</option>
          <option value="environment">Environment variable</option>
          <option value="command">Custom command (CLI / IAM)</option>
        </select>
      </label>
      {!source ? (
        <label className="form-field">
          {label}
          <input
            aria-label={label}
            type="password"
            autoComplete="off"
            placeholder={label}
            value={password}
            onChange={(event) => onChange(event.target.value, null)}
          />
        </label>
      ) : source.provider === 'environment' ? (
        <>
          <label className="form-field">
            {label} environment variable
            <input
              aria-label={`${label} environment variable`}
              autoComplete="off"
              spellCheck={false}
              placeholder="TAUBE_DB_PASSWORD"
              value={source.variable}
              onChange={(event) => onChange('', { ...source, variable: event.target.value })}
            />
          </label>
          <p className="credential-note">
            Resolved from Taube’s process environment when connecting. Other managers can supply it
            through their launcher. Starting from the Dock does not inherit a terminal’s variables.
          </p>
        </>
      ) : source.provider === 'command' ? (
        <>
          <label className="form-field">
            {label} command executable
            <input
              aria-label={`${label} command executable`}
              autoComplete="off"
              spellCheck={false}
              placeholder="/opt/homebrew/bin/aws"
              value={source.program}
              onChange={(event) => onChange('', { ...source, program: event.target.value })}
            />
          </label>
          <label className="form-field">
            {label} command arguments (one per line)
            <textarea
              aria-label={`${label} command arguments`}
              rows={3}
              spellCheck={false}
              placeholder={'rds\ngenerate-db-auth-token\n--hostname\ndb.example.com'}
              value={source.args.join('\n')}
              onChange={(event) =>
                onChange('', {
                  ...source,
                  args: event.target.value
                    .split(/\r?\n/)
                    .map((line) => line.trim())
                    .filter(Boolean),
                })
              }
            />
          </label>
          <p className="credential-note">
            Executed directly without a shell when connecting (30s timeout). Standard output is used
            as the secret and never written to disk or Keychain.
          </p>
        </>
      ) : (
        <>
          <label className="form-field">
            {label} 1Password reference
            <input
              aria-label={`${label} 1Password reference`}
              autoComplete="off"
              spellCheck={false}
              placeholder="op://vault/item/password"
              value={source.reference}
              onChange={(event) => onChange('', { ...source, reference: event.target.value })}
            />
          </label>
          <label className="form-field">
            1Password account (optional)
            <input
              aria-label={`${label} 1Password account`}
              autoComplete="off"
              value={source.account}
              placeholder="Default CLI account"
              onChange={(event) => {
                onChange('', { ...source, account: event.target.value });
                setBrowse(null);
              }}
            />
          </label>
          <p className="credential-note">
            The reference is saved; the password is read from 1Password when connecting and is never
            copied into Taube’s Keychain. {status?.message}
          </p>
          <div className="secret-actions">
            <button
              ref={chooser}
              type="button"
              className="subtle-button"
              disabled={status !== null && !status.onepasswordAvailable}
              onClick={() => void load(null, null)}
            >
              Choose from 1Password…
            </button>
            <button
              type="button"
              className="subtle-button"
              onClick={() => {
                void api.openPasswordManagerHelp('cli').then((result) => {
                  if (alive.current && !result.ok) setError(result.error.message);
                });
              }}
            >
              1Password setup
            </button>
          </div>
          {browse && (
            <section className="secret-picker" aria-label={`${label} 1Password ${browse.kind}`}>
              <div className="secret-picker-heading">
                {history.length > 0 && (
                  <button type="button" className="subtle-button" onClick={goBack}>
                    <ArrowLeft size={13} />
                    Back
                  </button>
                )}
                <strong>
                  Choose a{' '}
                  {browse.kind === 'vaults'
                    ? 'vault'
                    : browse.kind === 'items'
                      ? 'saved item'
                      : 'field'}
                </strong>
                <button
                  type="button"
                  className="icon-button"
                  aria-label="Close chooser"
                  onClick={closeChooser}
                >
                  <X size={14} />
                </button>
              </div>
              <p className="secret-picker-path" aria-label="1Password location">
                {['Vaults', ...path].map((part, index) => (
                  <span key={index}>
                    {index > 0 && <ChevronRight size={11} aria-hidden="true" />}
                    {part}
                  </span>
                ))}
              </p>
              <input
                ref={search}
                aria-label={`Search 1Password ${browse.kind}`}
                placeholder={`Search ${browse.kind}…`}
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
              <div className="secret-choices">
                {choices.map((choice) => (
                  <button
                    type="button"
                    className="subtle-button"
                    key={choice.id}
                    onClick={() => {
                      if (browse.kind === 'vaults') void load(choice.id, null, choice.label);
                      else if (browse.kind === 'items') void load(vaultId, choice.id, choice.label);
                      else if (choice.reference) {
                        onChange('', { ...source, reference: choice.reference });
                        closeChooser();
                      }
                    }}
                  >
                    <span>{choice.label}</span>
                    {browse.kind !== 'fields' && <ChevronRight size={13} aria-hidden="true" />}
                  </button>
                ))}
              </div>
              {!choices.length && (
                <div className="secret-picker-empty" role="status">
                  {browse.choices.length ? (
                    <>
                      <p>No matching {browse.kind}.</p>
                      <button
                        type="button"
                        className="subtle-button"
                        onClick={() => {
                          setFilter('');
                          search.current?.focus();
                        }}
                      >
                        Clear search
                      </button>
                    </>
                  ) : (
                    <p>No supported entries. You can paste a secret reference from 1Password.</p>
                  )}
                </div>
              )}
            </section>
          )}
        </>
      )}
      {error && (
        <p className="connection-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function secretSourceError(source?: SecretSource | null): string | null {
  if (!source) return null;
  if (source.provider === 'environment')
    return /^[A-Za-z_][A-Za-z0-9_]{0,255}$/.test(source.variable)
      ? null
      : 'Enter an environment variable name such as TAUBE_DB_PASSWORD.';
  if (source.provider === 'command')
    return source.program.trim().startsWith('/') &&
      source.program.trim().length <= 1024 &&
      source.args.length <= 32
      ? null
      : 'Enter an absolute path to a credential executable (e.g. /opt/homebrew/bin/aws).';
  const parts = source.reference.startsWith('op://') ? source.reference.slice(5).split('/') : [];
  return parts.length >= 3 &&
    parts.length <= 4 &&
    parts.every((part) => part.trim()) &&
    source.reference.length <= 4096 &&
    !source.reference
      .split('')
      .some(
        (character) =>
          character.charCodeAt(0) < 32 ||
          character.charCodeAt(0) === 127 ||
          '?#\\'.includes(character),
      ) &&
    source.account.length <= 256 &&
    !source.account
      .split('')
      .some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
    ? null
    : 'Paste a 1Password secret reference such as op://vault/item/password.';
}
