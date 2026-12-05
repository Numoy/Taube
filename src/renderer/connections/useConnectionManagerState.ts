import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useDialogFocus } from '../components/useDialogFocus';
import { secretSourceError } from './SecretInput';
import { connectionErrorText } from './connection';
import { connectionEndpointError } from './connectionProviders';
import type {
  ConfigurationCandidate,
  ConnectionConfig,
  DataGripCredentialImportStatus,
  ImportResult,
  ImportedSource,
  PasswordManagerStatus,
  Reply,
  SecretSource,
  SshConfig,
} from '../../shared/types';

export interface ConnectionManagerProps {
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

export function useConnectionManagerState(props: ConnectionManagerProps) {
  const [providerStatus, setProviderStatus] = useState<PasswordManagerStatus | null>(null);
  const [config, setConfig] = useState(props.initialConfig);
  const [selectedId, setSelectedId] = useState(props.initialProfileId);
  const [tab, setTab] = useState<'general' | 'ssh' | 'import'>(props.initialTab ?? 'general');
  useEffect(() => {
    if (
      tab !== 'ssh' ||
      !config.ssh?.enabled ||
      config.ssh.auth !== 'agent' ||
      config.ssh.agentSocketPath !==
        '~/Library/Group Containers/2BUA8C4S2C.com.1password/t/agent.sock'
    )
      return;
    let active = true;
    void api.passwordManagerStatus(true).then((reply) => {
      if (active && reply.ok) setProviderStatus(reply.value);
    });
    return () => {
      active = false;
    };
  }, [tab, config.ssh?.enabled, config.ssh?.auth, config.ssh?.agentSocketPath]);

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
  useEffect(() => {
    if (!urlPending)
      setError((current) =>
        current === 'Use or clear the pasted connection string before saving these settings.'
          ? ''
          : current,
      );
  }, [urlPending]);
  const [notice, setNotice] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const [hostVerified, setHostVerified] = useState(false);
  const [savedConfig, setSavedConfig] = useState(() => JSON.stringify(props.initialConfig));
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);
  const [filter, setFilter] = useState('');
  const [testing, setTesting] = useState(false);
  const [testedHostKey, setTestedHostKey] = useState<{
    host: string;
    port: number;
    fingerprint: string;
  } | null>(null);
  const operationBusy = busy || props.connecting;
  const dirty = JSON.stringify(config) !== savedConfig;

  function changeConfig(next: ConnectionConfig) {
    setTestedHostKey(null);
    setConfig(next);
    setError('');
    setNotice('');
    setCredentialImport([]);
    props.onClearError();
  }
  function requestAction(action: () => void) {
    if (operationBusy || pendingAction) return;
    if (dirty) setPendingAction(() => action);
    else action();
  }
  function requestClose() {
    requestAction(props.onClose);
  }

  const dialog = useDialogFocus<HTMLElement>(true, {
    scopeSelector: pendingAction ? '.connection-pending' : undefined,
    onEscape: () => {
      if (pendingAction) {
        setPendingAction(null);
        setNotice('');
      } else requestClose();
    },
  });
  const hostInput = useRef<HTMLInputElement>(null);
  const visibleProfiles = props.profiles.filter((profile) =>
    profile.config.name.toLowerCase().includes(filter.toLowerCase()),
  );

  const ssh: SshConfig = config.ssh ?? {
    enabled: false,
    host: '',
    port: 22,
    user: '',
    auth: 'agent',
    privateKey: null,
    password: '',
    passphrase: '',
    knownHostsPath: null,
    hostKeyFingerprint: null,
  };
  const candidateHostKey = testedHostKey ?? props.sshHostKey;
  const hostKey =
    candidateHostKey?.host === ssh.host && candidateHostKey?.port === ssh.port
      ? candidateHostKey
      : null;

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function updateSsh(patch: Partial<SshConfig>) {
    const nextSsh = { ...ssh, ...patch };
    const sources = { ...config.credentialSources };
    if ((!nextSsh.enabled || nextSsh.auth !== 'password') && secretSourceError(sources.sshPassword))
      delete sources.sshPassword;
    if ((!nextSsh.enabled || nextSsh.auth !== 'key') && secretSourceError(sources.sshPassphrase))
      delete sources.sshPassphrase;
    changeConfig({
      ...config,
      credentialSources: Object.values(sources).some(Boolean) ? sources : null,
      ssh: nextSsh,
    });
    setHostVerified(false);
    props.onClearError();
  }
  function passwordManagerBusy(value: boolean) {
    setBusy(value);
    setProviderBusy(value);
  }
  function updateSecret(
    field: 'databasePassword' | 'sshPassword' | 'sshPassphrase',
    password: string,
    source: SecretSource | null,
  ) {
    const sources = { ...config.credentialSources, [field]: source };
    const credentialSources = Object.values(sources).some(Boolean) ? sources : null;
    const next = {
      ...config,
      credentialSources,
      ...(field === 'databasePassword'
        ? { password }
        : {
            ssh: { ...ssh, ...(field === 'sshPassword' ? { password } : { passphrase: password }) },
          }),
    };
    changeConfig(next);
    if (!source && config.credentialSources?.[field] && selectedId) {
      const activeId = selectedId;
      setBusy(true);
      void api
        .loadCredentials(activeId, next)
        .then((reply) => {
          if (!mounted.current) return;
          if (!reply.ok) {
            setNotice(
              'Enter a password for the selected target. Its previous Keychain entry was retained.',
            );
            return;
          }
          const restored =
            field === 'databasePassword'
              ? reply.value.password
              : field === 'sshPassword'
                ? reply.value.sshPassword
                : reply.value.sshPassphrase;
          setConfig((previous) =>
            JSON.stringify(previous) === JSON.stringify(next)
              ? {
                  ...previous,
                  ...(field === 'databasePassword'
                    ? { password: restored }
                    : {
                        ssh: {
                          ...ssh,
                          ...(field === 'sshPassword'
                            ? { password: restored }
                            : { passphrase: restored }),
                        },
                      }),
                }
              : previous,
          );
        })
        .finally(() => {
          if (mounted.current) setBusy(false);
        });
    }
  }

  const selected = props.profiles.find((profile) => profile.id === selectedId);
  const warnings = selected?.warnings ?? [];
  const blocking = warnings.some((warning) => warning.startsWith('Blocking:'));

  async function choose(profile: ImportedSource, manageBusy = true) {
    if (manageBusy) setBusy(true);
    try {
      const next = await props.onChoose(profile.id);
      if (!next) {
        setError('Could not load this data source’s passwords from macOS Keychain.');
        return;
      }
      setTestedHostKey(null);
      setSelectedId(profile.id);
      setConfig(next);
      setSavedConfig(JSON.stringify(next));
      props.onClearError();
      setHostVerified(false);
      setReviewed(false);
      setError('');
      setNotice('');
      setCredentialImport([]);
      setTab('general');
    } finally {
      if (manageBusy) setBusy(false);
    }
  }
  function startNew() {
    const next: ConnectionConfig = {
      name: '',
      host: 'localhost',
      port: 5432,
      database: 'postgres',
      user: 'postgres',
      password: '',
      tls: 'prefer',
    };
    props.onClearError();
    setTestedHostKey(null);
    setHostVerified(false);
    setSelectedId(null);
    setConfig(next);
    setSavedConfig(JSON.stringify(next));
    setReviewed(false);
    setError('');
    setNotice('');
    setCredentialImport([]);
    setTab('general');
  }
  function profileForSave(nextConfig = config): ImportedSource {
    return {
      id: selectedId ?? `local:${crypto.randomUUID()}`,
      config: { ...nextConfig, name: nextConfig.name.trim() || nextConfig.database },
      sourcePath: selected?.sourcePath ?? null,
      sourceId: selected?.sourceId ?? null,
      sshImportState: selected?.sshImportState,
      sshCredentialReference: selected?.sshCredentialReference,
      warnings: reviewed
        ? warnings.filter((warning) => !warning.startsWith('Blocking:'))
        : warnings,
      requiresPassword: !nextConfig.password && !nextConfig.credentialSources?.databasePassword,
    };
  }
  function validate(nextConfig: ConnectionConfig, connectingAfter: boolean) {
    for (const [field, source] of Object.entries(nextConfig.credentialSources ?? {})) {
      const message = secretSourceError(source);
      if (message) {
        setError(message);
        setTab(field === 'databasePassword' ? 'general' : 'ssh');
        return false;
      }
    }
    if (blocking && !reviewed && connectingAfter) {
      setError('Review the imported settings before connecting.');
      return false;
    }
    if (!nextConfig.host.trim() || !nextConfig.database.trim() || !nextConfig.user.trim()) {
      setError('Enter a host, database, and user.');
      setTab('general');
      return false;
    }
    if (!Number.isInteger(nextConfig.port) || nextConfig.port < 1 || nextConfig.port > 65535) {
      setError('Enter a database port from 1 to 65535.');
      setTab('general');
      return false;
    }
    const endpointError = connectionEndpointError(nextConfig);
    if (connectingAfter && endpointError) {
      setError(endpointError);
      setTab('general');
      return false;
    }
    if (
      nextConfig.ssh?.enabled &&
      (!Number.isInteger(nextConfig.ssh.port) ||
        nextConfig.ssh.port < 1 ||
        nextConfig.ssh.port > 65535)
    ) {
      setError('Enter an SSH port from 1 to 65535.');
      setTab('ssh');
      return false;
    }
    if (nextConfig.ssh?.enabled && (!nextConfig.ssh.host.trim() || !nextConfig.ssh.user.trim())) {
      setError('Enter an SSH host and username.');
      setTab('ssh');
      return false;
    }
    if (
      nextConfig.ssh?.enabled &&
      nextConfig.ssh.auth === 'key' &&
      !nextConfig.ssh.privateKey?.trim()
    ) {
      setError('Choose an SSH private key.');
      setTab('ssh');
      return false;
    }
    return true;
  }
  async function testConnection(nextConfig = config) {
    if (operationBusy || urlPending) return;
    setError('');
    setNotice('');
    props.onClearError();
    if (!validate(nextConfig, true)) return;
    setBusy(true);
    setTesting(true);
    setTestedHostKey(null);
    try {
      const result = await api.testConnection(nextConfig);
      if (result.ok)
        setNotice(
          `Connection successful. PostgreSQL ${result.value.serverVersion} · ${result.value.database} · ${result.value.user}`,
        );
      else {
        setError(connectionErrorText(result.error, nextConfig));
        if (
          result.error.code === 'SSH_HOST_KEY_UNKNOWN' &&
          result.error.detail &&
          /^SHA256:[A-Za-z0-9+/]+={0,2}$/.test(result.error.detail) &&
          nextConfig.ssh?.enabled
        ) {
          setTestedHostKey({
            host: nextConfig.ssh.host,
            port: nextConfig.ssh.port,
            fingerprint: result.error.detail,
          });
          setHostVerified(false);
        }
      }
    } finally {
      setBusy(false);
      setTesting(false);
    }
  }
  async function save(connectAfter = false, nextConfig = config): Promise<boolean> {
    if (operationBusy) return false;
    if (urlPending) {
      setError('Use or clear the pasted connection string before saving these settings.');
      return false;
    }
    setError('');
    setNotice('');
    props.onClearError();
    if (!validate(nextConfig, connectAfter)) return false;
    const profile = profileForSave(nextConfig);
    setBusy(true);
    try {
      if (!(await props.onSave(profile))) {
        setError('Could not save the data source.');
        return false;
      }
      setSelectedId(profile.id);
      setConfig(profile.config);
      setSavedConfig(JSON.stringify(profile.config));
      if (connectAfter) return await props.onConnect(profile.config, profile.id);
      else
        setNotice(
          'Data source saved. Linked credentials are resolved when connecting; manually entered passwords are stored in macOS Keychain.',
        );
      return true;
    } finally {
      setBusy(false);
    }
  }
  async function readImport(operation: () => ReturnType<typeof api.importDataGripFile>) {
    setBusy(true);
    setError('');
    setNotice('');
    props.onClearError();
    try {
      const result = await operation();
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      if (!result.value) return;
      setPreview(result.value);
      setChecked(new Set(result.value.sources.map((source) => source.id)));
      setTab('import');
      if (!result.value.sources.length)
        setNotice('No supported PostgreSQL data sources were found in this configuration.');
    } finally {
      setBusy(false);
    }
  }
  async function detect() {
    setBusy(true);
    setError('');
    setNotice('');
    props.onClearError();
    try {
      const result = await api.discoverDataGrip();
      if (result.ok) {
        setCandidates(result.value ?? []);
        if (!result.value?.length)
          setNotice('No DataGrip data-source files found. Choose a file or paste copied XML.');
      } else setError(result.error.message);
    } finally {
      setBusy(false);
    }
  }
  async function confirmImport() {
    if (!preview) return;
    setBusy(true);
    setError('');
    const selection = preview.sources.filter((source) => checked.has(source.id));
    try {
      if (!(await props.onImport(selection))) {
        setError('Could not save the imported data sources.');
        return;
      }
      const ids = selection.filter((source) => source.sourceId).map((source) => source.id);
      const copied = includePasswords && ids.length ? await props.onImportCredentials(ids) : null;
      setPreview(null);
      setTab('general');
      if (selection[0]) await choose(selection[0], false);
      setNotice(
        `Imported ${selection.length} data source${selection.length === 1 ? '' : 's'}.${includePasswords && !ids.length ? ' Saved password import requires a DataGrip data source ID.' : ' Review the settings before connecting.'}`,
      );
      if (copied?.ok) setCredentialImport(copied.value);
      else if (copied)
        setError(
          `Settings imported. Saved passwords could not be copied: ${copied.error.message} Retry using Import saved passwords from DataGrip.`,
        );
    } finally {
      setBusy(false);
    }
  }
  async function copySavedPasswords(profile: ImportedSource) {
    setBusy(true);
    setError('');
    setNotice('');
    setCredentialImport([]);
    props.onClearError();
    try {
      const copied = await props.onImportCredentials([profile.id]);
      await choose(profile, false);
      if (copied.ok) setCredentialImport(copied.value);
      else
        setError(
          `Saved passwords could not be copied: ${copied.error.message} Your existing settings and saved passwords were retained.`,
        );
    } finally {
      setBusy(false);
    }
  }

  return {
    providerStatus,
    config,
    selectedId,
    tab,
    setTab,
    xml,
    setXml,
    candidates,
    preview,
    includePasswords,
    setIncludePasswords,
    credentialImport,
    checked,
    setChecked,
    busy,
    providerBusy,
    urlPending,
    setUrlPending,
    error,
    setError,
    notice,
    setNotice,
    reviewed,
    setReviewed,
    hostVerified,
    setHostVerified,
    pendingAction,
    setPendingAction,
    filter,
    setFilter,
    testing,
    testedHostKey,
    dialog,
    hostInput,
    operationBusy,
    dirty,
    visibleProfiles,
    ssh,
    hostKey,
    selected,
    warnings,
    blocking,
    changeConfig,
    requestAction,
    requestClose,
    updateSsh,
    passwordManagerBusy,
    updateSecret,
    choose,
    startNew,
    testConnection,
    save,
    readImport,
    detect,
    confirmImport,
    copySavedPasswords,
    duplicateSelected: () =>
      requestAction(() => {
        setSelectedId(null);
        changeConfig({ ...config, name: `${config.name || config.database} copy` });
        setSavedConfig('');
        setReviewed(false);
        setError('');
        setNotice('');
        props.onClearError();
      }),
    requestRemoveSelected: () =>
      requestAction(() => {
        setPendingAction(() => () => {
          setBusy(true);
          void props
            .onRemove(selectedId!)
            .then((ok) => {
              if (ok) startNew();
              else setError('Could not remove the data source.');
            })
            .finally(() => setBusy(false));
        });
        setNotice('Remove this saved data source?');
      }),
    trustHostKey: () => {
      if (!hostKey) return;
      const pinned = {
        ...config,
        ssh: { ...ssh, hostKeyFingerprint: hostKey.fingerprint },
      };
      setConfig(pinned);
      if (testedHostKey) void testConnection(pinned);
      else void save(true, pinned);
    },
  };
}
