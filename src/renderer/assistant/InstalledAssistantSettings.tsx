import type { InstalledAssistantId, InstalledAssistantStatus } from '../../shared/ai';
import { installedLabels } from './useAiWorkspace';

type Props = {
  provider: InstalledAssistantId;
  status: InstalledAssistantStatus | null;
  busy: boolean;
  onConfigure(approved: boolean): void;
};

export function InstalledAssistantSettings({ provider, status, busy, onConfigure }: Props) {
  const grant = status?.providers.find((item) => item.id === provider);
  const label = installedLabels[provider];
  const signIn = {
    codex: (
      <>
        Run <code>codex login</code> in Terminal and choose ChatGPT sign-in.
      </>
    ),
    gemini: (
      <>
        Run <code>agy</code> in Terminal and sign in with Google. BirdSQL uses the CLI’s macOS
        Keychain sign-in.
      </>
    ),
    claude: (
      <>
        Sign in using <code>claude</code> in Terminal.
      </>
    ),
  }[provider];
  return (
    <section className="ai-installed-settings" aria-label={`${label} settings`}>
      <p>
        {grant?.installed
          ? 'Found on this Mac.'
          : grant
            ? 'CLI not found on this Mac.'
            : 'Checking this Mac…'}{' '}
        {signIn} Your CLI account limits apply.
      </p>
      {provider === 'claude' ? (
        <>
          <p>
            Choose Start in the chat panel to open Claude Code in an empty temporary folder. Claude
            receives the text you enter or paste. BirdSQL does not attach SQL, catalog metadata,
            result rows or earlier BirdSQL chats.
          </p>
          <p>
            Claude Code sends your input and any authorized tool output to its configured service,
            which may be Anthropic or your organization’s backend. Its own settings and permissions
            govern access to local files and connected services.
          </p>
        </>
      ) : (
        <>
          <p>
            Send shares your message, recent turns with {label} and the selected SQL or current
            draft, including literal values. Attached errors and query plans may also contain
            values.
          </p>
          {provider === 'codex' && (
            <p>
              Codex may also send your global CLI instructions, such as{' '}
              <code>~/.codex/AGENTS.md</code>, to its configured service.
            </p>
          )}
          <p>
            To find the right relations, {label} may receive table and column names and
            relationships from across the database, plus selected definitions, comments and enum
            values. To review or repair SQL, it can also receive generated SQL and PostgreSQL
            validation diagnostics. BirdSQL excludes connection credentials and result rows.
          </p>
        </>
      )}
      <div className="ai-installed-permission">
        <span>{grant?.approved ? 'Permission granted' : 'Permission required'}</span>
        <button
          type="button"
          className="subtle-button"
          disabled={busy || !grant || (!grant.approved && !grant.installed)}
          onClick={() => grant && onConfigure(!grant.approved)}
        >
          {grant?.approved ? `Revoke ${label} access` : `Allow ${label}`}
        </button>
      </div>
    </section>
  );
}
