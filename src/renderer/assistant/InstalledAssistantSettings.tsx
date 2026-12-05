import { useState } from 'react';
import { Check, Copy, ShieldAlert, ShieldCheck, Terminal } from 'lucide-react';
import type { InstalledAssistantId, InstalledAssistantStatus } from '../../shared/ai';
import { api } from '../api';
import { installedLabels } from './useAiWorkspace';

type Props = {
  provider: InstalledAssistantId;
  status: InstalledAssistantStatus | null;
  busy: boolean;
  onConfigure(approved: boolean): void;
};

const loginCommand: Record<InstalledAssistantId, string> = {
  claude: 'claude auth login',
  codex: 'codex login',
  gemini: 'agy',
};

export function InstalledAssistantSettings({ provider, status, busy, onConfigure }: Props) {
  const [copied, setCopied] = useState(false);
  const grant = status?.providers.find((item) => item.id === provider);
  const label = installedLabels[provider];
  const cmd = loginCommand[provider];

  const signInHelp = {
    codex: (
      <>
        Run <code>codex login</code> in Terminal and choose ChatGPT sign-in.
      </>
    ),
    gemini: (
      <>
        Run <code>agy</code> in Terminal and sign in with Google (macOS Keychain sign-in).
      </>
    ),
    claude: (
      <>
        Run <code>claude auth login</code> in Terminal to sign in to your Claude account.
      </>
    ),
  }[provider];

  const accountText = !grant
    ? 'Checking…'
    : !grant.installed
      ? 'Install CLI first'
      : grant.authenticated === true
        ? grant.authDetail || 'Signed in'
        : grant.authenticated === false
          ? grant.authDetail || 'Sign in required'
          : grant.authDetail || 'Uses CLI sign-in';

  return (
    <section className="ai-installed-settings" aria-label={`${label} settings`}>
      <div className="ai-status-grid">
        <div className="ai-status-row">
          <span>CLI</span>
          <strong title={grant?.binaryPath ?? undefined}>
            <Terminal size={13} aria-hidden="true" />
            {grant?.installed
              ? 'Found on this Mac'
              : grant
                ? 'Not found on this Mac'
                : 'Checking this Mac…'}
          </strong>
        </div>
        <div className="ai-status-row">
          <span>Account</span>
          <strong className={grant?.authenticated === false ? 'warn' : ''}>
            {accountText}
            <button
              type="button"
              className="ai-copy-cmd"
              title={`Copy ${cmd}`}
              onClick={() => {
                void api.copyText(cmd).then((reply) => {
                  if (reply.ok) setCopied(true);
                });
              }}
            >
              {copied ? <Check size={11} /> : <Copy size={11} />}
              <code>{cmd}</code>
            </button>
          </strong>
        </div>
        <div className="ai-status-row">
          <span>Access</span>
          <strong>
            {grant?.approved ? (
              <span className="ai-access-badge allowed">
                <ShieldCheck size={13} aria-hidden="true" />
                Allowed
              </span>
            ) : (
              <span className="ai-access-badge">
                <ShieldAlert size={13} aria-hidden="true" />
                Permission required
              </span>
            )}
          </strong>
        </div>
      </div>

      <p className="ai-installed-hint">{signInHelp} Your CLI account limits apply.</p>

      <ul className="ai-scope-list">
        <li>
          <strong>Included:</strong> Active SQL draft or selection, table structures (DDL, keys,
          foreign keys, comments, enum values), attached errors/plans, and PostgreSQL validation
          diagnostics for repair.
        </li>
        <li>
          <strong>Excluded:</strong> Table row data, saved database passwords, and SSH keys.
        </li>
        <li>
          <strong>Isolation:</strong> Built-in CLI tools and MCP servers are disabled for text-only
          SQL chat.
          {provider === 'codex' && (
            <>
              {' '}
              Codex may also include your global CLI instructions (such as{' '}
              <code>~/.codex/AGENTS.md</code>).
            </>
          )}
        </li>
      </ul>

      <div className="ai-installed-permission">
        <button
          type="button"
          className={grant?.approved ? 'subtle-button' : 'primary-button'}
          disabled={busy || !grant || (!grant.approved && !grant.installed)}
          onClick={() => grant && onConfigure(!grant.approved)}
        >
          {grant?.approved ? `Revoke ${label} access` : `Allow ${label}`}
        </button>
      </div>
    </section>
  );
}
