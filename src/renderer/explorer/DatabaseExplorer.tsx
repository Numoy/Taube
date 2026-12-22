import { useEffect, useLayoutEffect, useRef } from 'react';
import { LoaderCircle, Plus } from 'lucide-react';
import { DatabaseIcon as Database } from '../components/DatabaseIcons';
import { missingCatalogDetails } from './catalogCache';
import { rowReference, type ExplorerReveal, type TreeRow } from './explorerPersistence';
import { useExplorerState, type DatabaseExplorerProps } from './useExplorerState';
import { ExplorerHeader } from './ExplorerHeader';
import { ExplorerTreeRow } from './ExplorerTreeRow';
import { ExplorerContextMenu } from './ExplorerContextMenu';
import './explorer.css';

export type { ExplorerReveal };

export function DatabaseExplorer(props: DatabaseExplorerProps) {
  const {
    search,
    setSearch,
    showSearch,
    searchFocusRequest,
    setSearchFocusRequest,
    setView,
    showGroups,
    showColumnTypes,
    showToolbar,
    showServers,
    setSelected,
    viewport,
    setViewport,
    menu,
    setMenu,
    tree,
    searchInput,
    rowParents,
    scrollPosition,
    scrollRestored,
    saveTimer,
    treeHadFocus,
    pendingReveal,
    cache,
    query,
    refreshSource,
    disconnectSource,
    menuDetailsReady,
    filter,
    sources,
    rows,
    rowByKey,
    visibleSelected,
    virtualized,
    offsets,
    positions,
    scrollToRow,
    visibleIndices,
    expandAll,
    collapseAll,
    popup,
    beginSearch,
    focusRow,
    dismissSearch,
    saveTree,
  } = useExplorerState(props);

  useLayoutEffect(() => {
    const element = tree.current;
    if (!element) return;
    const measure = () => {
      const top = element.scrollTop;
      const height = element.clientHeight;
      setViewport((previous) =>
        previous.top === top && previous.height === height ? previous : { top, height },
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [tree, setViewport]);
  useLayoutEffect(() => {
    for (const row of rows) rowParents.current.set(row.key, row.parent);
  }, [rows, rowParents]);
  useLayoutEffect(() => {
    if (!scrollRestored.current && rows.length && tree.current) {
      tree.current.scrollTop = scrollPosition.current;
      const element = tree.current;
      const top = element.scrollTop;
      const height = element.clientHeight;
      setViewport((previous) =>
        previous.top === top && previous.height === height ? previous : { top, height },
      );
      scrollRestored.current = true;
    }
    if (treeHadFocus.current && document.activeElement === document.body) {
      const element = Array.from(
        tree.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [],
      ).find((element) => element.dataset.key === visibleSelected);
      element?.focus();
    }
    if (pendingReveal.current && rowByKey.has(pendingReveal.current)) {
      scrollToRow(pendingReveal.current);
      const element = Array.from(
        tree.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [],
      ).find((item) => item.dataset.key === pendingReveal.current);
      if (element) {
        pendingReveal.current = null;
        element.focus();
        element.scrollIntoView({ block: 'nearest' });
      }
    }
  }, [
    rows,
    visibleSelected,
    viewport,
    rowByKey,
    scrollToRow,
    tree,
    scrollRestored,
    scrollPosition,
    setViewport,
    treeHadFocus,
    pendingReveal,
  ]);
  useLayoutEffect(() => {
    const input = searchInput.current;
    if (!showSearch || !searchFocusRequest || !input) return;
    setSearchFocusRequest(null);
    input.focus();
    if (searchFocusRequest === 'select') input.select();
  }, [showSearch, searchFocusRequest, searchInput, setSearchFocusRequest]);

  function rowMenu(row: TreeRow, x: number, y: number) {
    if (row.kind === 'server') {
      setSelected(row.key);
      return;
    }
    if (row.table && row.sourceId && cache[row.sourceId]) {
      const request = missingCatalogDetails(cache[row.sourceId], [row.table]);
      if (request) props.onLoadCatalog?.(row.sourceId, request);
    }
    const source = sources.find((source) => source.id === row.sourceId);
    setSelected(row.key);
    Array.from(tree.current?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])
      .find((element) => element.dataset.key === row.key)
      ?.focus();
    setMenu({
      x,
      y,
      kind: row.kind === 'source' ? 'source' : 'object',
      table: row.table,
      profile: source?.profile,
      source: source?.active,
      sourceId: row.sourceId,
      objectKind: row.kind,
      objectLabel: row.label,
      dataType: row.dataType,
      schema: row.schema,
      reference: rowReference(row),
      renameId: row.kind === 'source' ? row.profile?.id : undefined,
    });
  }
  function navigate(event: React.KeyboardEvent<HTMLDivElement>, row: TreeRow, index: number) {
    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Home' ||
      event.key === 'End'
    ) {
      event.preventDefault();
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? rows.length - 1
            : Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)));
      focusRow(rows[next].key);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      if (row.expanded === false) row.toggle?.();
      else if (rows[index + 1]?.parent === row.key) focusRow(rows[index + 1].key);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (row.expanded) row.toggle?.();
      else if (row.parent) focusRow(row.parent);
    } else if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      rowMenu(row, rect.left + 20, rect.bottom);
    } else if (
      (event.metaKey || event.ctrlKey) &&
      event.key.toLowerCase() === 'c' &&
      row.kind !== 'folder'
    ) {
      event.preventDefault();
      props.onCopy(rowReference(row));
    } else if (event.key === 'F4' && row.kind === 'table' && row.table) {
      event.preventDefault();
      if (!props.busy)
        props.onOpenTable(row.table, row.sourceId === 'session' ? undefined : row.sourceId);
    } else if (event.key === 'Escape' && event.shiftKey && props.onHide) {
      event.preventDefault();
      props.onHide();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (row.activate) row.activate();
      else row.toggle?.();
    } else if (event.key === 'Escape' && showSearch) {
      event.preventDefault();
      event.stopPropagation();
      dismissSearch();
    } else if (event.key === ' ') {
      event.preventDefault();
      row.toggle?.();
    } else if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      beginSearch(showSearch ? search + event.key : event.key);
    }
  }

  const selectedRow = rowByKey.get(visibleSelected)?.row;
  const hasSelectedRow = !!selectedRow;
  const selectedSource =
    sources.find((source) => source.id === selectedRow?.sourceId) ??
    sources.find((source) => source.active);
  const selectedProfile = selectedSource?.profile;
  const selectedSchema =
    selectedRow?.schema ??
    (selectedSource ? cache[selectedSource.id]?.searchPath[0] : undefined) ??
    'public';

  const commandHandler = useRef<(event: Event) => void>(() => undefined);
  commandHandler.current = (event: Event) => {
    if (!(event instanceof CustomEvent) || !tree.current?.contains(document.activeElement)) return;
    const detail = event.detail as { command: string; handled: boolean };
    if (!detail || typeof detail.command !== 'string' || !detail.command.startsWith('edit.'))
      return;
    if (detail.command === 'edit.copy' && selectedRow && selectedRow.kind !== 'folder')
      props.onCopy(rowReference(selectedRow));
    else if (detail.command === 'edit.find') beginSearch(showSearch ? search : '', true);
    detail.handled = true;
  };

  useEffect(() => {
    const listener = (event: Event) => commandHandler.current(event);
    window.addEventListener('taube-explorer-command', listener);
    return () => window.removeEventListener('taube-explorer-command', listener);
  }, []);

  const viewEntries = [
    { id: 'view.servers', label: 'Group Data Sources by Server', checked: showServers },
    { id: 'view.groups', label: 'Group Schema Objects', checked: showGroups },
    { id: 'view.types', label: 'Show Column Types', checked: showColumnTypes },
    { id: 'view.search', label: 'Show Search Field', checked: showSearch },
  ];

  return (
    <div className="database-explorer">
      <ExplorerHeader
        viewMenu={props.viewMenu}
        showSearch={showSearch}
        showToolbar={showToolbar}
        search={search}
        searchInputRef={searchInput}
        busy={props.busy}
        refreshing={props.refreshing}
        selectedSource={selectedSource}
        selectedProfile={selectedProfile}
        hasHide={!!props.onHide}
        hasRows={rows.length > 0}
        onOpenHeaderContextMenu={(x, y) => setMenu({ x, y, kind: 'header' })}
        onPopup={popup}
        onBeginSearch={(value) => beginSearch(value ?? '')}
        onSearchChange={setSearch}
        onDismissSearch={dismissSearch}
        onFocusBoundaryRow={(last) => focusRow(last ? rows[rows.length - 1].key : rows[0].key)}
        onExpandAll={expandAll}
        onCollapseAll={collapseAll}
        onHide={props.onHide}
        onAction={props.onAction}
        onManage={props.onManage}
        onRefreshSource={refreshSource}
        onDisconnectSource={disconnectSource}
        onQuery={query}
      />
      <div
        className="explorer-tree"
        role="tree"
        aria-label={
          props.projectName ? `${props.projectName} database objects` : 'Database objects'
        }
        ref={tree}
        onScroll={(event) => {
          const element = event.currentTarget;
          scrollPosition.current = element.scrollTop;
          setViewport({ top: element.scrollTop, height: element.clientHeight });
          if (saveTimer.current) clearTimeout(saveTimer.current);
          saveTimer.current = setTimeout(saveTree, 150);
        }}
        onFocusCapture={() => {
          treeHadFocus.current = true;
        }}
        onBlurCapture={(event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget as Node))
            treeHadFocus.current = false;
        }}
      >
        <div
          className={virtualized ? 'explorer-window' : undefined}
          style={
            virtualized ? { height: offsets[offsets.length - 1], position: 'relative' } : undefined
          }
        >
          {visibleIndices.map((index) => {
            const row = rows[index];
            return (
              <ExplorerTreeRow
                key={row.key}
                row={row}
                index={index}
                virtualized={virtualized}
                offsetTop={offsets[index]}
                position={positions[index].position}
                size={positions[index].size}
                visibleSelected={visibleSelected}
                hasSelectedRow={hasSelectedRow}
                showColumnTypes={showColumnTypes}
                busy={props.busy}
                sourceError={row.sourceId ? props.sourceErrors?.[row.sourceId] : undefined}
                onSelect={setSelected}
                onNavigate={navigate}
                onContextMenu={rowMenu}
                onManage={props.onManage}
              />
            );
          })}
        </div>
        {props.refreshing && !props.metadata && (
          <div className="explorer-note">
            <LoaderCircle size={14} className="spin" />
            Introspecting…
          </div>
        )}
        {filter && !rows.length && (
          <div className="explorer-note" role="status">
            No matching objects.
          </div>
        )}
        {!sources.length && (
          <div className="explorer-start">
            <div className="explorer-start-icon">
              <Database size={25} />
            </div>
            <h3>Connect your database</h3>
            <p>PostgreSQL, Supabase, Neon and Railway. Paste a connection URL to get started.</p>
            <button
              className="primary-button"
              onClick={() => props.onAction('file.newConnection')}
              aria-label="Connect database"
            >
              <Plus size={14} />
              Add data source
            </button>
            <small>Have DataGrip connections? Use the Import tab in Data Sources.</small>
          </div>
        )}
      </div>
      {menu && (
        <ExplorerContextMenu
          menu={menu}
          viewEntries={viewEntries}
          showToolbar={showToolbar}
          showSearch={showSearch}
          menuDetailsReady={menuDetailsReady}
          busy={props.busy}
          restoreBlocked={props.restoreBlocked}
          hasHide={!!props.onHide}
          hasBackup={!!props.onBackup}
          hasRestore={!!props.onRestore}
          hasExportDdl={!!props.onExportDdl}
          hasDesignTable={!!props.onDesignTable}
          hasSchemaDiagram={!!props.onSchemaDiagram}
          hasCompareSchemas={!!props.onCompareSchemas}
          hasBulkImport={!!props.onBulkImport}
          hasDuplicateSource={!!props.onDuplicateSource}
          hasRenameProfile={!!props.onRenameProfile}
          hasRefreshObject={!!props.onRefreshObject}
          selectedSource={selectedSource}
          selectedSchema={selectedSchema}
          schemaInfo={menu.sourceId ? cache[menu.sourceId] : undefined}
          connection={props.connection}
          onClose={() => setMenu(null)}
          onHide={props.onHide}
          onBackup={props.onBackup}
          onRestore={props.onRestore}
          onExportDdl={props.onExportDdl}
          onDesignTable={props.onDesignTable}
          onSchemaDiagram={props.onSchemaDiagram}
          onCompareSchemas={props.onCompareSchemas}
          onBulkImport={props.onBulkImport}
          onManage={props.onManage}
          onRenameProfile={props.onRenameProfile}
          onDuplicateSource={props.onDuplicateSource}
          onRefreshObject={props.onRefreshObject}
          onOpenTable={props.onOpenTable}
          onInsert={props.onInsert}
          onCopy={props.onCopy}
          onQuery={props.onQuery}
          onAction={props.onAction}
          onToggleViewOption={(option) =>
            setView((previous) => ({ ...previous, [option]: !previous[option] }))
          }
          onToggleSearch={() => {
            if (showSearch) dismissSearch();
            else beginSearch();
          }}
          onRefreshSource={refreshSource}
          onDisconnectSource={disconnectSource}
        />
      )}
    </div>
  );
}
