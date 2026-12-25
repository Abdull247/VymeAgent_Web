import { useEffect, useMemo, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Menu, Plus, Trash2, X } from 'lucide-react';
import { useStore } from '../store';
import { onWsEvent, sendWs } from '../lib/ws';
import { TERMINAL_THEMES, terminalThemeLabel } from '../lib/themes';
import { updateQuery } from '../lib/router';
import { cn } from '../lib/utils';
import { IconButton } from '../components/ui';

interface TabDef {
  id: string;
  name: string;
}

let tabCounter = 0;

function newTab(): TabDef {
  tabCounter += 1;
  return { id: `web_${Date.now().toString(36)}_${tabCounter}`, name: `Terminal ${tabCounter}` };
}

/** Tab count from the URL, so a reload brings the same tabs back. */
function initialTabs(): TabDef[] {
  const raw = Number(new URLSearchParams(window.location.search).get('tabs') || '1');
  const count = Number.isFinite(raw) ? Math.min(8, Math.max(1, Math.floor(raw))) : 1;
  return Array.from({ length: count }, () => newTab());
}

export function TerminalScreen() {
  const setDrawerOpen = useStore((s) => s.setDrawerOpen);
  const setView = useStore((s) => s.setView);
  const themeId = useStore((s) => s.config?.settings.terminalTheme) || 'termius_dark';
  const workspace = useStore((s) => s.health?.workspace);
  const theme = useMemo(() => TERMINAL_THEMES[themeId] || TERMINAL_THEMES.termius_dark, [themeId]);

  const [tabs, setTabs] = useState<TabDef[]>(() => initialTabs());
  const [activeId, setActiveId] = useState<string>('');

  // Pick the saved active tab once the tabs exist.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    const raw = Number(new URLSearchParams(window.location.search).get('active') || '0');
    const idx = Number.isFinite(raw) ? Math.min(tabs.length - 1, Math.max(0, Math.floor(raw))) : 0;
    setActiveId(tabs[idx]?.id || '');
  }, [tabs]);

  // Keep the tab count and the active tab in the URL.
  useEffect(() => {
    const idx = tabs.findIndex((t) => t.id === activeId);
    updateQuery({ tabs: tabs.length > 1 ? String(tabs.length) : null, active: idx > 0 ? String(idx) : null });
  }, [tabs, activeId]);

  const addTab = () => {
    const t = newTab();
    setTabs((prev) => [...prev, t]);
    setActiveId(t.id);
  };

  const closeTab = (id: string) => {
    setTabs((prev) => {
      const idx = prev.findIndex((t) => t.id === id);
      const next = prev.filter((t) => t.id !== id);
      if (activeId === id) {
        const neighbor = next[idx] || next[idx - 1] || null;
        if (neighbor) {
          setActiveId(neighbor.id);
        } else {
          const fresh = newTab();
          setActiveId(fresh.id);
          return [fresh];
        }
      }
      return next;
    });
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#111111]">
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-[var(--vyme-border)] bg-[var(--vyme-surface)] px-1.5">
        <IconButton label="Menu" className="md:hidden" onClick={() => setDrawerOpen(true)}>
          <Menu size={19} />
        </IconButton>
        <div className="min-w-0 flex-1 px-1">
          <div className="truncate font-serif-app text-[17px] font-medium text-[var(--vyme-text)]">Terminal</div>
          <div className="truncate font-mono-app text-[10.5px] text-[var(--vyme-muted)]">{workspace || ''}</div>
        </div>
        <button
          type="button"
          onClick={() => setView('chat')}
          className="mr-1 rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-3 py-1.5 font-interface text-[12px] text-[var(--vyme-text-2)] hover:bg-white/[0.08]"
        >
          ← Chat
        </button>
        <IconButton label="New terminal" onClick={addTab}>
          <Plus size={19} />
        </IconButton>
      </header>

      {/* Tabs */}
      <div className="flex h-9 shrink-0 items-stretch overflow-x-auto border-b border-[var(--vyme-border)] bg-[#171717] no-scrollbar">
        {tabs.map((t) => {
          const active = t.id === activeId;
          return (
            <div
              key={t.id}
              onClick={() => setActiveId(t.id)}
              className={cn(
                'group flex shrink-0 cursor-pointer items-center gap-2 border-r border-[var(--vyme-border)] px-3 transition-colors',
                active ? 'bg-[#111111] text-[var(--vyme-text)]' : 'text-[var(--vyme-muted)] hover:text-[var(--vyme-text-2)]',
              )}
            >
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: active ? theme.green : '#4a4a4a' }} />
              <span className="font-interface text-[12.5px]">{t.name}</span>
              <button
                type="button"
                aria-label={`Close ${t.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(t.id);
                }}
                className="rounded p-0.5 text-[var(--vyme-muted)] hover:bg-white/10 hover:text-white"
              >
                <X size={12} />
              </button>
            </div>
          );
        })}
        <button
          type="button"
          aria-label="New terminal"
          onClick={addTab}
          className="flex w-9 shrink-0 items-center justify-center text-[var(--vyme-muted)] hover:bg-white/[0.06] hover:text-white"
        >
          <Plus size={15} />
        </button>
      </div>

      {/* Panes */}
      <div className="relative min-h-0 flex-1 bg-[#111111]">
        {tabs.map((t) => (
          <TerminalPane key={t.id} id={t.id} name={t.name} active={t.id === activeId} theme={theme} />
        ))}
      </div>

      <footer className="flex h-7 shrink-0 items-center gap-3 border-t border-[var(--vyme-border)] bg-[var(--vyme-surface)] px-3 font-mono-app text-[10.5px] text-[var(--vyme-muted)]">
        <span>{terminalThemeLabel(themeId)}</span>
        <span className="flex-1 truncate">Shell runs in the workspace folder. Ctrl+C copies / Ctrl+V pastes in most browsers.</span>
      </footer>
    </div>
  );
}

function TerminalPane({
  id,
  name,
  active,
  theme,
}: {
  id: string;
  name: string;
  active: boolean;
  theme: (typeof TERMINAL_THEMES)[string];
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const agentTabRef = useRef(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const term = new Terminal({
      fontFamily: "'JetBrains Mono', ui-monospace, Menlo, monospace",
      fontSize: 13,
      lineHeight: 1.2,
      cursorBlink: true,
      cursorStyle: 'bar',
      scrollback: 8000,
      allowTransparency: false,
      theme,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host);
    termRef.current = term;
    fitRef.current = fit;

    const safeFit = () => {
      try {
        if (host.clientWidth > 0 && host.clientHeight > 0) fit.fit();
      } catch {
        /* ignore */
      }
    };
    window.setTimeout(safeFit, 30);

    const off = onWsEvent((event) => {
      if (event.type === 'terminal_data' && event.id === id) {
        term.write(event.data);
      } else if (event.type === 'terminal_exit' && event.id === id) {
        term.write(`\r\n\x1b[90m[${name} exited with code ${event.code}]\x1b[0m\r\n`);
      }
    });

    const dataDisposable = term.onData((data) => {
      sendWs({ type: 'terminal_input', id, data });
    });

    sendWs({ type: 'terminal_create', id, cols: term.cols || 100, rows: term.rows || 30 });

    const ro = new ResizeObserver(() => {
      const wasCols = term.cols;
      const wasRows = term.rows;
      safeFit();
      if (term.cols !== wasCols || term.rows !== wasRows) {
        sendWs({ type: 'terminal_resize', id, cols: term.cols, rows: term.rows });
      }
    });
    ro.observe(host);

    return () => {
      ro.disconnect();
      off();
      dataDisposable.dispose();
      if (agentTabRef.current) {
        // Agent-created tab: leave it running on the server.
      } else {
        sendWs({ type: 'terminal_close', id });
      }
      term.dispose();
      termRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  // Update theme live.
  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = theme;
  }, [theme]);

  // Refit and focus when the tab becomes active.
  useEffect(() => {
    if (!active) return;
    const t = window.setTimeout(() => {
      try {
        fitRef.current?.fit();
        if (termRef.current) {
          sendWs({ type: 'terminal_resize', id, cols: termRef.current.cols, rows: termRef.current.rows });
          termRef.current.focus();
        }
      } catch {
        /* ignore */
      }
    }, 40);
    return () => window.clearTimeout(t);
  }, [active, id]);

  return <div ref={hostRef} className={cn('absolute inset-0 px-2 pt-2', active ? 'block' : 'hidden')} />;
}

// keep import referenced
void Trash2;
