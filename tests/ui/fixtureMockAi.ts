import type {
  AiChatRequest,
  AiChatResponse,
  AiCloudConfig,
  AiInlineRequest,
  AiProvider,
} from '../../src/shared/ai';
import type { MockCommandHandler, MockFixtureState } from './fixtureMockApi';

export function installAiMockHandler() {
  const host = window as unknown as { __BIRDSQL_MOCK_HANDLERS__?: MockCommandHandler[] };
  host.__BIRDSQL_MOCK_HANDLERS__ ??= [];
  host.__BIRDSQL_MOCK_HANDLERS__.push(function handleAiCommand(
    command: string,
    args: Record<string, unknown> | undefined,
    state: MockFixtureState,
  ) {
    if (command === 'assistant_status')
      return { handled: true, value: structuredClone(state.assistant) };
    if (command === 'cancel_assistant') {
      if (state.aiInlinePending?.id === args?.requestId) {
        state.aiInlineCancels++;
        state.aiInlinePending?.reject('Operation canceled.');
        return { handled: true, value: undefined };
      }
      if (state.aiChatPending?.id === args?.requestId) {
        state.aiChatCancels++;
        if (!state.lateAiChatCancel) state.aiChatPending?.reject('Operation canceled.');
        return { handled: true, value: undefined };
      }
      state.assistantCancels++;
      if (
        state.assistantPending &&
        state.assistantPending.id === args?.requestId &&
        !state.lateAssistantCancel
      )
        state.assistantPending.reject('Operation canceled.');
      return { handled: true, value: undefined };
    }
    if (command === 'installed_assistant_status')
      return { handled: true, value: state.readInstalledAssistants() };
    if (command === 'configure_installed_assistant')
      return {
        handled: true,
        value: navigator.locks.request(state.installedKey, () => {
          const installedAssistants = state.readInstalledAssistants();
          if (args?.expectedRevision !== installedAssistants.revision)
            throw 'Assistant settings changed in another window.';
          const grant = installedAssistants.providers.find((item) => item.id === args?.provider);
          if (!grant || typeof args?.approved !== 'boolean') throw 'Invalid provider or grant.';
          if (grant.approved === args.approved) return installedAssistants;
          grant.approved = args.approved;
          grant.revision = ++installedAssistants.revision;
          localStorage.setItem(state.installedKey, JSON.stringify(installedAssistants));
          state.emitEvent('installed-assistants-changed', structuredClone(installedAssistants));
          return installedAssistants;
        }),
      };
    if (command === 'ai_cloud_status')
      return { handled: true, value: structuredClone(state.aiCloud) };
    if (command === 'configure_ai_cloud') {
      const config = args?.config as AiCloudConfig;
      if (config.enabled && !config.approvedForSqlSchema)
        throw {
          code: 'AI_CLOUD_CONSENT',
          message: 'Approve sending SQL and schema before enabling cloud AI.',
        };
      if (args?.expectedRevision !== state.aiCloud.revision)
        throw {
          message:
            'Cloud settings changed in another window. Reload the saved settings before saving your changes.',
        };
      const sameSessionTarget =
        config.baseUrl === state.aiCloud.config.baseUrl && !state.aiCloud.config.secretSource;
      const sessionKeyPresent =
        !config.secretSource &&
        (typeof args?.sessionApiKey === 'string'
          ? args.sessionApiKey.length > 0
          : sameSessionTarget && state.aiCloud.sessionKeyPresent);
      state.aiCloud = {
        config: structuredClone(config),
        sessionKeyPresent,
        revision: state.aiCloud.revision + 1,
      };
      localStorage.setItem('test-ai-cloud-config', JSON.stringify(config));
      return { handled: true, value: structuredClone(state.aiCloud) };
    }
    if (command === 'ai_inline') {
      return {
        handled: true,
        value: (async () => {
          state.aiInlineRequests.push(
            structuredClone(
              args as { requestId: string; provider: AiProvider; request: AiInlineRequest },
            ),
          );
          try {
            const text = state.holdAiInline
              ? await new Promise<string>((resolve, reject) => {
                  state.aiInlinePending = { id: String(args?.requestId), resolve, reject };
                })
              : state.aiInlineText;
            return { text, elapsedMs: 10, skipped: !text };
          } finally {
            state.aiInlinePending = null;
          }
        })(),
      };
    }
    if (command === 'ai_chat') {
      return {
        handled: true,
        value: (async () => {
          state.aiChatRequests.push(
            structuredClone(
              args as { requestId: string; provider: AiProvider; request: AiChatRequest },
            ),
          );
          try {
            return state.holdAiChat
              ? await new Promise<AiChatResponse>((resolve, reject) => {
                  state.aiChatPending = {
                    id: String(args?.requestId),
                    request: args?.request as AiChatRequest,
                    resolve,
                    reject,
                  };
                })
              : structuredClone({
                  ...state.aiChatResponse,
                  validated:
                    !!(args?.request as AiChatRequest).connectionId &&
                    !state.aiChatResponse.validationError,
                  contextTables: state.aiChatResponse.contextTables.length
                    ? state.aiChatResponse.contextTables
                    : (args?.request as AiChatRequest).tables,
                  schemaInspected: !!(args?.request as AiChatRequest).connectionId,
                  catalogTableCount: (args?.request as AiChatRequest).connectionId
                    ? state.metadata.tables.length
                    : null,
                });
          } finally {
            state.aiChatPending = null;
          }
        })(),
      };
    }
    if (command === 'remove_assistant_model') {
      const model = state.assistant.models.find((model) => model.id === args?.modelId)!;
      model.ready = false;
      model.present = false;
      model.phase = 'missing';
      model.downloaded = 0;
      state.emitEvent('assistant-status', state.assistant);
      return { handled: true, value: undefined };
    }
    if (command === 'download_assistant_model' || command === 'generate_query') {
      return {
        handled: true,
        value: (async () => {
          const model = state.assistant.models.find((model) => model.id === args?.modelId)!;
          state.assistant.busy = true;
          if (command === 'download_assistant_model') {
            state.assistantDownloads++;
            model.phase = 'downloading';
            model.downloaded = model.bytes / 2;
            state.emitEvent('assistant-status', state.assistant);
          } else {
            if (!model.ready) throw 'Download the model first.';
            state.assistantRequests.push(structuredClone(args ?? {}));
          }
          try {
            const sql = state.holdAssistant
              ? await new Promise<string>((resolve, reject) => {
                  state.assistantPending = { id: String(args?.requestId), resolve, reject };
                })
              : 'SELECT display_name FROM public.customers;';
            if (command === 'generate_query') {
              if (state.assistantValidationError) throw state.assistantValidationError;
              return {
                sql,
                modelId: model.id,
                elapsedMs: 24,
                validated: !!(args?.request as { connectionId?: string | null }).connectionId,
                contextTables: (
                  args?.request as {
                    automatic: boolean;
                    tables: unknown[];
                    connectionId: string | null;
                  }
                ).automatic
                  ? (args?.request as { connectionId: string | null }).connectionId
                    ? state.metadata.tables.slice(0, 2)
                    : []
                  : (args?.request as { tables: unknown[] }).tables,
              };
            }
            if (state.failAssistantDownload)
              throw 'The downloaded model failed checksum verification.';
            model.ready = true;
            model.present = true;
            model.phase = 'ready';
            model.downloaded = model.bytes;
            return undefined;
          } catch (error) {
            if (command === 'download_assistant_model') {
              model.phase = 'error';
              model.ready = false;
            }
            throw error;
          } finally {
            state.assistantPending = null;
            state.assistant.busy = false;
            state.emitEvent('assistant-status', state.assistant);
          }
        })(),
      };
    }
    return { handled: false };
  });
}
