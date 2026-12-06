import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, FileCode2, Search, X } from 'lucide-react';
import type { ObjectUsage, ObjectUsages } from '../../shared/types';
import type { SqlUsage, SqlUsageResult } from './sqlUsages';
import './find-usages.css';

interface Props {
  searchId?: number;
  projectScope?: boolean;
  projectLoading?: boolean;
  projectProgress?: number;
  projectError?: string;
  projectWarnings?: string[];
  projectRoots?: string[];
  projectTruncated?: boolean;
  sourceLabel?: string;
  navigating?: boolean;
  onRefresh?(): void;
  onAddFolder?(): void;
  targetLabel: string;
  result: SqlUsageResult;
  catalog?: ObjectUsages | null;
  catalogLoading?: boolean;
  catalogError?: string;
  onCatalogNavigate?(usage: ObjectUsage): void;
  onNavigate(usage: SqlUsage): void;
  onClose(): void;
}
export function FindUsages({
  searchId,
  projectScope,
  projectLoading,
  projectProgress,
  projectError,
  projectWarnings = [],
  projectRoots = [],
  projectTruncated,
  sourceLabel,
  navigating,
  onRefresh,
  onAddFolder,
  targetLabel,
  result,
  catalog,
  catalogLoading,
  catalogError,
  onCatalogNavigate,
  onNavigate,
  onClose,
}: Props) {
  const root = useRef<HTMLElement>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const usageKey = (usage: SqlUsage) => `${usage.documentId}:${usage.from}:${usage.to}`;
  const selected = Math.max(
    0,
    result.usages.findIndex((usage) => usageKey(usage) === selectedKey),
  );
  const [catalogSelected, setCatalogSelected] = useState(0);
  const callbacks = useRef({ onNavigate, onClose, onCatalogNavigate });
  callbacks.current = { onNavigate, onClose, onCatalogNavigate };
  useEffect(() => {
    setSelectedKey(null);
    setCatalogSelected(0);
    const initial = document.activeElement;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement !== initial && root.current?.contains(document.activeElement))
        return;
      (
        root.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]') ??
        root.current?.querySelector<HTMLElement>('.find-usages-summary')
      )?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [searchId]);
  useEffect(() => {
    if (
      result.usages.length &&
      root.current?.querySelector('.find-usages-summary') === document.activeElement
    )
      root.current.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')?.focus();
  }, [result.usages.length]);
  return (
    <div
      className="find-usages-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) callbacks.current.onClose();
      }}
    >
      <section
        className="find-usages-popup"
        ref={root}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Find Usages"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            callbacks.current.onClose();
            return;
          }
          if (event.key !== 'Tab') return;
          event.preventDefault();
          event.stopPropagation();
          const elements = [
            ...event.currentTarget.querySelectorAll<HTMLElement>(
              'button:not(:disabled), [tabindex="0"]',
            ),
          ].filter((element) => element.tabIndex >= 0);
          const at = elements.indexOf(document.activeElement as HTMLElement);
          elements[(at + (event.shiftKey ? -1 : 1) + elements.length) % elements.length]?.focus();
        }}
      >
        <header className="find-usages-heading">
          <Search size={15} />
          <h2>Find Usages</h2>
          <button
            className="icon-button"
            aria-label="Close Find Usages"
            onClick={() => callbacks.current.onClose()}
          >
            <X size={15} />
          </button>
        </header>
        <div className="find-usages-summary" tabIndex={0}>
          <strong>{targetLabel}</strong>
          <span>
            {result.usages.length} {result.usages.length === 1 ? 'usage' : 'usages'} in{' '}
            {result.searchedDocuments} {result.searchedDocuments === 1 ? 'document' : 'documents'}
          </span>
          <small>
            Current project SQL documents with the same data source. Local symbols stay in their
            defining document.
          </small>
        </div>
        {projectScope && (
          <div className="find-usages-scope">
            <span>
              Unopened SQL files use {sourceLabel ?? 'the selected data source and schema'}.
              Explicitly bound files keep their own data source.
            </span>
            {projectRoots.length ? (
              <details>
                <summary>
                  {projectRoots.length} SQL {projectRoots.length === 1 ? 'folder' : 'folders'}
                </summary>
                <ul>
                  {projectRoots.map((path) => (
                    <li key={path}>
                      <code>{path}</code>
                    </li>
                  ))}
                </ul>
              </details>
            ) : (
              !projectLoading && <p>Add a SQL folder in Files to search unopened project files.</p>
            )}
            {onAddFolder && (
              <button className="subtle-button" disabled={navigating} onClick={onAddFolder}>
                Add SQL Folder…
              </button>
            )}
            {onRefresh && (
              <button className="subtle-button" disabled={navigating} onClick={onRefresh}>
                Refresh Find Usages
              </button>
            )}
            {projectLoading && (
              <p role="status">
                Searching project SQL files… {projectProgress ?? result.searchedDocuments} documents
                searched.
              </p>
            )}
            {navigating && <p role="status">Opening SQL reference…</p>}
            {projectError && <p role="alert">{projectError}</p>}
            {(projectTruncated || projectWarnings.length > 0 || result.warnings.length > 0) && (
              <details>
                <summary>Project search details</summary>
                {projectTruncated && <p>The project folder scan reached its file or size limit.</p>}
                {[...projectWarnings, ...result.warnings].map((warning, at) => (
                  <p key={at}>{warning}</p>
                ))}
              </details>
            )}
          </div>
        )}
        {!projectScope && projectLoading && (
          <p className="find-usages-empty" role="status">
            Searching SQL document…
          </p>
        )}
        {result.unsupportedReason ? (
          <p className="find-usages-empty">{result.unsupportedReason}</p>
        ) : !result.usages.length ? (
          <p className="find-usages-empty">No usages found in the searched SQL documents.</p>
        ) : (
          <div
            className="find-usages-results"
            role="listbox"
            aria-label="SQL usages"
            onKeyDown={(event) => {
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? result.usages.length - 1
                    : event.key === 'ArrowDown'
                      ? Math.min(selected + 1, result.usages.length - 1)
                      : event.key === 'ArrowUp'
                        ? Math.max(selected - 1, 0)
                        : null;
              if (next !== null) {
                event.preventDefault();
                event.stopPropagation();
                setSelectedKey(usageKey(result.usages[next]));
                event.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')[next]?.focus();
              } else if (event.key === 'Enter') {
                event.preventDefault();
                event.stopPropagation();
                if (!navigating && result.usages[selected])
                  callbacks.current.onNavigate(result.usages[selected]);
              }
            }}
          >
            {result.usages.map((usage, at) => (
              <button
                type="button"
                role="option"
                aria-selected={selected === at}
                tabIndex={selected === at ? 0 : -1}
                key={`${usage.documentId}:${usage.from}:${usage.to}`}
                onFocus={() => setSelectedKey(usageKey(usage))}
                aria-disabled={navigating || undefined}
                onClick={() => {
                  if (!navigating) callbacks.current.onNavigate(usage);
                }}
              >
                <FileCode2 size={15} />
                <span>
                  <strong>
                    {usage.path ?? usage.documentName}
                    <small>
                      {usage.kind} · {usage.line}:{usage.column}
                      {usage.ambiguous ? ' · Possible reference' : ''}
                    </small>
                  </strong>
                  <code>{usage.lineText}</code>
                  <small>{usage.detail}</small>
                </span>
                <ArrowUpRight size={14} />
              </button>
            ))}
          </div>
        )}
        {(catalog || catalogLoading || catalogError) && (
          <section className="find-usages-catalog" aria-label="Database dependencies">
            <h3>Database dependencies</h3>
            <small>
              Catalog dependencies reported by PostgreSQL; dynamic SQL and application references
              are outside this scope.
            </small>
            {catalogLoading && <p role="status">Loading database dependencies…</p>}
            {catalogError && <p role="alert">{catalogError}</p>}
            {catalog && !catalog.entries.length && <p>No database dependencies were reported.</p>}
            {!!catalog?.entries.length && (
              <div
                role="listbox"
                aria-label="Catalog usages"
                onKeyDown={(event) => {
                  const next =
                    event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? catalog.entries.length - 1
                        : event.key === 'ArrowDown'
                          ? Math.min(catalogSelected + 1, catalog.entries.length - 1)
                          : event.key === 'ArrowUp'
                            ? Math.max(catalogSelected - 1, 0)
                            : null;
                  if (next !== null) {
                    event.preventDefault();
                    event.stopPropagation();
                    setCatalogSelected(next);
                    event.currentTarget
                      .querySelectorAll<HTMLElement>('[role="option"]')
                      .item(next)
                      ?.focus();
                  } else if (event.key === 'Enter') {
                    event.preventDefault();
                    event.stopPropagation();
                    if (catalog.entries[catalogSelected])
                      callbacks.current.onCatalogNavigate?.(catalog.entries[catalogSelected]);
                  }
                }}
              >
                {catalog.entries.map((usage, at) => (
                  <button
                    type="button"
                    role="option"
                    aria-selected={catalogSelected === at}
                    tabIndex={catalogSelected === at ? 0 : -1}
                    key={`${JSON.stringify(usage.target)}:${at}`}
                    onFocus={() => setCatalogSelected(at)}
                    onClick={() => callbacks.current.onCatalogNavigate?.(usage)}
                  >
                    <FileCode2 size={15} />
                    <span>
                      <strong>{usage.label}</strong>
                      <small>
                        {usage.kind} · {usage.description}
                      </small>
                    </span>
                    <ArrowUpRight size={14} />
                  </button>
                ))}
              </div>
            )}
            {catalog?.warnings.map((warning, at) => (
              <p key={at}>{warning}</p>
            ))}
          </section>
        )}
        <footer className="find-usages-footer">
          <span>
            {result.truncated
              ? 'Search limit reached; some SQL documents were not fully searched.'
              : result.skippedDocuments
                ? `${result.skippedDocuments} ${result.skippedDocuments === 1 ? 'document' : 'documents'} outside this search scope.`
                : 'Local references are resolved from the supplied project SQL documents.'}
          </span>
          <button className="subtle-button" onClick={() => callbacks.current.onClose()}>
            Close
          </button>
        </footer>
      </section>
    </div>
  );
}
