import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';
import { useStore, type ToastKind } from './store';
import { applyTheme, watchSystemTheme } from './lib/themes';
import { isAndroidApp, isNativeApp, useServers } from './lib/servers';
import { syncSystemBars } from './lib/platform';
import { handleBackPress } from './lib/back';
import { goBackOr, navDepthValue, navigate } from './lib/router';
import { ConfirmDialog, Spinner } from './components/ui';
import { ChatScreen } from './screens/ChatScreen';
import { EditorScreen } from './screens/EditorScreen';
import { TerminalScreen } from './screens/TerminalScreen';
import { GitScreen } from './screens/GitScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { SkillsScreen } from './screens/SkillsScreen';
import { MarketplaceScreen } from './screens/MarketplaceScreen';
import { ConnectorsScreen } from './screens/ConnectorsScreen';
import { AgentChatsScreen } from './screens/AgentChatsScreen';
import { ServersScreen } from './screens/ServersScreen';
import { Drawer } from './components/Drawer';
import { Sidebar } from './components/Sidebar';
import { cn } from './lib/utils';
import { syncConnectorSession } from './lib/aicode';

function ToastIcon({ kind }: { kind: ToastKind }) {
  switch (kind) {
    case 'loading':
      return <Spinner size={15} className="text-[var(--vyme-blue)]" />;
    case 'success':
      return <CheckCircle2 size={15} className="text-[var(--vyme-green)]" />;
    case 'error':
      return <AlertCircle size={15} className="text-[var(--vyme-red)]" />;
    default:
      return <Info size={15} className="text-[var(--vyme-blue)]" />;
  }
}

interface ToastItem {
  id: string;
  kind: ToastKind;
  message: string;
  dismissible: boolean;
}

function ToastHost() {
  const toasts = useStore((s) => s.toasts);
  const dismissToast = useStore((s) => s.dismissToast);
  const connected = useStore((s) => s.connected);
  const initialized = useStore((s) => s.initialized);
  const health = useStore((s) => s.health);
  const bootError = useStore((s) => s.bootError);
  // The offline card in the chat screen explains the problem; no second spinner then.
  const reconnecting = initialized && !connected && Boolean(health) && !bootError;
  if (toasts.length === 0 && !reconnecting) return null;
  const items: ToastItem[] = [
    ...(reconnecting
      ? [{ id: 'reconnecting', kind: 'loading' as const, message: 'Reconnecting to the Vyme server…', dismissible: false }]
      : []),
    ...toasts.map((t) => ({ id: t.id, kind: t.kind, message: t.message, dismissible: t.kind !== 'loading' })),
  ];
  return (
    <div className="pointer-events-none fixed right-3 bottom-[calc(var(--safe-bottom)+12px)] z-[200] flex w-[min(320px,calc(100vw-24px))] flex-col items-end gap-2">
      {items.map((t) => (
        <div
          key={t.id}
          role="status"
          aria-live={t.kind === 'error' ? 'assertive' : 'polite'}
          className={cn(
            'pointer-events-auto flex max-w-full items-start gap-2.5 rounded-[10px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)] px-3 py-2.5 font-interface text-[13px] leading-snug text-[var(--vyme-text)] shadow-[0_10px_30px_rgba(0,0,0,0.42)] animate-toast-in',
          )}
        >
          <span className="mt-px flex h-[18px] w-[18px] shrink-0 items-center justify-center">
            <ToastIcon kind={t.kind} />
          </span>
          <span className="min-w-0 flex-1 break-words">{t.message}</span>
          {t.dismissible && (
            <button
              type="button"
              aria-label="Dismiss"
              onClick={() => dismissToast(t.id)}
              className="ml-0.5 shrink-0 rounded-[6px] p-0.5 text-[var(--vyme-muted)] transition hover:bg-white/10 hover:text-[var(--vyme-text)]"
            >
              <X size={13} />
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

export default function App() {
  const init = useStore((s) => s.init);
  const showToast = useStore((s) => s.showToast);
  const view = useStore((s) => s.view);
  const config = useStore((s) => s.config);
  const theme = config?.settings.theme;
  const preset = config?.settings.themePreset;
  const native = isNativeApp();
  const { active: activeServer } = useServers();
  const needsServerSetup = native && !activeServer;
  const [exitOpen, setExitOpen] = useState(false);

  useEffect(() => {
    if (needsServerSetup) return;
    void init();
    // Share this browser's connector session with the active agent server on load.
    void syncConnectorSession(true);
  }, [init, needsServerSetup]);

  const notifyOAuth = useCallback(
    (params: URLSearchParams): boolean => {
      const youtube = params.get('youtube');
      const gmail = params.get('gmail');
      if (!youtube && !gmail) return false;
      if (youtube === 'connected') {
        showToast('YouTube connected');
      } else if (youtube === 'error') {
        showToast(params.get('message') || 'YouTube connection failed');
      }
      if (gmail === 'connected') {
        showToast('Gmail connected');
      } else if (gmail === 'error') {
        showToast(params.get('message') || 'Gmail connection failed');
      }
      return true;
    },
    [showToast],
  );

  // Google OAuth returns to the web app with ?youtube=connected|error or ?gmail=connected|error.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (!notifyOAuth(params)) return;
    params.delete('youtube');
    params.delete('gmail');
    params.delete('code');
    params.delete('message');
    const query = params.toString();
    window.history.replaceState(
      {},
      '',
      `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`,
    );
  }, [notifyOAuth]);

  // Android: connector sign-in returns with the vyme:// deep link, and the
  // hardware back button follows the app's own navigation before closing.
  useEffect(() => {
    if (!isAndroidApp()) return;
    let cancelled = false;
    const cleanups: (() => void)[] = [];
    void (async () => {
      try {
        const { App: CapApp } = await import('@capacitor/app');
        if (cancelled) return;
        const urlHandle = await CapApp.addListener('appUrlOpen', (event) => {
          if (!event.url) return;
          try {
            const url = new URL(event.url);
            if (url.protocol !== 'vyme:' && url.protocol !== 'ai.vyme.web:') return;
            if (notifyOAuth(url.searchParams)) {
              void import('@capacitor/browser').then(({ Browser }) => Browser.close().catch(() => undefined));
            }
          } catch {
            /* ignore malformed links */
          }
        });
        cleanups.push(() => void urlHandle.remove());
        const backHandle = await CapApp.addListener('backButton', () => {
          // Close the topmost popup first (sheet, dialog, menu).
          if (handleBackPress()) return;
          const state = useStore.getState();
          if (state.drawerOpen) {
            state.setDrawerOpen(false);
            return;
          }
          if (state.settingsOpen) {
            // Sub-page -> Settings list -> previous screen, same as the in-app back arrow.
            if (state.settingsSection !== 'menu') {
              goBackOr(() => state.openSettings('menu'));
              return;
            }
            if (navDepthValue() > 0) {
              window.history.back();
              return;
            }
            state.closeSettings();
            return;
          }
          // Sheets that live in the URL query (model, project files) close on back.
          const url = new URL(window.location.href);
          if (url.searchParams.has('model') || url.searchParams.has('files')) {
            url.searchParams.delete('model');
            url.searchParams.delete('files');
            const search = url.searchParams.toString();
            navigate(`${url.pathname}${search ? `?${search}` : ''}`, { replace: true });
            return;
          }
          if (navDepthValue() > 0) {
            window.history.back();
            return;
          }
          if (state.view !== 'chat') {
            state.setView('chat');
            return;
          }
          // On the chat screen with no history: ask before closing the app.
          setExitOpen(true);
        });
        cleanups.push(() => void backHandle.remove());
        // Coming back from the background: reconnect and refresh quietly, keep the current screen.
        const stateHandle = await CapApp.addListener('appStateChange', ({ isActive }) => {
          if (!isActive) return;
          void useStore.getState().resume();
          void syncSystemBars(document.documentElement.dataset.mode === 'light' ? 'light' : 'dark');
        });
        cleanups.push(() => void stateHandle.remove());
      } catch {
        /* plugin not available */
      }
    })();
    return () => {
      cancelled = true;
      for (const cleanup of cleanups) cleanup();
    };
  }, [notifyOAuth]);

  useEffect(() => {
    applyTheme(config?.settings);
    void syncSystemBars(document.documentElement.dataset.mode === 'light' ? 'light' : 'dark');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme, preset]);

  useEffect(() => {
    return watchSystemTheme(() => {
      const settings = useStore.getState().config?.settings;
      if (settings?.theme === 'auto') {
        applyTheme(settings);
        void syncSystemBars(document.documentElement.dataset.mode === 'light' ? 'light' : 'dark');
      }
    });
  }, []);

  if (needsServerSetup) {
    return <ServersScreen onboarding />;
  }

  return (
    <div
      className="relative flex h-full w-full overflow-hidden bg-[var(--vyme-bg)] text-[var(--vyme-text)]"
      style={{ paddingTop: 'var(--safe-top)', paddingLeft: 'var(--safe-left)', paddingRight: 'var(--safe-right)' }}
    >
      <Sidebar />
      <main className="relative min-w-0 flex-1 overflow-hidden">
        {view === 'editor' && <EditorScreen />}
        {view === 'terminal' && <TerminalScreen />}
        {view === 'git' && <GitScreen />}
        {(view === 'chat' || view === 'projects') && <ChatScreen />}
        {view === 'skills' && <SkillsScreen />}
        {view === 'marketplace' && <MarketplaceScreen />}
        {view === 'connectors' && <ConnectorsScreen />}
        {view === 'connectorChats' && <AgentChatsScreen />}
        <SettingsScreen />
      </main>
      <Drawer />
      <ToastHost />
      <ConfirmDialog
        open={exitOpen}
        title="Exit Vyme Agent?"
        message="Do you want to close the app?"
        confirmLabel="Exit"
        destructive={false}
        onCancel={() => setExitOpen(false)}
        onConfirm={() => {
          setExitOpen(false);
          void import('@capacitor/app').then(({ App: CapApp }) => CapApp.exitApp()).catch(() => undefined);
        }}
      />
    </div>
  );
}
