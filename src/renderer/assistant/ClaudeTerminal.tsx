import { useEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { Terminal } from '@xterm/xterm';
import { Settings2, SquareTerminal, X } from 'lucide-react';
import { api } from '../api';
import '@xterm/xterm/css/xterm.css';
import './assistant-panel.css';
import './claude-terminal.css';

type Status = 'idle' | 'starting' | 'running' | 'ending' | 'ended';
type Props = {
  visible: boolean;
  ready: boolean;
  revision: number;
  unavailableReason: string;
  onConfigure(): void;
  onHide(): void;
};
const encoder = new TextEncoder();
const bufferLimit = 1024 * 1024;

function errorText(error: unknown) {
  return error instanceof Error
    ? error.message
    : typeof error === 'string'
      ? error
      : 'The terminal connection ended.';
}

export function ClaudeTerminal({
  visible,
  ready,
  revision,
  unavailableReason,
  onConfigure,
  onHide,
}: Props) {
  const [attempt, setAttempt] = useState<{ revision: number } | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [message, setMessage] = useState('');
  const host = useRef<HTMLDivElement>(null);
  const stop = useRef<() => void>(() => {});

  useEffect(() => {
    const pane = host.current;
    if (!attempt) return;
    if (!ready || revision !== attempt.revision) {
      setAttempt(null);
      setStatus('idle');
      return;
    }
    if (!pane) return;
    let attached = true;
    let live = true;
    let term: Terminal | undefined;
    let session: number | undefined;
    let nativeStart: Promise<number> | undefined;
    let observer: ResizeObserver | undefined;
    let themeObserver: MutationObserver | undefined;
    let pendingInput = 0;
    let writes = Promise.resolve();
    let resize = Promise.resolve();
    let lastSize = '';

    function closeNative() {
      const started = nativeStart;
      nativeStart = undefined;
      session = undefined;
      return (
        started?.then(
          (id) => invoke<void>('claude_terminal_close', { session: id }),
          () => {},
        ) ?? Promise.resolve()
      );
    }
    function detach() {
      observer?.disconnect();
      observer = undefined;
      themeObserver?.disconnect();
      themeObserver = undefined;
      pane?.removeEventListener('birdsql-terminal-edit', edit);
      window.removeEventListener('pagehide', pageExit);
    }
    function end(reason = '') {
      if (!live) return;
      live = false;
      detach();
      if (term) term.options.disableStdin = true;
      setStatus('ending');
      setMessage(reason);
      void closeNative()
        .catch((e) => {
          if (attached) setMessage(errorText(e));
        })
        .finally(() => {
          if (attached) setStatus('ended');
        });
    }
    function input(bytes: Uint8Array) {
      if (!live || session === undefined) return;
      if (pendingInput + bytes.length > bufferLimit) {
        setMessage('Paste up to 1 MiB at a time.');
        return;
      }
      pendingInput += bytes.length;
      writes = writes
        .then(async () => {
          for (let i = 0; live && session !== undefined && i < bytes.length; i += 8192) {
            await invoke('claude_terminal_write', {
              session,
              bytes: Array.from(bytes.subarray(i, i + 8192)),
            });
          }
        })
        .catch((e) => end(errorText(e)))
        .finally(() => {
          pendingInput -= bytes.length;
        });
    }
    function edit(event: Event) {
      if (!term) return;
      const action = (event as CustomEvent<string>).detail;
      if (action === 'edit.copy' && term.hasSelection()) void api.copyText(term.getSelection());
      if (action === 'edit.selectAll') term.selectAll();
      if (action === 'edit.paste' && live && session !== undefined) {
        const focused = document.activeElement;
        void api.readText().then((reply) => {
          if (
            reply.ok &&
            live &&
            document.activeElement === focused &&
            pane?.getClientRects().length
          )
            term?.paste(reply.value);
        });
      }
    }
    async function launch(container: HTMLDivElement) {
      const [{ Terminal: Emulator }, { FitAddon }] = await Promise.all([
        import('@xterm/xterm'),
        import('@xterm/addon-fit'),
      ]);
      if (!live) return;
      term = new Emulator({
        cursorBlink: true,
        fontSize: 12,
        fontFamily: 'ui-monospace, Menlo, monospace',
        scrollback: 1000,
        screenReaderMode: true,
        linkHandler: { activate() {} },
      });
      const terminal = term;
      const fit = new FitAddon();
      terminal.loadAddon(fit);
      terminal.open(container);
      const recolor = () => {
        const style = getComputedStyle(container);
        terminal.options.theme = {
          background: style.backgroundColor,
          foreground: style.color,
          cursor: style.color,
          selectionBackground: style.getPropertyValue('--selection').trim() || '#70899c66',
        };
      };
      recolor();
      themeObserver = new MutationObserver(recolor);
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      });
      const fitToPanel = () => {
        if (!live || !container.clientWidth || !container.clientHeight) return;
        const dims = fit.proposeDimensions();
        if (!dims) return;
        const cols = Math.max(2, Math.min(512, dims.cols));
        const rows = Math.max(1, Math.min(256, dims.rows));
        if (terminal.cols !== cols || terminal.rows !== rows) terminal.resize(cols, rows);
        const size = `${cols}x${rows}`;
        if (session !== undefined && lastSize !== size) {
          lastSize = size;
          resize = resize
            .then(async () => {
              if (live && session !== undefined && lastSize === size)
                await invoke('claude_terminal_resize', { session, cols, rows });
            })
            .catch((e) => end(errorText(e)));
        }
      };
      fitToPanel();
      const cols = terminal.cols;
      const rows = terminal.rows;
      lastSize = `${cols}x${rows}`;
      observer = new ResizeObserver(fitToPanel);
      observer.observe(container);
      nativeStart = invoke<number>('claude_terminal_start', {
        expectedRevision: revision,
        cols,
        rows,
      });
      const id = await nativeStart;
      if (!live) return;
      session = id;
      fitToPanel();
      terminal.onData((text) => input(encoder.encode(text)));
      terminal.onBinary((data) => input(Uint8Array.from(data, (c) => c.charCodeAt(0))));
      setStatus('running');
      if (container.getClientRects().length) terminal.focus();
      while (live && session !== undefined) {
        const bytes = await invoke<number[] | null>('claude_terminal_read', { session });
        if (!live) return;
        if (bytes === null) {
          nativeStart = undefined;
          end();
          return;
        }
        await new Promise<void>((resolve) => terminal.write(Uint8Array.from(bytes), resolve));
      }
    }
    stop.current = end;
    const pageExit = () => {
      if (!live) return;
      live = false;
      detach();
      if (attached) setStatus('ended');
      void closeNative().catch(() => {});
    };
    pane.addEventListener('birdsql-terminal-edit', edit);
    window.addEventListener('pagehide', pageExit);
    void launch(pane).catch((e) => end(errorText(e)));
    return () => {
      attached = false;
      pageExit();
      term?.dispose();
    };
  }, [attempt, ready, revision]);

  const active = status === 'starting' || status === 'running' || status === 'ending';
  const start = () => {
    setMessage('');
    setStatus('starting');
    setAttempt({ revision });
  };
  return (
    <section className="assistant-chat claude-terminal" aria-label="AI chat" hidden={!visible}>
      <header className="assistant-chat-heading">
        <SquareTerminal size={16} aria-hidden="true" />
        <div className="assistant-chat-identity">
          <strong>AI chat</strong>
          <span className="assistant-chat-provider">
            Claude Code · {status === 'running' ? 'Connected' : 'Interactive terminal'}
          </span>
        </div>
        <button
          className="icon-button"
          aria-label="AI settings"
          title="AI settings"
          onClick={onConfigure}
        >
          <Settings2 size={15} />
        </button>
        <button
          className="icon-button"
          aria-label="Hide AI chat"
          title="Hide AI chat"
          onClick={onHide}
        >
          <X size={15} />
        </button>
      </header>
      {status === 'idle' && (
        <div className="claude-intro">
          <h3>Start a terminal session</h3>
          <p>
            Use your installed Claude Code and its own sign-in. Enter or paste the SQL you want to
            discuss. BirdSQL leaves your editor, schema and results out of the session.
          </p>
          <p>
            Claude Code sends your input to its configured service and manages its own history. It
            starts in an empty folder with built-in tools and MCP disabled. The CLI and commands you
            run keep your macOS permissions. Organization-managed hooks may access files or
            services.
          </p>
        </div>
      )}
      <div className="claude-actions">
        {active ? (
          <button
            className="subtle-button"
            onClick={() => stop.current()}
            disabled={status === 'ending'}
          >
            End session
          </button>
        ) : (
          <button className="subtle-button" onClick={start} disabled={!ready}>
            {status === 'ended' ? 'Start new session' : 'Start session'}
          </button>
        )}
        {status !== 'idle' && (
          <span role="status">
            {status === 'starting'
              ? 'Starting…'
              : status === 'ended'
                ? 'Session ended'
                : status === 'ending'
                  ? 'Ending…'
                  : 'Session active'}
          </span>
        )}
        {!ready && (
          <button className="subtle-button" onClick={onConfigure}>
            Open AI settings
          </button>
        )}
      </div>
      {(message || (!ready && unavailableReason)) && (
        <p className="claude-feedback" role="alert">
          {message || unavailableReason}
        </p>
      )}
      {attempt && (
        <div className="claude-terminal-host" ref={host} aria-label="Interactive terminal" />
      )}
    </section>
  );
}
