import { useEffect } from 'react';
import { AlertCircle, Info, X } from 'lucide-react';
import { useStore } from './store';
import { applyTheme, watchSystemTheme } from './lib/themes';
import { ChatScreen } from './screens/ChatScreen';
import { EditorScreen } from './screens/EditorScreen';
import { TerminalScreen } from './screens/TerminalScreen';
import { GitScreen } from './screens/GitScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { SkillsScreen } from './screens/SkillsScreen';
import { MarketplaceScreen } from './screens/MarketplaceScreen';
import { ConnectorsScreen } from './screens/ConnectorsScreen';
import { AgentChatsScreen } from './screens/AgentChatsScreen';
import { Drawer } from './components/Drawer';
import { Sidebar } from './components/Sidebar';
import { cn } from './lib/utils';
import { syncConnectorSession } from './lib/aicode';

function ToastHost() {
  const toasts = useStore((s) => s.toasts);
  const dismissToast = useStore((s) => s.dismissToast);
  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-[120] flex flex-col items-center gap-2 px-4">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={cn(
            'pointer-events-auto flex max-w-[92vw] items-center gap-2 rounded-full border px-4 py-2 font-interface text-[13px] shadow-2xl backdrop-blur animate-fade-up',
            t.kind === 'error'
              ? 'border-[#f87171]/35 bg-[#2a1616]/95 text-[#fca5a5]'
              : 'border-[var(--vyme-border)] bg-[var(--vyme-surface)]/95 text-[var(--vyme-text)]',
          )}
        >
          {t.kind === 'error' ? <AlertCircle size={15} className="shrink-0" /> : <Info size={15} className="shrink-0 text-[var(--vyme-blue)]" />}
          <span className="min-w-0 break-words">{t.message}</span>
          <button type="button" aria-label="Dismiss" onClick={() => dismissToast(t.id)} className="ml-1 shrink-0 rounded-full p-0.5 text-[var(--vyme-muted)] hover:bg-white/10 hover:text-white">
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

function OfflineBanner() {
  const connected = useStore((s) => s.connected);
  const initialized = useStore((s) => s.initialized);
  const health = useStore((s) => s.health);
  if (!initialized || connected || !health) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[110] flex justify-center pt-safe">
      <div className="mt-1 rounded-full border border-[#fbbf24]/30 bg-[#2a2312]/95 px-3.5 py-1.5 font-interface text-[12px] text-[#fcd34d] shadow-lg">
        Reconnecting to the Vyme server…
      </div>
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

  useEffect(() => {
    void init();
    // Share this browser's connector session with the local agent server on load.
    void syncConnectorSession(true);
  }, [init]);

  // Google OAuth returns to the app with ?youtube=connected|error or ?gmail=connected|error.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const youtube = params.get('youtube');
    const gmail = params.get('gmail');
    if (!youtube && !gmail) return;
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
  }, [showToast]);

  useEffect(() => {
    applyTheme(config?.settings);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme, preset]);

  useEffect(() => {
    return watchSystemTheme(() => {
      const settings = useStore.getState().config?.settings;
      if (settings?.theme === 'auto') applyTheme(settings);
    });
  }, []);

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-[var(--vyme-bg)] text-[var(--vyme-text)]">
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
      <OfflineBanner />
    </div>
  );
}
