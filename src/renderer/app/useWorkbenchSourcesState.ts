import { useRef, useState, type RefObject } from 'react';
import type {
  CatalogLoadRequest,
  ConnectionConfig,
  ImportedSource,
  ProjectSchemaCache,
  TableInfo,
} from '../../shared/types';
import { CatalogRequestQueue } from '../explorer/catalogCache';
import { useSourceCredentials } from '../connections/useSourceCredentials';
import { defaultConnection, type SourceRequest } from './workbenchActions';

export function useWorkbenchSourcesState(params: {
  projectGeneration: RefObject<number>;
  setStatusError: (message: string) => void;
}) {
  const { projectGeneration, setStatusError } = params;
  const [managerInitialTab, setManagerInitialTab] = useState<'general' | 'import'>('general');
  const [schemaCache, setSchemaCache] = useState<Record<string, ProjectSchemaCache>>({});
  const schemaCacheRef = useRef(schemaCache);
  schemaCacheRef.current = schemaCache;
  const catalogRequests = useRef(new CatalogRequestQueue());
  const catalogVersions = useRef(new Map<string, number>());
  const [catalogLoading, setCatalogLoading] = useState<
    Record<string, { sourceId: string; request: CatalogLoadRequest }>
  >({});
  const [catalogErrors, setCatalogErrors] = useState<
    Record<string, { sourceId: string; message: string }>
  >({});
  const sourceMutation = useRef(false);
  const [sourceSaving, setSourceSaving] = useState(false);
  const [sourceErrors, setSourceErrors] = useState<Record<string, string>>({});
  const sourceLoads = useRef(new Set<string>());
  const [loadingSources, setLoadingSources] = useState<string[]>([]);
  const pendingSourceRequest = useRef<SourceRequest | null>(null);
  const [sourceCredentials, setSourceCredentials] = useState<{
    sourceId: string;
    kind: SourceRequest['kind'] | 'execute';
    error: string;
    table?: TableInfo;
  } | null>(null);
  const [modal, setModal] = useState(false);
  const [config, setConfig] = useState<ConnectionConfig>(defaultConnection);
  const [profiles, setProfiles] = useState<ImportedSource[]>([]);
  const [managerId, setManagerId] = useState<string | null>(null);
  const profilesRef = useRef<ImportedSource[]>([]);
  const managerRequest = useRef(0);
  const [connectError, setConnectError] = useState('');
  const [sshHostKey, setSshHostKey] = useState<{
    host: string;
    port: number;
    fingerprint: string;
  } | null>(null);
  const credentials = useSourceCredentials(profilesRef, projectGeneration, (message) => {
    setConnectError(message);
    setStatusError(message);
  });

  return {
    managerInitialTab,
    setManagerInitialTab,
    schemaCache,
    setSchemaCache,
    schemaCacheRef,
    catalogRequests,
    catalogVersions,
    catalogLoading,
    setCatalogLoading,
    catalogErrors,
    setCatalogErrors,
    sourceMutation,
    sourceSaving,
    setSourceSaving,
    sourceErrors,
    setSourceErrors,
    sourceLoads,
    loadingSources,
    setLoadingSources,
    pendingSourceRequest,
    sourceCredentials,
    setSourceCredentials,
    modal,
    setModal,
    config,
    setConfig,
    profiles,
    setProfiles,
    managerId,
    setManagerId,
    profilesRef,
    managerRequest,
    connectError,
    setConnectError,
    sshHostKey,
    setSshHostKey,
    ...credentials,
  };
}
