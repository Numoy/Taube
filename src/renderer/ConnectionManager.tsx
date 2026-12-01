import { ConnectionContextBadge } from './ConnectionContextBadge';
import { useEffect, useRef, useState } from 'react';
import { Copy, Database, Download, FileInput, FolderOpen, LoaderCircle, Plus, RefreshCw, Save, Search, ShieldCheck, Trash2, X } from 'lucide-react';
import { api } from './api';
import { SecretInput, secretSourceError } from './SecretInput';
import { connectionErrorText } from './connection';
import { ConnectionQuickStart } from './ConnectionQuickStart';
import { connectionEndpointError, connectionProviders, detectConnectionProvider } from './connectionProviders';
import type { ConfigurationCandidate, ConnectionConfig, DataGripCredentialImportStatus, ImportResult, ImportedSource, PasswordManagerStatus, Reply, SecretSource, SshAuthMode, SshConfig, TlsMode } from '../shared/types';
interface Props {
  initialConfig: ConnectionConfig;
  initialProfileId: string | null;
  initialTab?: 'general' | 'ssh' | 'import';
  profiles: ImportedSource[];
  connecting: boolean;
  error: string;
  sshHostKey: { host: string; port: number; fingerprint: string } | null;
  onClearError(): void;
  onChoose(id: string): Promise<ConnectionConfig | null>;
  onClose(): void;
  onConnect(config: ConnectionConfig, id: string | null): Promise<boolean>;
  onSave(profile: ImportedSource): Promise<boolean>;
  onImport(profiles: ImportedSource[]): Promise<boolean>;
  onImportCredentials(ids: string[]): Promise<Reply<DataGripCredentialImportStatus[]>>;
  onRemove(id: string): Promise<boolean>;
}
export function ConnectionManager(props: Props) {
  const [providerStatus, setProviderStatus] = useState<PasswordManagerStatus | null>(null);
  const [config, setConfig] = useState(props.initialConfig);
  const [selectedId, setSelectedId] = useState(props.initialProfileId);
  const [tab, setTab] = useState<'general' | 'ssh' | 'import'>(props.initialTab ?? 'general');
  useEffect(() => { if (tab !== 'ssh' || !config.ssh?.enabled || config.ssh.auth !== 'agent' || config.ssh.agentSocketPath !== '~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock') return; let active = true; void api.passwordManagerStatus(true).then(reply => { if (active && reply.ok) setProviderStatus(reply.value); }); return () => { active = false; }; }, [tab, config.ssh?.enabled, config.ssh?.auth, config.ssh?.agentSocketPath]);
  const [xml, setXml] = useState('');
  const [candidates, setCandidates] = useState<ConfigurationCandidate[]>([]);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [includePasswords, setIncludePasswords] = useState(true);
  const [credentialImport, setCredentialImport] = useState<DataGripCredentialImportStatus[]>([]);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [providerBusy, setProviderBusy] = useState(false);
  const [urlPending, setUrlPending] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { if (!urlPending) setError(current => current === 'Use or clear the pasted connection string before saving these settings.' ? '' : current); }, [urlPending]);
  const [notice, setNotice] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const [hostVerified, setHostVerified] = useState(false);
  const [savedConfig, setSavedConfig] = useState(() => JSON.stringify(props.initialConfig));
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);
  const [filter, setFilter] = useState('');
  const [testing, setTesting] = useState(false);
  const [testedHostKey, setTestedHostKey] = useState<{ host: string; port: number; fingerprint: string } | null>(null);
  const dialog = useRef<HTMLElement>(null);
  const hostInput = useRef<HTMLInputElement>(null);
  const returnFocus = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const operationBusy = busy || props.connecting;
  const dirty = JSON.stringify(config) !== savedConfig;
  const visibleProfiles = props.profiles.filter(profile => profile.config.name.toLowerCase().includes(filter.toLowerCase()));
  function changeConfig(next: ConnectionConfig) { setTestedHostKey(null); setConfig(next); setError(''); setNotice(''); setCredentialImport([]); props.onClearError(); }
  function requestAction(action: () => void) {
    if (operationBusy || pendingAction) return;
    if (dirty) setPendingAction(() => action);
    else action();
  }
  function requestClose() { requestAction(props.onClose); }
  const ssh: SshConfig = config.ssh ?? { enabled: false, host: '', port: 22, user: '', auth: 'agent', privateKey: null, password: '', passphrase: '', knownHostsPath: null, hostKeyFingerprint: null };
  const candidateHostKey = testedHostKey ?? props.sshHostKey;
  const hostKey = candidateHostKey?.host === ssh.host && candidateHostKey?.port === ssh.port ? candidateHostKey : null;
  function updateSsh(patch: Partial<SshConfig>) {
    const nextSsh = { ...ssh, ...patch };
    const sources = { ...config.credentialSources };
    if ((!nextSsh.enabled || nextSsh.auth !== 'password') && secretSourceError(sources.sshPassword)) delete sources.sshPassword;
    if ((!nextSsh.enabled || nextSsh.auth !== 'key') && secretSourceError(sources.sshPassphrase)) delete sources.sshPassphrase;
    changeConfig({ ...config, credentialSources: Object.values(sources).some(Boolean) ? sources : null, ssh: nextSsh });
    setHostVerified(false); props.onClearError();
  }
  function passwordManagerBusy(value: boolean) { setBusy(value); setProviderBusy(value); }
  function updateSecret(field: 'databasePassword' | 'sshPassword' | 'sshPassphrase', password: string, source: SecretSource | null) {
    const sources = { ...config.credentialSources, [field]: source };
    const credentialSources = Object.values(sources).some(Boolean) ? sources : null;
    const next = { ...config, credentialSources, ...(field === 'databasePassword' ? { password } : { ssh: { ...ssh, ...(field === 'sshPassword' ? { password } : { passphrase: password }) } }) };
    changeConfig(next);
    if (!source && config.credentialSources?.[field] && selectedId) {
      setBusy(true);
      void api.loadCredentials(selectedId, next).then(reply => {
        if (!reply.ok) { setNotice('Enter a password for the selected target. Its previous Keychain entry was retained.'); return; }
        const restored = field === 'databasePassword' ? reply.value.password : field === 'sshPassword' ? reply.value.sshPassword : reply.value.sshPassphrase;
        setConfig(previous => JSON.stringify(previous) === JSON.stringify(next) ? { ...previous, ...(field === 'databasePassword' ? { password: restored } : { ssh: { ...ssh, ...(field === 'sshPassword' ? { password: restored } : { passphrase: restored }) } }) } : previous);
      }).finally(() => setBusy(false));
    }
  }
  const selected = props.profiles.find(profile => profile.id === selectedId);
  const warnings = selected?.warnings ?? [];
  const blocking = warnings.some(warning => warning.startsWith('Blocking:'));

  useEffect(() => {
    return () => returnFocus.current?.focus();
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation();
        if (pendingAction) { setPendingAction(null); setNotice(''); }
        else requestClose();
      }
      if (event.key === 'Tab') {
        const focusScope = pendingAction ? dialog.current?.querySelector<HTMLElement>('.connection-pending') : dialog.current;
        const controls = [...(focusScope?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]') ?? [])].filter(element => element.getClientRects().length > 0 && !element.closest('fieldset:disabled'));
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && (document.activeElement === first || !focusScope?.contains(document.activeElement))) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && (document.activeElement === last || !focusScope?.contains(document.activeElement))) { event.preventDefault(); first?.focus(); }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  async function choose(profile: ImportedSource) {
    setBusy(true);
    try {
      const next = await props.onChoose(profile.id);
      if (!next) { setError('Could not load this data source’s passwords from macOS Keychain.'); return; }
      setTestedHostKey(null); setSelectedId(profile.id); setConfig(next); setSavedConfig(JSON.stringify(next)); props.onClearError(); setHostVerified(false); setReviewed(false); setError(''); setNotice(''); setCredentialImport([]); setTab('general');
    } finally { setBusy(false); }
  }
  function startNew() {
    const next: ConnectionConfig = { name: '', host: 'localhost', port: 5432, database: 'postgres', user: 'postgres', password: '', tls: 'prefer' };
    props.onClearError(); setTestedHostKey(null); setHostVerified(false); setSelectedId(null); setConfig(next); setSavedConfig(JSON.stringify(next)); setReviewed(false); setError(''); setNotice(''); setCredentialImport([]); setTab('general');
  }
  function profileForSave(nextConfig = config): ImportedSource {
    return { id: selectedId ?? `local:${crypto.randomUUID()}`, config: { ...nextConfig, name: nextConfig.name.trim() || nextConfig.database }, sourcePath: selected?.sourcePath ?? null, sourceId: selected?.sourceId ?? null, sshImportState: selected?.sshImportState, sshCredentialReference: selected?.sshCredentialReference, warnings: reviewed ? warnings.filter(warning => !warning.startsWith('Blocking:')) : warnings, requiresPassword: !nextConfig.password && !nextConfig.credentialSources?.databasePassword };
  }
  function validate(nextConfig: ConnectionConfig, connectingAfter: boolean) {
    for (const [field, source] of Object.entries(nextConfig.credentialSources ?? {})) {
      const message = secretSourceError(source);
      if (message) { setError(message); setTab(field === 'databasePassword' ? 'general' : 'ssh'); return false; }
    }
    if (blocking && !reviewed && connectingAfter) { setError('Review the imported settings before connecting.'); return false; }
    if (!nextConfig.host.trim() || !nextConfig.database.trim() || !nextConfig.user.trim()) { setError('Enter a host, database, and user.'); setTab('general'); return false; }
    if (!Number.isInteger(nextConfig.port) || nextConfig.port < 1 || nextConfig.port > 65535) { setError('Enter a database port from 1 to 65535.'); setTab('general'); return false; }
    const endpointError = connectionEndpointError(nextConfig);
    if (connectingAfter && endpointError) { setError(endpointError); setTab('general'); return false; }
    if (nextConfig.ssh?.enabled && (!Number.isInteger(nextConfig.ssh.port) || nextConfig.ssh.port < 1 || nextConfig.ssh.port > 65535)) { setError('Enter an SSH port from 1 to 65535.'); setTab('ssh'); return false; }
    if (nextConfig.ssh?.enabled && (!nextConfig.ssh.host.trim() || !nextConfig.ssh.user.trim())) { setError('Enter an SSH host and username.'); setTab('ssh'); return false; }
    if (nextConfig.ssh?.enabled && nextConfig.ssh.auth === 'key' && !nextConfig.ssh.privateKey?.trim()) { setError('Choose an SSH private key.'); setTab('ssh'); return false; }
    return true;
  }
  async function testConnection(nextConfig = config) {
    if (operationBusy || urlPending) return;
    setError(''); setNotice(''); props.onClearError();
    if (!validate(nextConfig, true)) return;
    setBusy(true); setTesting(true); setTestedHostKey(null);
    try {
      const result = await api.testConnection(nextConfig);
      if (result.ok) setNotice(`Connection successful. PostgreSQL ${result.value.serverVersion} · ${result.value.database} · ${result.value.user}`);
      else {
        setError(connectionErrorText(result.error, nextConfig));
        if (result.error.code === 'SSH_HOST_KEY_UNKNOWN' && result.error.detail && /^SHA256:[A-Za-z0-9+/]+={0,2}$/.test(result.error.detail) && nextConfig.ssh?.enabled) { setTestedHostKey({ host: nextConfig.ssh.host, port: nextConfig.ssh.port, fingerprint: result.error.detail }); setHostVerified(false); }
      }
    } finally { setBusy(false); setTesting(false); }
  }
  async function save(connectAfter = false, nextConfig = config): Promise<boolean> {
    if (operationBusy) return false;
    if (urlPending) { setError('Use or clear the pasted connection string before saving these settings.'); return false; }
    setError(''); setNotice(''); props.onClearError();
    if (!validate(nextConfig, connectAfter)) return false;
    const profile = profileForSave(nextConfig);
    setBusy(true);
    try {
      if (!await props.onSave(profile)) { setError('Could not save the data source.'); return false; }
      setSelectedId(profile.id); setConfig(profile.config); setSavedConfig(JSON.stringify(profile.config));
      if (connectAfter) return await props.onConnect(profile.config, profile.id);
      else setNotice('Data source saved. Linked credentials are resolved when connecting; manually entered passwords are stored in macOS Keychain.');
      return true;
    } finally { setBusy(false); }
  }
  async function readImport(operation: () => ReturnType<typeof api.importDataGripFile>) {
    setBusy(true); setError(''); setNotice(''); props.onClearError();
    try {
      const result = await operation();
      if (!result.ok) { setError(result.error.message); return; }
      if (!result.value) return;
      setPreview(result.value); setChecked(new Set(result.value.sources.map(source => source.id))); setTab('import');
      if (!result.value.sources.length) setNotice('No supported PostgreSQL data sources were found in this configuration.');
    } finally { setBusy(false); }
  }
  async function detect() {
    setBusy(true); setError(''); setNotice(''); props.onClearError();
    try {
      const result = await api.discoverDataGrip();
      if (result.ok) { setCandidates(result.value ?? []); if (!result.value?.length) setNotice('No DataGrip data-source files found. Choose a file or paste copied XML.'); }
      else setError(result.error.message);
    } finally { setBusy(false); }
  }
  async function confirmImport() {
    if (!preview) return;
    setBusy(true); setError('');
    const selection = preview.sources.filter(source => checked.has(source.id));
    try {
      if (!await props.onImport(selection)) { setError('Could not save the imported data sources.'); return; }
      const ids = selection.filter(source => source.sourceId).map(source => source.id);
      const copied = includePasswords && ids.length ? await props.onImportCredentials(ids) : null;
      setPreview(null); setTab('general'); if (selection[0]) await choose(selection[0]);
      setNotice(`Imported ${selection.length} data source${selection.length === 1 ? '' : 's'}.${includePasswords && !ids.length ? ' Saved password import requires a DataGrip data source ID.' : ' Review the settings before connecting.'}`);
      if (copied?.ok) setCredentialImport(copied.value);
      else if (copied) setError(`Settings imported. Saved passwords could not be copied: ${copied.error.message} Retry using Import saved passwords from DataGrip.`);
    } finally { setBusy(false); }
  }
  async function copySavedPasswords(profile: ImportedSource) {
    setBusy(true); setError(''); setNotice(''); setCredentialImport([]); props.onClearError();
    try {
      const copied = await props.onImportCredentials([profile.id]);
      await choose(profile);
      if (copied.ok) setCredentialImport(copied.value);
      else setError(`Saved passwords could not be copied: ${copied.error.message} Your existing settings and saved passwords were retained.`);
    } finally { setBusy(false); }
  }

  const routeLabel = ssh.enabled ? `SSH via ${ssh.host || 'unconfigured host'}` : selected?.sshImportState === 'unresolved' ? 'Review imported SSH settings' : 'Direct connection';
  const quickConnect = <ConnectionQuickStart key={selectedId ?? 'new'} onEnterDetails={!selectedId ? () => hostInput.current?.focus() : undefined} provider={detectConnectionProvider(config.host)} initiallyExpanded={!selectedId} ssh={config.ssh} disabled={operationBusy || !!pendingAction} onPendingChange={setUrlPending} onUse={(next, needsPassword) => {
          const credentialSources = { sshPassword: config.credentialSources?.sshPassword, sshPassphrase: config.credentialSources?.sshPassphrase };
          changeConfig({ ...next, environment: config.environment, readOnly: config.readOnly, mcpAccess: config.mcpAccess, ssh: config.ssh, credentialSources: Object.values(credentialSources).some(Boolean) ? credentialSources : null });
          setNotice(needsPassword ? 'Connection details filled. Enter the database password below, or choose 1Password.' : 'Connection details filled. Review the settings, then connect.');
          requestAnimationFrame(() => dialog.current?.querySelector<HTMLInputElement>(needsPassword ? 'input[aria-label="Password"]' : 'input[placeholder="My database"]')?.focus());
        }} />;

  return <div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) requestClose(); }}><section ref={dialog} className="data-sources-dialog" role="dialog" aria-modal="true" aria-labelledby="connection-title">
    <header className="manager-heading" inert={!!pendingAction}><div><h2 id="connection-title">Data Sources</h2></div><button className="icon-button" aria-label="Close connection dialog" disabled={props.connecting || busy} onClick={requestClose}><X size={17} /></button></header>
    <div className="manager-body" inert={!!pendingAction}><aside className="manager-sources"><div className="manager-source-tools"><button className="icon-button" aria-label="Add data source" title="Add data source" disabled={busy || props.connecting} onClick={() => requestAction(startNew)}><Plus size={16} /></button><button className="icon-button" aria-label="Import DataGrip settings" title="Import DataGrip settings" disabled={busy || props.connecting} onClick={() => requestAction(() => setTab('import'))}><Download size={16} /></button><button className="icon-button" aria-label="Duplicate data source" title="Duplicate data source" disabled={operationBusy} onClick={() => requestAction(() => { setSelectedId(null); changeConfig({ ...config, name: `${config.name || config.database} copy` }); setSavedConfig(''); setReviewed(false); setError(''); setNotice(''); props.onClearError(); })}><Copy size={15} /></button><button className="icon-button" aria-label="Remove saved data source" title="Remove saved data source" disabled={!selectedId || busy || props.connecting} onClick={() => requestAction(() => { setPendingAction(() => () => { setBusy(true); void props.onRemove(selectedId!).then(ok => { if (ok) startNew(); else setError('Could not remove the data source.'); }).finally(() => setBusy(false)); }); setNotice('Remove this saved data source?'); })}><Trash2 size={15} /></button></div><label className="manager-source-filter"><Search size={14} /><input aria-label="Find data source" placeholder="Search" value={filter} disabled={operationBusy} onChange={event => setFilter(event.target.value)} /></label><div className="manager-source-list" onKeyDown={event => { const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]; const index = buttons.indexOf(document.activeElement as HTMLButtonElement); const next = event.key === 'ArrowDown' ? Math.min(index + 1, buttons.length - 1) : event.key === 'ArrowUp' ? Math.max(index - 1, 0) : event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : null; if (next !== null) { event.preventDefault(); buttons[next]?.focus(); } }}>{visibleProfiles.map(profile => <button key={profile.id} disabled={busy || props.connecting} className={profile.id === selectedId ? 'selected' : ''} aria-pressed={profile.id === selectedId} aria-label={profile.config.name} onClick={() => { if (profile.id !== selectedId) requestAction(() => choose(profile)); }}><Database size={16} /><span className="manager-source-identity"><strong>{profile.config.name}</strong><ConnectionContextBadge config={profile.config} compact /><small aria-hidden="true" title={`${profile.config.host}:${profile.config.port}/${profile.config.database}`}>{[profile.config.database, profile.config.host].filter(Boolean).join(' · ')}{profile.config.ssh?.enabled ? ' · SSH' : ''}</small></span></button>)}{!visibleProfiles.length && <p>{props.profiles.length ? 'No matching data sources.' : 'No saved data sources.'}</p>}</div></aside>
    <div className="manager-properties"><nav className="manager-tabs" aria-label="Data source settings"><button disabled={operationBusy || !!pendingAction} aria-pressed={tab === 'general'} className={tab === 'general' ? 'active' : ''} onClick={() => setTab('general')}>General</button><button disabled={operationBusy || !!pendingAction} aria-pressed={tab === 'ssh'} className={tab === 'ssh' ? 'active' : ''} onClick={() => setTab('ssh')}>SSH/SSL</button><button disabled={operationBusy || !!pendingAction} aria-pressed={tab === 'import'} className={tab === 'import' ? 'active' : ''} onClick={() => requestAction(() => setTab('import'))}>Import DataGrip</button></nav>
      {tab !== 'import' ? <form className="manager-form" onSubmit={event => { event.preventDefault(); if (!pendingAction) void save(true); }}>
        <fieldset className="connection-fields" disabled={operationBusy || !!pendingAction}>{tab === 'general' ? <>{!selectedId && quickConnect}<div className="connection-general"><div className="connection-route"><span><Database size={15} aria-hidden="true" />{connectionProviders.find(provider => provider.id === detectConnectionProvider(config.host))!.name}</span><button type="button" className="subtle-button" title="Open SSH settings" onClick={() => setTab('ssh')}><ShieldCheck size={13} aria-hidden="true" />{routeLabel}</button></div><div className="connection-details-grid">
        <label className="form-field connection-name-field">Connection name<input autoFocus={!!selectedId} placeholder="My database" value={config.name} onChange={event => changeConfig({ ...config, name: event.target.value })} /></label>
        <div className="form-row host-row"><label className="form-field">Host<input ref={hostInput} required value={config.host} onChange={event => changeConfig({ ...config, host: event.target.value })} /></label><label className="form-field">Port<input required type="number" min="1" max="65535" value={config.port} onChange={event => changeConfig({ ...config, port: Number(event.target.value) })} /></label></div>
        <label className="form-field">Database<input required value={config.database} onChange={event => changeConfig({ ...config, database: event.target.value })} /></label>
        <label className="form-field">User<input required value={config.user} autoComplete="off" onChange={event => changeConfig({ ...config, user: event.target.value })} /></label></div><div className="connection-section-label">Authentication</div><SecretInput label="Password" password={config.password} source={config.credentialSources?.databasePassword} onChange={(password, source) => updateSecret('databasePassword', password, source)} onBusy={passwordManagerBusy} />
        {selected?.sourceId && !config.password && !config.credentialSources?.databasePassword && <p className="credential-note" role="status">No database password is saved in BirdSQL for this connection. Use Import saved passwords from DataGrip below.</p>}
        <div className="connection-section-label">Connection options</div><div className="form-row connection-options"><label className="form-field">TLS<select aria-label="TLS" value={config.tls} onChange={event => changeConfig({ ...config, tls: event.target.value as TlsMode })}><option value="prefer">Prefer TLS</option><option value="disable">Off — local or trusted network</option><option value="require">Required — encryption only</option><option value="verifyca">Verify server certificate</option><option value="verify">Verify certificate and hostname</option></select></label><label className="form-field">Search path<input placeholder="public" value={config.searchPath ?? ''} onChange={event => changeConfig({ ...config, searchPath: event.target.value || null })} /></label></div>
        <div className="connection-policy"><label className="form-field">Environment<select aria-label="Connection environment" value={config.environment ?? ''} onChange={event => changeConfig({ ...config, environment: (event.target.value || null) as ConnectionConfig['environment'], readOnly: event.target.value === 'production' || config.readOnly })}><option value="">Unspecified</option><option value="development">Development</option><option value="staging">Staging</option><option value="production">Production</option></select></label><label className="checkbox-row"><input type="checkbox" checked={!!config.readOnly} onChange={event => changeConfig({ ...config, readOnly: event.target.checked })} />Read-only connection</label><p className="credential-note">Blocks SQL writes, grid changes and restores in BirdSQL. Use a PostgreSQL role with read-only privileges for a database-wide permission boundary.</p><label className="checkbox-row"><input type="checkbox" checked={!!config.mcpAccess} onChange={event => changeConfig({ ...config, mcpAccess: event.target.checked })} />Allow MCP clients to read this database</label><p className="credential-note">Off by default. While BirdSQL is running, clients of its MCP server such as Claude can list tables and run read-only queries here with the saved credentials. Returned rows are sent to that client and its model provider.</p></div>
        <details className="advanced-connection" open={!!config.sslRootCert}><summary>Advanced connection settings</summary><label className="form-field">Root CA certificate<input placeholder="Path to a PEM or DER certificate" value={config.sslRootCert ?? ''} onChange={event => changeConfig({ ...config, sslRootCert: event.target.value || null })} /></label><label className="form-field">Channel binding<select aria-label="Channel binding" value={config.channelBinding ?? 'prefer'} onChange={event => changeConfig({ ...config, channelBinding: event.target.value as ConnectionConfig['channelBinding'] })}><option value="prefer">Prefer</option><option value="require">Require</option><option value="disable">Disable</option></select></label></details></div>{selectedId && quickConnect}
        </> : <div className="ssh-properties"><h3><ShieldCheck size={17} />SSH tunnel</h3><label className="ssh-enabled"><input type="checkbox" checked={ssh.enabled} onChange={event => updateSsh({ enabled: event.target.checked })} />Use SSH tunnel</label><p className="credential-note">The database host and port in General are reached from the SSH server.</p><fieldset disabled={!ssh.enabled || busy || props.connecting}>
          <div className="form-row host-row"><label className="form-field">SSH host<input required={ssh.enabled} value={ssh.host} placeholder="bastion.example.com" onChange={event => updateSsh({ host: event.target.value })} /></label><label className="form-field">SSH port<input required={ssh.enabled} type="number" min="1" max="65535" value={ssh.port} onChange={event => updateSsh({ port: Number(event.target.value) })} /></label></div>
          <label className="form-field">SSH username<input required={ssh.enabled} autoComplete="off" value={ssh.user} onChange={event => updateSsh({ user: event.target.value })} /></label>
          <label className="form-field">SSH authentication<select aria-label="SSH authentication" value={ssh.auth} onChange={event => updateSsh({ auth: event.target.value as SshAuthMode })}><option value="agent">OpenSSH agent</option><option value="key">Private key</option><option value="password">Password</option></select></label>
          {ssh.auth === 'key' && <><label className="form-field">Private key file<div className="ssh-key-picker"><input aria-label="Private key file" required={ssh.enabled} value={ssh.privateKey ?? ''} placeholder="~/.ssh/id_ed25519" onChange={event => updateSsh({ privateKey: event.target.value || null })} /><button type="button" className="subtle-button" aria-label="Choose SSH private key" onClick={() => { void api.chooseSshKey().then(result => { if (!result.ok) setError(result.error.message); else if (result.value) updateSsh({ privateKey: result.value }); }); }}><FolderOpen size={14} />Choose…</button></div></label><SecretInput label="Key passphrase" password={ssh.passphrase} source={config.credentialSources?.sshPassphrase} onChange={(password, source) => updateSecret('sshPassphrase', password, source)} onBusy={passwordManagerBusy} /></>}
          {ssh.auth === 'password' && <SecretInput label="SSH password" password={ssh.password} source={config.credentialSources?.sshPassword} onChange={(password, source) => updateSecret('sshPassword', password, source)} onBusy={passwordManagerBusy} />}
          {ssh.auth === 'agent' && <><label className="form-field">Agent provider<select aria-label="SSH agent provider" value={ssh.agentSocketPath === '~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock' ? 'onepassword' : ssh.agentSocketPath ? 'custom' : 'default'} onChange={event => updateSsh({ agentSocketPath: event.target.value === 'onepassword' ? '~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock' : event.target.value === 'custom' ? '~/.ssh/agent.sock' : null })}><option value="default">Default OpenSSH agent</option><option value="onepassword">1Password SSH agent</option><option value="custom">Custom agent socket</option></select></label><label className="form-field">SSH agent socket<input placeholder="Default: SSH_AUTH_SOCK" value={ssh.agentSocketPath ?? ''} onChange={event => updateSsh({ agentSocketPath: event.target.value || null })} /></label><p className="credential-note">Uses the local SSH agent or selected socket. For 1Password, enable Settings &gt; Developer &gt; Use the SSH agent and approve its authentication prompt. Private keys remain in the agent.</p>{ssh.agentSocketPath === '~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock' && <><p className="credential-note" role="status">{providerStatus?.onepasswordAgentAvailable ? '1Password agent socket detected.' : 'Enable the SSH agent in 1Password. This feature works independently of 1Password CLI.'}</p><button type="button" className="subtle-button" onClick={() => void api.openPasswordManagerHelp('ssh')}>1Password SSH setup</button></>}</>}
          <details className="advanced-connection"><summary>Host verification</summary><label className="form-field">Known hosts file<input placeholder="~/.ssh/known_hosts" value={ssh.knownHostsPath ?? ''} onChange={event => updateSsh({ knownHostsPath: event.target.value || null })} /></label><label className="form-field">Trusted host key fingerprint<input placeholder="SHA256:…" value={ssh.hostKeyFingerprint ?? ''} onChange={event => updateSsh({ hostKeyFingerprint: event.target.value || null })} /></label></details>
        </fieldset><h3>SSL</h3><div className="form-row"><label className="form-field">TLS<select aria-label="TLS" value={config.tls} onChange={event => changeConfig({ ...config, tls: event.target.value as TlsMode })}><option value="prefer">Prefer TLS</option><option value="disable">Off — local or trusted network</option><option value="require">Required — encryption only</option><option value="verifyca">Verify server certificate</option><option value="verify">Verify certificate and hostname</option></select></label><label className="form-field">Root CA certificate<input placeholder="Path to a PEM or DER certificate" value={config.sslRootCert ?? ''} onChange={event => changeConfig({ ...config, sslRootCert: event.target.value || null })} /></label></div><p className="credential-note">Server keys are verified before authentication. New keys require your approval; changed keys block the connection. SSH passwords and key passphrases use their selected credential source.</p></div>}
        {selected && (selected.sourcePath || selected.sourceId) && <div className="source-origin"><span>DataGrip source: {selected.sourcePath ?? `Copied XML · ${selected.sourceId}`}</span>{selected.sourcePath && <button type="button" className="subtle-button" disabled={busy} onClick={() => requestAction(() => { void readImport(() => api.importDataGripFile(selected.sourcePath!)); })}><RefreshCw size={13} />Reload from DataGrip</button>}{selected.sourceId && <button type="button" className="subtle-button" disabled={operationBusy} onClick={() => requestAction(() => { void copySavedPasswords(selected); })}><ShieldCheck size={13} />Import saved passwords from DataGrip</button>}</div>}
        {selected?.sourceId && <p className="credential-note">Copies this data source’s saved database password and SSH credentials from DataGrip’s macOS Keychain entries into BirdSQL’s Keychain. Copied XML is matched to the original data source ID and connection settings. macOS may ask you to allow access.</p>}
        {warnings.length > 0 && <div className="import-warnings">{warnings.map((warning, index) => <p key={index}>{warning.replace(/^Blocking:\s*/, '')}</p>)}{blocking && <label><input type="checkbox" checked={reviewed} onChange={event => setReviewed(event.target.checked)} />I have adjusted this connection and handled unsupported settings separately.</label>}</div>}
        <p className="credential-note" role={providerBusy ? 'status' : undefined}>{providerBusy ? 'Approve or cancel the request in 1Password. BirdSQL waits up to 90 seconds.' : 'Apply saves credential references and stores manually entered passwords in macOS Keychain. Linked passwords are read only when connecting.'}</p>
        </fieldset>{(error || props.error) && <div className="connection-error" role="alert">{props.error || error}</div>}{notice && <p className="manager-notice" role="status">{notice}</p>}{credentialImport.length > 0 && <div className="manager-notice" role="status" aria-label="Saved password import results">{credentialImport.map(result => <div key={result.profileId}><strong>{result.name}</strong><p>{[result.databasePassword && 'database password', result.sshPassword && 'SSH password', result.sshPassphrase && 'SSH key passphrase'].filter(Boolean).length ? `Copied: ${[result.databasePassword && 'database password', result.sshPassword && 'SSH password', result.sshPassphrase && 'SSH key passphrase'].filter(Boolean).join(', ')}.` : 'No saved passwords were copied.'}</p>{result.warnings.map((warning, index) => <p key={index}>{warning}</p>)}</div>)}</div>}
        {hostKey && <div className="ssh-host-verification" role="region" aria-label="SSH host verification"><h4>Verify the SSH server key</h4><p>{hostKey.host}:{hostKey.port}</p><code>{hostKey.fingerprint}</code><label><input type="checkbox" checked={hostVerified} onChange={event => setHostVerified(event.target.checked)} />I verified this fingerprint with the server administrator.</label><button type="button" className="primary-button" disabled={!hostVerified || busy || props.connecting} onClick={() => { const pinned = { ...config, ssh: { ...ssh, hostKeyFingerprint: hostKey.fingerprint } }; setConfig(pinned); if (testedHostKey) void testConnection(pinned); else void save(true, pinned); }}><ShieldCheck size={14} />{testedHostKey ? 'Trust fingerprint and test' : 'Trust fingerprint and connect'}</button></div>}
        <div className="dialog-actions"><button type="button" className="subtle-button connection-test" disabled={operationBusy || urlPending || !!pendingAction || (blocking && !reviewed)} onClick={() => void testConnection()}>{testing ? <LoaderCircle className="spin" size={14} /> : <ShieldCheck size={14} />}{testing ? 'Testing…' : 'Test Connection'}</button><button type="button" className="subtle-button" disabled={operationBusy} onClick={requestClose}>Cancel</button><button type="button" className="subtle-button" disabled={busy || props.connecting || urlPending || !dirty || !!pendingAction} onClick={() => void save()}><Save size={14} />Apply</button><button type="submit" className="primary-button" disabled={busy || props.connecting || urlPending || !!pendingAction || (blocking && !reviewed)}>{busy || props.connecting ? <LoaderCircle className="spin" size={14} /> : <Database size={14} />}{props.connecting ? 'Connecting…' : providerBusy ? 'Authorizing…' : busy && !testing ? 'Applying…' : 'Connect'}</button></div>
      </form> : <div className="import-panel"><h3>Reuse your DataGrip connections</h3><p>Import PostgreSQL data sources from a project, an exported settings archive, or copied XML.</p><div className="import-methods"><button className="subtle-button" disabled={busy} onClick={() => void detect()}><Search size={15} />Find DataGrip configurations</button><button className="subtle-button" disabled={busy} onClick={() => void readImport(() => api.importDataGripFile())}><FolderOpen size={15} />Choose XML or ZIP…</button></div>
        {candidates.length > 0 && <div className="configuration-candidates">{candidates.map(candidate => <button key={candidate.path} disabled={busy} onClick={() => void readImport(() => api.importDataGripFile(candidate.path))}><FileInput size={16} /><span><strong>{candidate.label}</strong><small>{candidate.path}</small></span><em>{candidate.count} sources</em></button>)}</div>}
        <label className="form-field">Paste DataGrip XML<textarea aria-label="DataGrip XML" spellCheck={false} placeholder="DataGrip → Copy/Paste → Copy Data Source" value={xml} onChange={event => setXml(event.target.value)} /></label><button className="subtle-button" disabled={busy || !xml.trim()} onClick={() => void readImport(() => api.importDataGripXml(xml))}><FileInput size={14} />Preview copied XML</button>
        {preview && <div className="import-preview"><h4>Choose data sources to import</h4>{preview.sources.map(source => <label key={source.id}><input type="checkbox" checked={checked.has(source.id)} onChange={event => setChecked(previous => { const next = new Set(previous); if (event.target.checked) next.add(source.id); else next.delete(source.id); return next; })} /><span><strong>{source.config.name}</strong><small>{source.config.user || 'User required'}@{source.config.host}:{source.config.port}/{source.config.database}</small>{source.warnings.length > 0 && <small className="import-review-label">Review {source.warnings.length} setting{source.warnings.length === 1 ? '' : 's'} before connecting</small>}</span></label>)}<label><input type="checkbox" checked={includePasswords} disabled={busy} onChange={event => setIncludePasswords(event.target.checked)} />Include saved passwords from DataGrip</label><p className="credential-note">Copies only the selected sources’ database and SSH credentials from DataGrip’s macOS Keychain entries into BirdSQL’s Keychain. macOS may ask you to allow access. Exported settings may require the original DataGrip installation.</p>{preview.warnings.map((warning, index) => <p className="import-warning" key={index}>{warning}</p>)}<button className="primary-button" disabled={busy || checked.size === 0} onClick={() => void confirmImport()}><Download size={14} />Import selected ({checked.size})</button></div>}
        {busy && <div className="manager-progress"><LoaderCircle size={15} className="spin" />Reading configuration…</div>}{error && <div className="connection-error" role="alert">{error}</div>}{notice && <p className="manager-notice" role="status">{notice}</p>}
      </div>}
    </div></div>
    {pendingAction && <div className="connection-pending" role="alertdialog" aria-label={notice === 'Remove this saved data source?' ? 'Remove data source' : 'Unsaved data source changes'}><p>{notice === 'Remove this saved data source?' ? `Remove ${config.name || config.database}?` : `Apply changes to ${config.name || config.database} before continuing?`}</p>{(props.error || error) && <div className="connection-error" role="alert">{props.error || error}</div>}<div className="dialog-actions"><button autoFocus className="subtle-button" disabled={operationBusy} onClick={() => { setPendingAction(null); setNotice(''); }}>Cancel</button>{notice !== 'Remove this saved data source?' && <button className="subtle-button" disabled={operationBusy} onClick={() => { const action = pendingAction; setPendingAction(null); action(); }}>Discard</button>}<button className="primary-button" disabled={operationBusy} onClick={() => { const action = pendingAction; if (notice === 'Remove this saved data source?') { setPendingAction(null); action(); } else void save().then(ok => { if (ok) { setPendingAction(null); action(); } }); }}>{notice === 'Remove this saved data source?' ? 'Remove' : 'Apply changes'}</button></div></div>}
  </section></div>;
}
