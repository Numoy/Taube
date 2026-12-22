import { useMemo, useState } from 'react';
import { Play, Plus, Search, Trash2 } from 'lucide-react';
import type { ProjectSnippet } from '../../shared/types';
import './sql-snippets.css';

interface SqlSnippetsProps {
  snippets: ProjectSnippet[];
  onSave(snippets: ProjectSnippet[]): void;
  onInsert(sql: string): void;
  onOpenTab(sql: string, name?: string): void;
}

export function SqlSnippets({ snippets, onSave, onInsert, onOpenTab }: SqlSnippetsProps) {
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<ProjectSnippet | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState('');
  const [sql, setSql] = useState('');

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return snippets;
    return snippets.filter(
      (item) =>
        item.name.toLowerCase().includes(term) ||
        item.sql.toLowerCase().includes(term) ||
        (item.description ?? '').toLowerCase().includes(term) ||
        (item.tags ?? []).some((tag) => tag.toLowerCase().includes(term)),
    );
  }, [snippets, search]);

  function startNew() {
    setEditing({ id: '', name: '', sql: '' });
    setName('');
    setDescription('');
    setTags('');
    setSql('');
  }

  function startEdit(snippet: ProjectSnippet) {
    setEditing(snippet);
    setName(snippet.name);
    setDescription(snippet.description ?? '');
    setTags((snippet.tags ?? []).join(', '));
    setSql(snippet.sql);
  }

  function save() {
    const trimmedName = name.trim();
    const trimmedSql = sql.trim();
    if (!trimmedName || !trimmedSql) return;
    const tagList = tags
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean);
    const id = editing?.id || `snippet-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const next: ProjectSnippet = {
      id,
      name: trimmedName,
      sql: trimmedSql,
      ...(description.trim() ? { description: description.trim() } : {}),
      ...(tagList.length ? { tags: tagList } : {}),
    };
    const exists = snippets.some((item) => item.id === id);
    onSave(exists ? snippets.map((item) => (item.id === id ? next : item)) : [next, ...snippets]);
    setEditing(null);
  }

  function remove(id: string) {
    onSave(snippets.filter((item) => item.id !== id));
    if (editing?.id === id) setEditing(null);
  }

  return (
    <div className="sql-snippets-pane" aria-label="SQL snippets">
      <div className="sql-snippets-toolbar">
        <label className="history-search">
          <Search size={13} />
          <input
            type="search"
            aria-label="Search SQL snippets"
            placeholder="Search snippets or tags…"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="subtle-button"
          aria-label="New SQL snippet"
          onClick={startNew}
        >
          <Plus size={13} />
          New
        </button>
      </div>
      {editing && (
        <form
          className="sql-snippet-form"
          aria-label="Edit SQL snippet"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <label>
            Name
            <input
              aria-label="Snippet name"
              required
              value={name}
              placeholder="e.g. Active orders by customer"
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          <label>
            Tags
            <input
              aria-label="Snippet tags"
              value={tags}
              placeholder="billing, reporting"
              onChange={(event) => setTags(event.target.value)}
            />
          </label>
          <label>
            Description
            <input
              aria-label="Snippet description"
              value={description}
              placeholder="Optional note"
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          <label>
            SQL (supports :named_parameters)
            <textarea
              aria-label="Snippet SQL"
              required
              rows={5}
              spellCheck={false}
              value={sql}
              placeholder="SELECT * FROM orders WHERE customer_id = :customer_id;"
              onChange={(event) => setSql(event.target.value)}
            />
          </label>
          <div className="sql-snippet-form-actions">
            <button type="button" className="subtle-button" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button type="submit" className="primary-button">
              Save snippet
            </button>
          </div>
        </form>
      )}
      <div className="sql-snippet-list">
        {filtered.map((snippet) => (
          <article key={snippet.id} className="sql-snippet-card">
            <div className="sql-snippet-head">
              <strong onClick={() => startEdit(snippet)}>{snippet.name}</strong>
              <div className="sql-snippet-card-actions">
                <button
                  type="button"
                  className="subtle-button"
                  title="Insert into active editor"
                  onClick={() => onInsert(snippet.sql)}
                >
                  Insert
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Open ${snippet.name} in new tab`}
                  title="Open in new console tab"
                  onClick={() => onOpenTab(snippet.sql, snippet.name)}
                >
                  <Play size={12} />
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Delete ${snippet.name}`}
                  title="Delete snippet"
                  onClick={() => remove(snippet.id)}
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </div>
            {snippet.description && <p className="sql-snippet-desc">{snippet.description}</p>}
            {!!snippet.tags?.length && (
              <div className="sql-snippet-tags">
                {snippet.tags.map((tag) => (
                  <span key={tag}>{tag}</span>
                ))}
              </div>
            )}
            <pre className="sql-snippet-preview">
              {snippet.sql.length > 220 ? `${snippet.sql.slice(0, 220)}…` : snippet.sql}
            </pre>
          </article>
        ))}
        {!filtered.length && !editing && (
          <div className="tree-empty">
            {snippets.length ? (
              <>
                No matching snippets.
                <button className="subtle-button" onClick={() => setSearch('')}>
                  Clear search
                </button>
              </>
            ) : (
              <>
                No saved snippets.
                <small>Save reusable SQL templates with :parameters for this project.</small>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
