import type { useWorkbenchState } from './useWorkbenchState';
import type { useWorkbenchProject } from './useWorkbenchProject';
import type { useWorkbenchAssistant } from './useWorkbenchAssistant';
import type { useDataSourceActions } from './useDataSourceActions';
import type { createResultActions } from './createResultActions';
import type { useConsoleExecution } from './useConsoleExecution';
import type { createEditorTabActions } from './createEditorTabActions';
import type { createDatabaseTools } from './createDatabaseTools';

export interface AppController {
  workspace: ReturnType<typeof useWorkbenchState>;
  projectScope: ReturnType<typeof useWorkbenchProject>;
  sqlAssistant: ReturnType<typeof useWorkbenchAssistant>;
  dataSources: ReturnType<typeof useDataSourceActions>;
  resultActions: ReturnType<typeof createResultActions>;
  queryExecution: ReturnType<typeof useConsoleExecution>;
  editorTabs: ReturnType<typeof createEditorTabActions>;
  databaseTools: ReturnType<typeof createDatabaseTools>;
  busy: boolean;
  paneNavigationDisabled: boolean;
  copyText(text: string): Promise<boolean>;
  readText(): Promise<string>;
  nextQuery(direction: number): void;
  command(id: string, fromMenu?: boolean): void;
}
