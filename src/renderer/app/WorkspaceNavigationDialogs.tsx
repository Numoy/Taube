import type { ImportedSource, SchemaInfo } from '../../shared/types';
import { FindUsages } from '../editor/FindUsages';
import { SqlSymbolPopup } from '../editor/SqlSymbolPopup';
import type { useWorkspaceNavigation } from './useWorkspaceNavigation';

interface Props {
  navigation: ReturnType<typeof useWorkspaceNavigation>;
  sources: ImportedSource[];
  metadata: SchemaInfo | null;
  focusEditor(): void;
}

export function WorkspaceNavigationDialogs({ navigation, sources, metadata, focusEditor }: Props) {
  const { symbolPopup, usagesPopup } = navigation;
  return (
    <>
      {symbolPopup && (
        <SqlSymbolPopup
          symbols={symbolPopup.symbols}
          mode={symbolPopup.mode}
          metadata={metadata}
          onNavigate={(symbol) =>
            symbolPopup.mode === 'usages'
              ? navigation.findUsages(symbol)
              : navigation.navigateSymbol(symbol, symbolPopup.selectIn)
          }
          onClose={() => {
            navigation.setSymbolPopup(null);
            requestAnimationFrame(focusEditor);
          }}
        />
      )}
      {usagesPopup && (
        <FindUsages
          searchId={usagesPopup.searchId}
          projectScope={!usagesPopup.symbol.range}
          projectLoading={usagesPopup.diskLoading}
          projectProgress={usagesPopup.diskProgress}
          projectError={usagesPopup.diskError}
          projectWarnings={usagesPopup.diskWarnings}
          projectRoots={usagesPopup.roots}
          projectTruncated={usagesPopup.diskTruncated}
          sourceLabel={`${sources.find((source) => source.id === usagesPopup.owner.sourceId)?.config.name ?? 'Unbound SQL'} · schema ${usagesPopup.owner.schemaName ?? '<default>'}`}
          targetLabel={[
            usagesPopup.symbol.schema,
            usagesPopup.symbol.kind === 'column' ? usagesPopup.symbol.table : null,
            usagesPopup.symbol.columnInfo?.name ?? usagesPopup.symbol.name,
          ]
            .filter(Boolean)
            .join('.')}
          result={usagesPopup.result}
          navigating={usagesPopup.navigating}
          catalog={usagesPopup.catalog}
          catalogLoading={usagesPopup.loading}
          catalogError={usagesPopup.error}
          onNavigate={navigation.navigateUsage}
          onCatalogNavigate={navigation.navigateCatalogUsage}
          onRefresh={() => navigation.findUsages(usagesPopup.symbol, usagesPopup.owner)}
          onAddFolder={() => void navigation.changeProjectFolder()}
          onClose={() => {
            navigation.setUsagesPopup(null);
            navigation.invalidateCatalog();
            requestAnimationFrame(focusEditor);
          }}
        />
      )}
    </>
  );
}
