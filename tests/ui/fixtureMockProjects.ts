import type {
  ConnectionConfig,
  CredentialSecrets,
  ProjectWorkspace,
  WorkspaceState,
} from '../../src/shared/types';
import type { MockCommandHandler, MockFixtureState } from './fixtureMockApi';

export function installProjectMockHandler() {
  const host = window as unknown as { __BIRDSQL_MOCK_HANDLERS__?: MockCommandHandler[] };
  host.__BIRDSQL_MOCK_HANDLERS__ ??= [];
  host.__BIRDSQL_MOCK_HANDLERS__.push(function handleProjectCommand(
    command: string,
    args: Record<string, unknown> | undefined,
    state: MockFixtureState,
  ) {
    if (command === 'load_workspace') return { handled: true, value: state.boundWorkspace() };
    if (command === 'save_workspace') {
      return {
        handled: true,
        value: (async () => {
          if (state.failWorkspaceSave) throw 'Disk is full';
          if (state.holdSaves)
            await new Promise<void>((resolve) => state.saveWaiters.push(resolve));
          const incoming = args?.workspace as WorkspaceState;
          const workspace = state.readWorkspace();
          const project = incoming.projects.find((item) => item.id === incoming.activeProjectId);
          if (!project) throw 'No active project was supplied.';
          if (project.id !== state.currentProjectId)
            throw 'This project belongs to a different window.';
          const current = workspace.projects.find((item) => item.id === state.currentProjectId)!;
          const clean = JSON.parse(JSON.stringify(project)) as ProjectWorkspace;
          clean.name = current.name;
          for (const profile of clean.profiles) {
            profile.config.password = '';
            if (profile.config.ssh) {
              profile.config.ssh.password = '';
              profile.config.ssh.passphrase = '';
            }
          }
          workspace.projects = workspace.projects.map((item) =>
            item.id === clean.id ? clean : item,
          );
          state.saveStore(workspace);
          return state.boundWorkspace();
        })(),
      };
    }
    if (command === 'create_project') {
      if (state.failDisconnect && !args?.separateWindow) throw 'Disconnect failed';
      const workspace = state.readWorkspace();
      const project = args?.project as ProjectWorkspace;
      workspace.projects.push(project);
      if (!args?.separateWindow) {
        state.disconnects++;
        state.currentProjectId = project.id;
        workspace.activeProjectId = project.id;
      }
      state.saveStore(workspace);
      if (args?.separateWindow && !state.failProjectWindow) {
        state.openedWindows.push(project.id);
        const owners = state.readOwners();
        owners[`project-${project.id}`] = project.id;
        localStorage.setItem('test-window-owners', JSON.stringify(owners));
      }
      return {
        handled: true,
        value: {
          workspace: state.boundWorkspace(),
          windowWarning:
            args?.separateWindow && state.failProjectWindow
              ? 'The project window could not be opened: window service unavailable.'
              : null,
        },
      };
    }
    if (command === 'open_project_window') {
      if (state.failProjectWindow)
        throw 'The project window could not be opened: window service unavailable.';
      state.openedWindows.push(String(args?.id));
      const owners = state.readOwners();
      if (!Object.values(owners).includes(String(args?.id))) {
        owners[`project-${args?.id}`] = String(args?.id);
        localStorage.setItem('test-window-owners', JSON.stringify(owners));
      }
      return { handled: true, value: state.boundWorkspace() };
    }
    if (command === 'switch_project') {
      const id = String(args?.id);
      if (
        Object.entries(state.readOwners()).some(
          ([label, project]) => label !== state.windowLabel && project === id,
        )
      ) {
        state.openedWindows.push(id);
        return { handled: true, value: null };
      }
      if (state.failDisconnect) throw 'Disconnect failed';
      state.disconnects++;
      const workspace = state.readWorkspace();
      state.currentProjectId = id;
      workspace.activeProjectId = id;
      state.saveStore(workspace);
      return { handled: true, value: state.boundWorkspace() };
    }
    if (command === 'rename_project') {
      const workspace = state.readWorkspace();
      workspace.projects.find((project) => project.id === state.currentProjectId)!.name = String(
        args?.name,
      );
      state.saveStore(workspace);
      return { handled: true, value: state.boundWorkspace() };
    }
    if (command === 'remove_project') {
      const workspace = state.readWorkspace();
      workspace.projects = workspace.projects.filter(
        (project) => project.id !== state.currentProjectId,
      );
      const next = workspace.projects.find(
        (project) => !Object.values(state.readOwners()).includes(project.id),
      );
      workspace.activeProjectId = next?.id ?? workspace.projects[0].id;
      state.saveStore(workspace);
      if (!next) return { handled: true, value: null };
      state.currentProjectId = next.id;
      return { handled: true, value: state.boundWorkspace() };
    }
    if (command === 'request_quit') {
      localStorage.setItem('test-shutdown-id', crypto.randomUUID());
      localStorage.setItem('test-quit-request', crypto.randomUUID());
      state.emitEvent('workspace-quit');
      return { handled: true, value: undefined };
    }
    if (command === 'quit_ready') {
      state.shutdownCalls.push({ command, args });
      const request = localStorage.getItem('test-shutdown-id');
      if (!request || (args?.requestId !== undefined && String(args.requestId) !== request))
        return { handled: true, value: undefined };
      if (!args?.saved) {
        localStorage.removeItem('test-shutdown-id');
        if (localStorage.getItem('test-install-update') === 'true') {
          localStorage.setItem('test-install-update', 'false');
          state.setUpdate({
            phase: 'ready',
            error:
              'Installation canceled. Finish open operations and transactions before trying again.',
          });
        }
        localStorage.setItem('test-quit-cancelled', crypto.randomUUID());
        state.emitEvent('workspace-quit-cancelled');
        return { handled: true, value: undefined };
      }
      localStorage.setItem(`test-quit-ack-${state.windowLabel}`, request);
      state.completeShutdown();
      return { handled: true, value: undefined };
    }
    if (['load_credentials', 'save_credentials', 'delete_credentials'].includes(command)) {
      return {
        handled: true,
        value: (async () => {
          if (state.failCredentials)
            throw {
              message:
                'macOS Keychain is locked or access was denied. Unlock your login keychain and retry.',
              code: 'KEYCHAIN_ACCESS_FAILED',
            };
          const id = String(args?.profileId);
          const key = `${state.currentProjectId}:${id}`;
          const store = JSON.parse(sessionStorage.getItem('test-keychain') ?? '{}') as Record<
            string,
            { config: ConnectionConfig; secrets: CredentialSecrets }
          >;
          if (command === 'delete_credentials') {
            state.credentialDeletes.push(id);
            delete store[key];
            sessionStorage.setItem('test-keychain', JSON.stringify(store));
            return undefined;
          }
          const config = args?.config as ConnectionConfig;
          if (command === 'save_credentials') {
            const secrets = { ...(args?.secrets as CredentialSecrets) };
            const previous = state.matchingSecrets(store[key], config);
            if (config.credentialSources?.databasePassword) secrets.password = previous.password;
            if (config.credentialSources?.sshPassword) secrets.sshPassword = previous.sshPassword;
            if (config.credentialSources?.sshPassphrase)
              secrets.sshPassphrase = previous.sshPassphrase;
            store[key] = { config, secrets };
            state.credentialSaves.push({ profileId: id, config, secrets });
            sessionStorage.setItem('test-keychain', JSON.stringify(store));
            return undefined;
          }
          state.credentialLoads.push(id);
          if (state.holdCredentialLoads)
            await new Promise<void>((resolve) => state.credentialWaiters.push(resolve));
          const secrets = state.matchingSecrets(store[key], config);
          if (config.credentialSources?.databasePassword) secrets.password = '';
          if (config.credentialSources?.sshPassword) secrets.sshPassword = '';
          if (config.credentialSources?.sshPassphrase) secrets.sshPassphrase = '';
          return secrets;
        })(),
      };
    }
    if (command === 'import_datagrip_credentials') {
      const ids = args?.profileIds as string[];
      state.dataGripCredentialImports.push(ids);
      if (state.dataGripCredentialMode === 'denied')
        throw {
          message: 'macOS Keychain access was denied. Allow access and retry.',
          code: 'DATAGRIP_KEYCHAIN_ACCESS_DENIED',
        };
      const profiles = state
        .readWorkspace()
        .projects.find((project) => project.id === state.currentProjectId)!.profiles;
      const store = JSON.parse(sessionStorage.getItem('test-keychain') ?? '{}') as Record<
        string,
        { config: ConnectionConfig; secrets: CredentialSecrets }
      >;
      const statuses = ids.map((id) => {
        const source = profiles.find((profile) => profile.id === id)!;
        const key = `${state.currentProjectId}:${id}`;
        const secrets = state.matchingSecrets(store[key], source.config);
        const databasePassword =
          state.dataGripCredentialMode === 'database' || state.dataGripCredentialMode === 'all';
        const sshPassword =
          state.dataGripCredentialMode === 'all' &&
          source.config.ssh?.enabled &&
          source.config.ssh.auth === 'password';
        const sshPassphrase =
          state.dataGripCredentialMode === 'all' &&
          source.config.ssh?.enabled &&
          source.config.ssh.auth === 'key';
        if (databasePassword) secrets.password = 'owned migrated database password';
        if (sshPassword) secrets.sshPassword = 'owned migrated SSH password';
        if (sshPassphrase) secrets.sshPassphrase = 'owned migrated SSH passphrase';
        if (databasePassword || sshPassword || sshPassphrase)
          store[key] = { config: source.config, secrets };
        return {
          profileId: id,
          name: source.config.name,
          databasePassword,
          sshPassword: !!sshPassword,
          sshPassphrase: !!sshPassphrase,
          warnings:
            state.dataGripCredentialMode === 'unresolved'
              ? [
                  'The original DataGrip source could not be matched by ID and connection settings. No credentials were copied; existing BirdSQL passwords were retained.',
                ]
              : state.dataGripCredentialMode === 'missing'
                ? [
                    'No matching saved DataGrip passwords were found. Existing BirdSQL passwords were retained.',
                  ]
                : state.dataGripCredentialMode === 'database' && source.config.ssh?.enabled
                  ? ['No matching saved SSH credential was found.']
                  : [],
        };
      });
      sessionStorage.setItem('test-keychain', JSON.stringify(store));
      return { handled: true, value: statuses };
    }
    if (command === 'load_profiles')
      return { handled: true, value: JSON.parse(localStorage.getItem('test-profiles') ?? '[]') };
    if (command === 'save_profiles') {
      const profiles = (
        args?.profiles as {
          config: { password: string; ssh?: { password: string; passphrase: string } | null };
        }[]
      ).map((profile) => ({
        ...profile,
        config: {
          ...profile.config,
          password: '',
          ssh: profile.config.ssh ? { ...profile.config.ssh, password: '', passphrase: '' } : null,
        },
      }));
      localStorage.setItem('test-profiles', JSON.stringify(profiles));
      return { handled: true, value: profiles };
    }
    return { handled: false };
  });
}
