import { useEffect, useId, useRef, useState } from 'react';
import { ExternalLink, Link, WandSparkles, X } from 'lucide-react';
import type { ConnectionConfig } from '../../shared/types';
import { api } from '../api';
import {
  connectionProviders,
  readConnectionString,
  type ConnectionProviderId,
} from './connectionProviders';
import './connection-quick-start.css';

export function ConnectionQuickStart({
  provider,
  initiallyExpanded,
  ssh,
  disabled,
  onUse,
  onPendingChange,
  onEnterDetails,
}: {
  provider: ConnectionProviderId;
  initiallyExpanded: boolean;
  ssh?: ConnectionConfig['ssh'];
  disabled: boolean;
  onUse(config: ConnectionConfig, needsPassword: boolean): void;
  onPendingChange(pending: boolean): void;
  onEnterDetails?(): void;
}) {
  const [selected, setSelected] = useState(provider);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  useEffect(() => () => onPendingChange(false), [onPendingChange]);
  const service = connectionProviders.find((item) => item.id === selected)!;
  function apply() {
    try {
      const result = readConnectionString(value, selected, ssh);
      onUse(result.config, result.needsPassword);
      setSelected(result.provider);
      setValue('');
      onPendingChange(false);
      setError('');
      setInvalid(false);
      setExpanded(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Check the connection string.');
      setInvalid(true);
      input.current?.focus();
    }
  }
  return (
    <section className="connection-quick-start" aria-label="Quick connect">
      <div className="quick-connect-actions">
        <button
          type="button"
          className="quick-connect-heading"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          disabled={disabled}
        >
          <Link size={15} />
          <strong>Quick connect</strong>
          <span>{expanded ? 'Hide' : 'Paste a connection string'}</span>
        </button>
        {onEnterDetails && expanded && (
          <button
            type="button"
            className="subtle-button"
            disabled={disabled || !!value.trim()}
            onClick={() => {
              setExpanded(false);
              onEnterDetails();
            }}
          >
            Enter details
          </button>
        )}
      </div>
      {!expanded && value.trim() && (
        <p className="quick-connect-note" role="status">
          Expand Quick connect to use or clear the pasted connection string before connecting.
        </p>
      )}
      {expanded && (
        <>
          <div className="connection-provider-choices" role="group" aria-label="Database service">
            {connectionProviders.map((item) => (
              <button
                type="button"
                key={item.id}
                aria-pressed={selected === item.id}
                onClick={() => {
                  setSelected(item.id);
                  setError('');
                  setInvalid(false);
                }}
                disabled={disabled}
              >
                <span aria-hidden="true" className={`connection-provider-mark ${item.id}`}>
                  {item.mark}
                </span>
                {item.name}
              </button>
            ))}
          </div>
          <p className="connection-provider-instruction">
            {service.instruction}
            {selected !== 'postgresql' && (
              <button
                type="button"
                className="connection-provider-help"
                disabled={disabled}
                onClick={() => {
                  void api.openConnectionHelp(selected).then((reply) => {
                    if (!reply.ok) {
                      setError(reply.error.message);
                      setInvalid(false);
                    }
                  });
                }}
              >
                Connection guide <ExternalLink size={11} />
              </button>
            )}
          </p>
          <label className="quick-connect-label" htmlFor={`${id}-url`}>
            Connection URL
          </label>
          <div className="quick-connect-url">
            <input
              ref={input}
              id={`${id}-url`}
              autoFocus={initiallyExpanded}
              type="password"
              aria-label="Connection URL"
              aria-invalid={invalid || undefined}
              aria-describedby={`${id}-note${error ? ` ${id}-error` : ''}`}
              autoComplete="off"
              spellCheck={false}
              value={value}
              placeholder={service.placeholder}
              disabled={disabled}
              onChange={(event) => {
                setValue(event.target.value);
                onPendingChange(!!event.target.value.trim());
                setError('');
                setInvalid(false);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  if (value.trim() && !disabled) apply();
                }
              }}
            />
            <button
              type="button"
              className="icon-button quick-connect-clear"
              aria-label="Clear connection URL"
              title="Clear connection URL"
              disabled={disabled || !value}
              onClick={() => {
                setValue('');
                onPendingChange(false);
                setError('');
                setInvalid(false);
                input.current?.focus();
              }}
            >
              <X size={14} />
            </button>
            <button
              type="button"
              className="subtle-button"
              disabled={disabled || !value.trim()}
              onClick={apply}
            >
              <WandSparkles size={14} />
              Use URL
            </button>
          </div>
          <p className="quick-connect-note" id={`${id}-note`}>
            Fills the settings below. You can enter the password separately or choose 1Password.
          </p>
          {error && (
            <p className="connection-error" id={`${id}-error`} role="alert">
              {error}
            </p>
          )}
        </>
      )}
    </section>
  );
}
