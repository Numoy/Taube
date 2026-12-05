import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Settings2 } from 'lucide-react';
import type { AiProviderChoice } from '../../shared/ai';

export interface ProviderMenuOption {
  id: AiProviderChoice;
  label: string;
  category: 'local' | 'installed' | 'cloud';
  ready: boolean;
  statusTag: string;
  statusTone: 'ready' | 'warning' | 'off';
  detail: string;
}

export function AssistantProviderMenu({
  choice,
  label,
  tone,
  options,
  disabled,
  onSelect,
  onConfigure,
}: {
  choice: AiProviderChoice;
  label: string;
  tone: 'ready' | 'warning' | 'off';
  options: ProviderMenuOption[];
  disabled?: boolean;
  onSelect(choice: AiProviderChoice): void;
  onConfigure(): void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open]);

  const groups: { id: ProviderMenuOption['category']; title: string }[] = [
    { id: 'local', title: 'Local' },
    { id: 'installed', title: 'Installed CLIs' },
    { id: 'cloud', title: 'Cloud API' },
  ];

  return (
    <div className="assistant-provider-menu" ref={root}>
      <button
        type="button"
        className="assistant-provider-trigger"
        aria-label="Switch AI provider"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        title={label}
        onClick={() => setOpen((current) => !current)}
      >
        <i className={`assistant-status-dot ${tone}`} aria-hidden="true" />
        <span>{label}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      {open && (
        <div className="assistant-provider-popover" role="menu" aria-label="AI providers">
          {groups.map((group) => {
            const items = options.filter((option) => option.category === group.id);
            if (!items.length) return null;
            return (
              <div className="assistant-provider-group" key={group.id}>
                <div className="assistant-provider-group-label">{group.title}</div>
                {items.map((option) => {
                  const selected = option.id === choice;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={selected}
                      className={`assistant-provider-item ${selected ? 'selected' : ''}`}
                      onClick={() => {
                        setOpen(false);
                        onSelect(option.id);
                      }}
                    >
                      <i
                        className={`assistant-status-dot ${option.statusTone}`}
                        aria-hidden="true"
                      />
                      <span className="assistant-provider-item-body">
                        <strong>{option.label}</strong>
                        <small>{option.detail}</small>
                      </span>
                      <span className={`assistant-provider-tag ${option.statusTone}`}>
                        {option.statusTag}
                      </span>
                      {selected && <Check size={12} aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            );
          })}
          <div className="assistant-provider-footer">
            <button
              type="button"
              role="menuitem"
              className="assistant-provider-settings-btn"
              onClick={() => {
                setOpen(false);
                onConfigure();
              }}
            >
              <Settings2 size={12} aria-hidden="true" />
              AI settings…
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
