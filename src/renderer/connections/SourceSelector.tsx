import { ConnectionContextBadge } from './ConnectionContextBadge';
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Database, Search, ShieldCheck } from 'lucide-react';
import {
  claimActiveMenu,
  preventMenuContextMenu,
  subscribeActiveMenu,
} from '../components/menuLayout';
import type { ImportedSource } from '../../shared/types';
import './source-selector.css';

interface Props {
  profiles: ImportedSource[];
  sourceId: string | null;
  schemaName: string | null;
  schemas: string[];
  connected: boolean;
  effectiveReadOnly?: boolean;
  disabled: boolean;
  open: boolean;
  onOpen(open: boolean): void;
  onSelect(id: string | null): void;
  onSchema(name: string | null): void;
  onManage(): void;
}

export default function SourceSelector(props: Props) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const schemaTrigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const pointerPosition = useRef<{ x: number; y: number } | null>(null);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState(0);
  const [schemaOpen, setSchemaOpen] = useState(false);
  const [position, setPosition] = useState<CSSProperties>({});
  const source = props.profiles.find((profile) => profile.id === props.sourceId);
  const contextConfig = source
    ? { ...source.config, readOnly: props.effectiveReadOnly ?? source.config.readOnly }
    : undefined;
  const configuredPath = source?.config.searchPath?.trim();
  const defaultTitle = configuredPath
    ? `Configured search path · ${configuredPath}`
    : 'Use the connection’s default search path';
  const sourceTitle = source
    ? `${source.config.name} · ${endpoint(source)}/${source.config.database}`
    : 'Choose data source';
  const choices = props.profiles.filter(({ config }) =>
    `${config.name} ${config.database} ${config.host}:${config.port} ${config.user} ${config.environment ?? ''} ${config.readOnly ? 'read only' : ''}`
      .toLocaleLowerCase()
      .includes(search.trim().toLocaleLowerCase()),
  );
  const activeIndex = Math.min(selected, Math.max(0, choices.length - 1));
  const activeChoiceId = choices.length ? `${id}-choice-${activeIndex}` : undefined;
  function endpoint(profile: ImportedSource) {
    const { host, port } = profile.config;
    return `${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`;
  }
  function close() {
    props.onOpen(false);
    setSchemaOpen(false);
    (schemaOpen ? schemaTrigger.current : trigger.current)?.focus();
  }
  function choose(id: string | null) {
    setSchemaOpen(false);
    props.onSelect(id);
    trigger.current?.focus();
  }
  const { open, onOpen, disabled } = props;
  useEffect(() => {
    if (!open && !schemaOpen) return;
    claimActiveMenu(id);
    const releaseActive = subscribeActiveMenu(id, () => {
      onOpen(false);
      setSchemaOpen(false);
    });
    const outside = (event: Event) => {
      if (
        !root.current?.contains(event.target as Node) &&
        !popup.current?.contains(event.target as Node)
      ) {
        onOpen(false);
        setSchemaOpen(false);
      }
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('contextmenu', outside, true);
    return () => {
      releaseActive();
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('contextmenu', outside, true);
    };
  }, [id, open, onOpen, schemaOpen]);
  useLayoutEffect(() => {
    if (!props.open && !schemaOpen) return;
    const place = () => {
      const anchor = (
        schemaOpen ? schemaTrigger.current : trigger.current
      )?.getBoundingClientRect();
      if (!anchor) return;
      const width = Math.min(schemaOpen ? 240 : 360, window.innerWidth - 16);
      const limit = schemaOpen ? 320 : 380;
      const below = window.innerHeight - anchor.bottom - 12;
      const above = anchor.top - 12;
      const down = below >= Math.min(limit, 160) || below >= above;
      const maxHeight = Math.max(60, Math.min(limit, down ? below : above));
      setPosition({
        left: Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8)),
        top: down ? anchor.bottom + 4 : Math.max(8, anchor.top - maxHeight - 4),
        width,
        maxHeight,
      });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [props.open, schemaOpen]);
  useLayoutEffect(() => {
    if (!props.open || schemaOpen || !activeChoiceId) return;
    const list = popup.current?.querySelector<HTMLElement>('.source-choices');
    const choice = document.getElementById(activeChoiceId);
    if (!list || !choice) return;
    const bounds = list.getBoundingClientRect(),
      row = choice.getBoundingClientRect();
    if (row.top < bounds.top) list.scrollTop -= bounds.top - row.top;
    else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
  }, [props.open, schemaOpen, activeChoiceId, search, choices.length]);
  useEffect(() => {
    if (!disabled) return;
    setSchemaOpen(false);
    if (open) onOpen(false);
  }, [disabled, open, onOpen]);
  useEffect(() => {
    if (props.open) {
      setSearch('');
      setSelected(0);
    } else pointerPosition.current = null;
  }, [props.open]);
  return (
    <div className="console-source-controls" ref={root}>
      <div className="source-selector">
        <button
          ref={trigger}
          aria-label="Choose data source"
          title={sourceTitle}
          aria-description={sourceTitle}
          aria-haspopup="menu"
          aria-expanded={props.open}
          className={`session-badge ${props.connected ? 'online' : ''}`}
          disabled={props.disabled}
          onClick={() => {
            props.onOpen(!props.open);
            setSchemaOpen(false);
          }}
        >
          <span className="connection-dot" aria-hidden="true" />
          <span className="source-target-label">
            <strong className="session-source-name">
              {source?.config.name ?? 'No data source'}
            </strong>
            {source && <small>{source.config.database}</small>}
          </span>
          <ConnectionContextBadge config={contextConfig} compact />
          <ChevronDown size={11} />
        </button>
        {props.open &&
          !props.disabled &&
          createPortal(
            <div
              ref={popup}
              id={`${id}-menu`}
              style={position}
              className="menu-popup source-popup"
              role="menu"
              aria-label="Data source selector"
              onContextMenu={preventMenuContextMenu}
              onMouseLeave={() => {
                pointerPosition.current = null;
              }}
              onMouseMove={(event) => {
                if (
                  pointerPosition.current?.x === event.clientX &&
                  pointerPosition.current.y === event.clientY
                )
                  return;
                pointerPosition.current = { x: event.clientX, y: event.clientY };
                const row =
                  event.target instanceof Element
                    ? event.target.closest<HTMLButtonElement>('button[data-choice-index]')
                    : null;
                if (row) setSelected(Number(row.dataset.choiceIndex));
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  close();
                } else if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
                  event.preventDefault();
                  event.stopPropagation();
                  const next = choices.length
                    ? (activeIndex + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) %
                      choices.length
                    : 0;
                  setSelected(next);
                  if (event.target instanceof HTMLButtonElement)
                    event.currentTarget
                      .querySelectorAll<HTMLButtonElement>('.source-choices button')
                      .item(next)
                      ?.focus();
                } else if (
                  event.key === 'Enter' &&
                  !(event.target instanceof HTMLButtonElement) &&
                  choices[activeIndex]
                ) {
                  event.preventDefault();
                  event.stopPropagation();
                  choose(choices[activeIndex].id);
                }
              }}
            >
              <label className="source-search">
                <Search size={13} />
                <input
                  autoFocus
                  aria-label="Search data sources"
                  aria-controls={`${id}-menu`}
                  aria-activedescendant={activeChoiceId}
                  placeholder="Name, database, host or user"
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setSelected(0);
                  }}
                />
              </label>
              <div className="source-choices">
                {choices.map((profile, index) => (
                  <button
                    id={`${id}-choice-${index}`}
                    role="menuitemcheckbox"
                    aria-checked={profile.id === props.sourceId}
                    className={activeIndex === index ? 'keyboard-selected' : ''}
                    key={profile.id}
                    title={`${profile.config.user}@${endpoint(profile)}/${profile.config.database}${profile.config.ssh?.enabled ? `\nSSH via ${profile.config.ssh.host}:${profile.config.ssh.port}` : ''}`}
                    data-choice-index={index}
                    onFocus={() => setSelected(index)}
                    onClick={() => choose(profile.id)}
                  >
                    <Database size={13} />
                    <span className="source-choice-text">
                      <span className="source-choice-name">{profile.config.name}</span>
                      <ConnectionContextBadge config={profile.config} />
                      <small className="source-choice-endpoint">
                        {profile.config.database} · {endpoint(profile)}
                      </small>
                    </span>
                    {profile.config.ssh?.enabled && (
                      <small className="source-choice-ssh">
                        <ShieldCheck size={12} aria-hidden="true" />
                        SSH
                      </small>
                    )}
                    {profile.id === props.sourceId && <Check size={12} />}
                  </button>
                ))}
                {!choices.length && <p role="status">No matching data sources.</p>}
              </div>
              <div className="menu-separator" />
              <button role="menuitem" onClick={() => choose(null)}>
                No data source
              </button>
              <button
                role="menuitem"
                onClick={() => {
                  setSchemaOpen(false);
                  props.onManage();
                }}
              >
                Data Sources…
              </button>
            </div>,
            document.body,
          )}
      </div>
      {source && (
        <div className="source-selector schema-selector">
          <button
            ref={schemaTrigger}
            className="schema-selector-trigger"
            aria-label="Choose schema"
            title={props.schemaName ?? defaultTitle}
            aria-haspopup="menu"
            aria-expanded={schemaOpen}
            disabled={props.disabled}
            onClick={() => {
              setSchemaOpen(!schemaOpen);
              props.onOpen(false);
            }}
          >
            <span className="schema-target-label">
              <strong>{props.schemaName ?? (configuredPath || 'Default')}</strong>
              <small>{props.schemaName ? 'Schema' : 'Search path'}</small>
            </span>
            <ChevronDown size={11} />
          </button>
          {schemaOpen &&
            !props.disabled &&
            createPortal(
              <div
                ref={popup}
                style={position}
                className="menu-popup schema-popup"
                role="menu"
                aria-label="Schema selector"
                onContextMenu={preventMenuContextMenu}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    close();
                  } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                    event.preventDefault();
                    event.stopPropagation();
                    const buttons = [
                      ...event.currentTarget.querySelectorAll<HTMLButtonElement>('button'),
                    ];
                    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                    buttons[
                      event.key === 'Home'
                        ? 0
                        : event.key === 'End'
                          ? buttons.length - 1
                          : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) %
                            buttons.length
                    ]?.focus();
                  }
                }}
              >
                <button
                  autoFocus
                  title={defaultTitle}
                  role="menuitemcheckbox"
                  aria-checked={!props.schemaName}
                  onClick={() => {
                    props.onSchema(null);
                    setSchemaOpen(false);
                    schemaTrigger.current?.focus();
                  }}
                >
                  Connection default
                </button>
                {props.schemas.map((schema) => (
                  <button
                    key={schema}
                    title={schema}
                    role="menuitemcheckbox"
                    aria-checked={props.schemaName === schema}
                    onClick={() => {
                      props.onSchema(schema);
                      setSchemaOpen(false);
                      schemaTrigger.current?.focus();
                    }}
                  >
                    {schema}
                  </button>
                ))}
              </div>,
              document.body,
            )}
        </div>
      )}
    </div>
  );
}
