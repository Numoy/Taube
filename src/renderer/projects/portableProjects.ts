import type { PortableProject, ProjectSqlFile, ProjectWorkspace } from '../../shared/types';
import { cleanProfiles } from './useWorkspace';

export function portableProject(
  project: ProjectWorkspace,
  preferences: Record<string, unknown>,
  files: ProjectSqlFile[] = [],
  aliases: Record<string, string> = {},
): PortableProject {
  const openPaths = new Set(
    project.tabs.flatMap((tab) => (tab.path ? [aliases[tab.path] ?? tab.path] : [])),
  );
  const extra = files.filter((file) => !openPaths.has(aliases[file.path] ?? file.path));
  if (project.tabs.length + extra.length > 256)
    throw new Error(
      'A portable project can contain up to 256 SQL documents. Reduce the included files before exporting.',
    );
  const sourceIds = new Set(project.profiles.map((source) => source.id));
  const tabIds = new Set(project.tabs.map((tab) => tab.id));
  if (sourceIds.size !== project.profiles.length || tabIds.size !== project.tabs.length)
    throw new Error('The project contains duplicate connection or SQL document identifiers.');
  if (project.tabs.some((tab) => tab.dataSourceId != null && !sourceIds.has(tab.dataSourceId)))
    throw new Error('A SQL document refers to a connection missing from the project.');
  if (project.tabs.length ? !tabIds.has(project.activeTabId) : project.activeTabId !== '')
    throw new Error('The active SQL document does not belong to the project.');
  const tabs = [
    ...project.tabs,
    ...extra.map((file) => ({
      id: crypto.randomUUID(),
      name: file.name.replace(/\.sql$/i, ''),
      sql: file.sql,
      savedSql: file.sql,
      path: null,
    })),
  ].map((tab) => ({
    ...tab,
    path: null,
    recoveredEdits: [],
    transactionInterrupted: false,
    pinnedResultRecipes: [],
    selectedPinnedResultId: null,
  }));
  return {
    format: 'birdsql-project',
    version: 1,
    preferences,
    project: {
      ...project,
      profiles: cleanProfiles(project.profiles).map((profile) => ({
        ...profile,
        sourceId: null,
        sourcePath: null,
        sshCredentialReference: null,
      })),
      tabs,
      history: [],
      schemaCache: {},
    },
  };
}

export function importedProject(packageValue: PortableProject, name: string): ProjectWorkspace {
  if (packageValue.format !== 'birdsql-project' || packageValue.version !== 1)
    throw new Error('This BirdSQL project format is not supported.');
  const project = portableProject(packageValue.project, {}).project;
  const sources = new Map(project.profiles.map((profile) => [profile.id, crypto.randomUUID()]));
  const sessions = new Map<string, string>();
  const tabs = project.tabs.map((tab) => {
    if (tab.databaseSessionId && !sessions.has(tab.databaseSessionId))
      sessions.set(tab.databaseSessionId, crypto.randomUUID());
    return {
      ...tab,
      id: crypto.randomUUID(),
      databaseSessionId: tab.databaseSessionId ? sessions.get(tab.databaseSessionId) : undefined,
      dataSourceId: tab.dataSourceId ? (sources.get(tab.dataSourceId) ?? null) : null,
    };
  });
  const activeIndex = project.tabs.findIndex((tab) => tab.id === project.activeTabId);
  return {
    ...project,
    id: crypto.randomUUID(),
    name: name.trim(),
    profiles: project.profiles.map((profile) => ({
      ...profile,
      id: sources.get(profile.id)!,
      warnings: [
        ...profile.warnings,
        'Imported project: credentials stay in the original Mac’s Keychain. Review credential references and local SSH/certificate paths on this Mac.',
      ],
    })),
    tabs,
    activeTabId: tabs[activeIndex]?.id ?? tabs[0]?.id ?? '',
  };
}

export function availableProjectName(name: string, projects: ProjectWorkspace[]): string {
  const used = new Set(projects.map((project) => project.name.toLocaleLowerCase()));
  if (!used.has(name.toLocaleLowerCase())) return name;
  for (let index = 2; ; index++) {
    const suffix = ` (${index})`;
    const candidate =
      Array.from(name)
        .slice(0, 120 - suffix.length)
        .join('') + suffix;
    if (!used.has(candidate.toLocaleLowerCase())) return candidate;
  }
}
