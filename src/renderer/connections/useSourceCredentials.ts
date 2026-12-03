import { useRef, useState, type RefObject } from 'react';
import type {
  ConnectionConfig,
  CredentialSecrets,
  ImportedSource,
  Reply,
} from '../../shared/types';
import { api } from '../api';
import { quoteIdentifier } from '../editor/completion';
import { serverIdentity } from './connectionIdentity';

export function consoleSearchPath(config: ConnectionConfig, schemaName?: string | null) {
  return schemaName ? quoteIdentifier(schemaName) : (config.searchPath ?? null);
}

export function useSourceCredentials(
  profiles: RefObject<ImportedSource[]>,
  projectGeneration: RefObject<number>,
  onError: (message: string) => void,
) {
  const cache = useRef(new Map<string, { target: string; secrets: CredentialSecrets }>());
  const requests = useRef(new Map<string, { target: string; result: Promise<boolean> }>());
  const [loadingCredentials, setLoadingCredentials] = useState(0);

  function resetCredentials() {
    cache.current.clear();
    requests.current.clear();
    setLoadingCredentials(0);
  }

  function invalidateCredentials(id: string) {
    cache.current.delete(id);
    requests.current.delete(id);
  }

  function cachedCredentials(source: ImportedSource) {
    const entry = cache.current.get(source.id);
    return entry?.target === serverIdentity(source.config) ? entry.secrets : undefined;
  }

  function rememberedCredentials(source: ImportedSource): CredentialSecrets {
    return cachedCredentials(source) ?? { password: '', sshPassword: '', sshPassphrase: '' };
  }

  function savedProfileConfig(source: ImportedSource): ConnectionConfig {
    const secrets = cachedCredentials(source);
    const ssh = source.config.ssh;
    return {
      ...source.config,
      password: secrets?.password ?? '',
      ssh:
        ssh && secrets
          ? { ...ssh, password: secrets.sshPassword, passphrase: secrets.sshPassphrase }
          : (ssh ?? null),
    };
  }

  function sourceConfig(source: ImportedSource, schemaName?: string | null): ConnectionConfig {
    return {
      ...savedProfileConfig(source),
      searchPath: consoleSearchPath(source.config, schemaName),
    };
  }

  function isCurrentTarget(id: string, target: string) {
    return profiles.current.some(
      (profile) => profile.id === id && serverIdentity(profile.config) === target,
    );
  }

  function requestCredentials(
    id: string,
    target: string,
    perform: () => Promise<Reply<CredentialSecrets>>,
  ) {
    const generation = projectGeneration.current;
    const result: Promise<boolean> = perform()
      .then((response) => {
        if (
          generation !== projectGeneration.current ||
          requests.current.get(id)?.result !== result ||
          !isCurrentTarget(id, target)
        )
          return false;
        if (!response.ok) {
          onError(response.error.message);
          return false;
        }
        cache.current.set(id, { target, secrets: response.value });
        return true;
      })
      .finally(() => {
        if (requests.current.get(id)?.result === result) requests.current.delete(id);
      });
    requests.current.set(id, { target, result });
    return result;
  }

  async function ensureCredentials(source: ImportedSource) {
    const target = serverIdentity(source.config);
    if (!isCurrentTarget(source.id, target)) return false;
    const pending = requests.current.get(source.id);
    if (pending?.target === target) return pending.result;
    if (cache.current.get(source.id)?.target === target) return true;
    invalidateCredentials(source.id);
    const generation = projectGeneration.current;
    setLoadingCredentials((value) => value + 1);
    try {
      return await requestCredentials(source.id, target, () =>
        api.loadCredentials(source.id, source.config),
      );
    } finally {
      if (generation === projectGeneration.current) setLoadingCredentials((value) => value - 1);
    }
  }

  async function storeCredentials(source: ImportedSource, secrets: CredentialSecrets) {
    const target = serverIdentity(source.config);
    if (!isCurrentTarget(source.id, target)) return false;
    const ssh = source.config.ssh;
    const stored = {
      password: secrets.password,
      sshPassword: ssh?.enabled && ssh.auth === 'password' ? secrets.sshPassword : '',
      sshPassphrase: ssh?.enabled && ssh.auth === 'key' ? secrets.sshPassphrase : '',
    };
    return requestCredentials(source.id, target, async () => {
      const response = await api.saveCredentials(source.id, source.config, stored);
      return response.ok ? { ok: true, value: stored } : response;
    });
  }

  async function importProfileCredentials(source: ImportedSource) {
    invalidateCredentials(source.id);
    if (!(await ensureCredentials(source))) return false;
    const { password, ssh } = source.config;
    if (!password && !ssh?.password && !ssh?.passphrase) return true;
    const saved = rememberedCredentials(source);
    return storeCredentials(source, {
      password: password || saved.password,
      sshPassword: ssh?.password || saved.sshPassword,
      sshPassphrase: ssh?.passphrase || saved.sshPassphrase,
    });
  }

  async function importDataGripCredentials(ids: string[]) {
    const generation = projectGeneration.current;
    setLoadingCredentials((value) => value + 1);
    try {
      const response = await api.importDataGripCredentials(ids);
      if (generation !== projectGeneration.current)
        return {
          ok: false as const,
          error: { message: 'The project changed while importing saved passwords.' },
        };
      for (const id of ids) {
        invalidateCredentials(id);
        const source = profiles.current.find((profile) => profile.id === id);
        if (source && !(await ensureCredentials(source)))
          return {
            ok: false as const,
            error: {
              message:
                'Settings were retained, but BirdSQL could not reload passwords from macOS Keychain. Retry importing saved passwords.',
            },
          };
      }
      return response;
    } finally {
      if (generation === projectGeneration.current) setLoadingCredentials((value) => value - 1);
    }
  }

  return {
    loadingCredentials,
    resetCredentials,
    invalidateCredentials,
    ensureCredentials,
    storeCredentials,
    rememberedCredentials,
    savedProfileConfig,
    sourceConfig,
    importProfileCredentials,
    importDataGripCredentials,
  };
}
