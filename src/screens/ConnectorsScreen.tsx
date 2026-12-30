import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, Mail, MessageCircle, Search, Server, X, Youtube } from 'lucide-react';
import { useStore } from '../store';
import { BackButton, Sheet, Spinner } from '../components/ui';
import {
  baseUrlHost,
  forgetConnectorSession,
  getMe,
  getSession,
  listGmailAccounts,
  listProviders,
  listWhatsAppLinks,
  listYouTubeAccounts,
  setBaseUrl,
  type ConnectionProvider,
  type GmailAccount,
  type WhatsAppLink,
  type YouTubeAccount,
} from '../lib/aicode';
import { cn } from '../lib/utils';
import { WhatsAppSheet } from '../components/connectors/WhatsAppSheet';
import { YouTubeSheet } from '../components/connectors/YouTubeSheet';
import { GmailSheet } from '../components/connectors/GmailSheet';

/**
 * Connectors page: a top bar with a search icon and a settings-style list of
 * the connectors the AiCode Pro backend offers. Clicking a connector opens its
 * auth flow (WhatsApp: QR code, then live status).
 */
export function ConnectorsScreen() {
  const setView = useStore((s) => s.setView);
  const showToast = useStore((s) => s.showToast);

  const [providers, setProviders] = useState<ConnectionProvider[]>([]);
  const [providersError, setProvidersError] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [links, setLinks] = useState<WhatsAppLink[]>([]);
  const [linkCountLoaded, setLinkCountLoaded] = useState(false);
  const [youtubeAccounts, setYoutubeAccounts] = useState<YouTubeAccount[]>([]);
  const [youtubeLoaded, setYoutubeLoaded] = useState(false);
  const [gmailAccounts, setGmailAccounts] = useState<GmailAccount[]>([]);
  const [gmailLoaded, setGmailLoaded] = useState(false);
  const [sessionLabel, setSessionLabel] = useState<string | null>(null);

  const [whatsappOpen, setWhatsappOpen] = useState(false);
  const [youtubeOpen, setYoutubeOpen] = useState(false);
  const [gmailOpen, setGmailOpen] = useState(false);
  const [serverOpen, setServerOpen] = useState(false);
  const [serverDraft, setServerDraft] = useState(baseUrlHost());

  const loadProviders = useCallback(() => {
    setProvidersError(null);
    listProviders()
      .then(setProviders)
      .catch((e) => setProvidersError((e as Error).message));
  }, []);

  useEffect(() => {
    loadProviders();
  }, [loadProviders]);

  // A visit must not write to the server, so this only refreshes an existing
  // session. The sheet registers this browser on the first connector tap.
  useEffect(() => {
    let alive = true;
    if (!getSession()) {
      setLinkCountLoaded(true);
      setYoutubeLoaded(true);
      setGmailLoaded(true);
      return () => {
        alive = false;
      };
    }
    (async () => {
      try {
        const [linksResult, youtubeResult, gmailResult] = await Promise.allSettled([
          listWhatsAppLinks(),
          listYouTubeAccounts(),
          listGmailAccounts(),
        ]);
        if (!alive) return;
        setLinks(linksResult.status === 'fulfilled' ? linksResult.value : []);
        setYoutubeAccounts(youtubeResult.status === 'fulfilled' ? youtubeResult.value : []);
        setGmailAccounts(gmailResult.status === 'fulfilled' ? gmailResult.value : []);
        setLinkCountLoaded(true);
        setYoutubeLoaded(true);
        setGmailLoaded(true);
        const me = await getMe().catch(() => null);
        if (!alive) return;
        const webDevice = me?.devices.find((device) => device.platform === 'web');
        setSessionLabel(webDevice?.name || me?.devices[0]?.fid || null);
      } catch {
        if (alive) {
          setLinkCountLoaded(true);
          setYoutubeLoaded(true);
          setGmailLoaded(true);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const rows = providers.filter((provider) => {
    if (!query.trim()) return true;
    return `${provider.name} ${provider.description || ''}`.toLowerCase().includes(query.trim().toLowerCase());
  });

  const whatsappLink = links.find((link) => link.status === 'linked') || links.find((link) => link.status === 'pending') || links[0] || null;

  const subtitleFor = (provider: ConnectionProvider): string => {
    if (!provider.available) return 'Not available on the server right now';
    if (provider.id === 'whatsapp') {
      if (!linkCountLoaded) return 'Checking this browser…';
      if (!whatsappLink) return 'Not linked · tap to pair a phone';
      if (whatsappLink.status === 'linked') return `Linked${whatsappLink.phoneNumber ? ` · +${whatsappLink.phoneNumber}` : ''}`;
      if (whatsappLink.status === 'pending') return 'Waiting for QR scan';
      return whatsappLink.status === 'disconnected' ? 'Disconnected · tap to reconnect' : 'Logged out on the phone';
    }
    if (provider.id === 'youtube') {
      if (!youtubeLoaded) return 'Checking this browser…';
      if (provider.configured === false) {
        const missing = provider.missingConfig?.length ? ` · needs ${provider.missingConfig.join(', ')}` : '';
        return `Not configured on the server yet${missing}`;
      }
      if (youtubeAccounts.length === 0) return 'Not connected · tap to link a channel';
      const preferred =
        youtubeAccounts.find((account) => account.isDefault && account.status === 'connected') ||
        youtubeAccounts.find((account) => account.status === 'connected') ||
        youtubeAccounts[0];
      const extra = youtubeAccounts.length > 1 ? ` · +${youtubeAccounts.length - 1} more` : '';
      return `Connected · ${preferred.title || preferred.channelId || 'YouTube channel'}${extra}`;
    }
    if (provider.id === 'gmail') {
      if (!gmailLoaded) return 'Checking this browser…';
      if (provider.configured === false) {
        const missing = provider.missingConfig?.length ? ` · needs ${provider.missingConfig.join(', ')}` : '';
        return `Not configured on the server yet${missing}`;
      }
      if (gmailAccounts.length === 0) return 'Not connected · tap to sign in to Gmail';
      const preferred =
        gmailAccounts.find((account) => account.isDefault && account.status === 'connected') ||
        gmailAccounts.find((account) => account.status === 'connected') ||
        gmailAccounts[0];
      const extra = gmailAccounts.length > 1 ? ` · +${gmailAccounts.length - 1} more` : '';
      return `Connected · ${preferred.email || preferred.title || 'Gmail account'}${extra}`;
    }
    return provider.description || '';
  };

  const handleLinksChange = useCallback((next: WhatsAppLink[]) => {
    setLinks(next);
    setLinkCountLoaded(true);
  }, []);

  const handleYouTubeAccountsChange = useCallback((next: YouTubeAccount[]) => {
    setYoutubeAccounts(next);
    setYoutubeLoaded(true);
  }, []);

  const handleGmailAccountsChange = useCallback((next: GmailAccount[]) => {
    setGmailAccounts(next);
    setGmailLoaded(true);
  }, []);

  const applyServer = () => {
    const value = serverDraft.trim();
    if (!value) return;
    const url = /^https?:\/\//.test(value) ? value : `https://${value}`;
    setBaseUrl(url);
    forgetConnectorSession();
    setLinks([]);
    setLinkCountLoaded(false);
    setYoutubeAccounts([]);
    setYoutubeLoaded(false);
    setGmailAccounts([]);
    setGmailLoaded(false);
    setSessionLabel(null);
    setServerOpen(false);
    showToast('Server saved. This browser will register a new session.');
    loadProviders();
  };

  return (
    <div className="absolute inset-0 z-40 overflow-y-auto overscroll-contain bg-[var(--vyme-bg)]">
      <div className="mx-auto min-h-full w-full max-w-[680px] px-4 pt-3 pb-16">
        <div className="flex items-center gap-2">
          <BackButton onClick={() => setView('chat')} />
          <h1 className="min-w-0 flex-1 truncate font-serif-app text-[29px] font-semibold leading-none tracking-tight">Connectors</h1>
          <button
            type="button"
            aria-label={searchOpen ? 'Close search' : 'Search connectors'}
            title={searchOpen ? 'Close search' : 'Search connectors'}
            onClick={() => {
              setSearchOpen((open) => !open);
              setQuery('');
            }}
            className={cn(
              'flex h-10 w-10 items-center justify-center rounded-full text-[var(--vyme-text)] transition',
              searchOpen ? 'bg-white/12' : 'bg-white/[0.06] hover:bg-white/12',
            )}
          >
            {searchOpen ? <X size={19} /> : <Search size={19} />}
          </button>
        </div>

        {searchOpen && (
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search connectors"
            className="mt-3 w-full rounded-full bg-white/[0.06] px-4 py-2.5 font-sans-app text-[14px] text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)]"
          />
        )}

        <div className="mt-5">
          {providersError ? (
            <div className="rounded-[18px] bg-[var(--vyme-surface)] px-5 py-6 text-center">
              <div className="font-interface text-[15px] text-[var(--vyme-text)]">Cannot reach {baseUrlHost()}</div>
              <p className="mt-1 font-sans-app text-[13px] leading-relaxed text-[var(--vyme-muted)]">{providersError}</p>
              <button
                type="button"
                onClick={loadProviders}
                className="mt-4 rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-2 font-interface text-[13px] transition hover:bg-white/[0.08]"
              >
                Try again
              </button>
            </div>
          ) : providers.length === 0 ? (
            <div className="flex justify-center py-10 text-[var(--vyme-muted)]">
              <Spinner size={20} />
            </div>
          ) : (
            <div className="space-y-[3px]">
              {rows.map((provider) => (
                <button
                  key={provider.id}
                  type="button"
                  onClick={() => {
                    if (provider.id === 'whatsapp') {
                      setWhatsappOpen(true);
                    } else if (provider.id === 'youtube') {
                      if (!provider.available) {
                        showToast(
                          provider.configured === false
                            ? `YouTube needs server setup: ${provider.missingConfig?.join(', ') || 'Google OAuth settings'}`
                            : 'YouTube is not available on the server right now.',
                        );
                        return;
                      }
                      setYoutubeOpen(true);
                    } else if (provider.id === 'gmail') {
                      if (!provider.available) {
                        showToast(
                          provider.configured === false
                            ? `Gmail needs server setup: ${provider.missingConfig?.join(', ') || 'Google OAuth settings'}`
                            : 'Gmail is not available on the server right now.',
                        );
                        return;
                      }
                      setGmailOpen(true);
                    } else {
                      showToast(`${provider.name} is not supported in the web app yet.`);
                    }
                  }}
                  className="settings-item flex min-h-[56px] w-full items-center gap-4 rounded-[16px] bg-[var(--vyme-surface)] px-4 py-3 text-left hover:bg-[var(--vyme-surface-2)]"
                >
                  <span
                    className={cn(
                      'flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]',
                      provider.id === 'whatsapp'
                        ? 'bg-[#25d366]/15 text-[#4ade80]'
                        : provider.id === 'youtube'
                          ? 'bg-[#ff0000]/15 text-[#ff5555]'
                          : provider.id === 'gmail'
                            ? 'bg-[#ea4335]/15 text-[#ff6b5b]'
                            : 'bg-white/[0.07] text-[var(--vyme-text-2)]',
                    )}
                  >
                    {provider.id === 'youtube' ? (
                      <Youtube size={18} />
                    ) : provider.id === 'gmail' ? (
                      <Mail size={18} />
                    ) : (
                      <MessageCircle size={18} />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate font-sans-app text-[16px] text-[var(--vyme-text)]">{provider.name}</span>
                      {provider.id === 'whatsapp' && whatsappLink?.status === 'linked' && (
                        <span className="shrink-0 rounded-full bg-[#4ade80]/15 px-2 py-0.5 font-interface text-[10.5px] text-[#4ade80]">Connected</span>
                      )}
                      {provider.id === 'whatsapp' && whatsappLink?.status === 'pending' && (
                        <span className="shrink-0 rounded-full bg-[#fbbf24]/15 px-2 py-0.5 font-interface text-[10.5px] text-[#fbbf24]">Pairing</span>
                      )}
                      {provider.id === 'youtube' && youtubeAccounts.some((account) => account.status === 'connected') && (
                        <span className="shrink-0 rounded-full bg-[#4ade80]/15 px-2 py-0.5 font-interface text-[10.5px] text-[#4ade80]">Connected</span>
                      )}
                      {provider.id === 'gmail' && gmailAccounts.some((account) => account.status === 'connected') && (
                        <span className="shrink-0 rounded-full bg-[#4ade80]/15 px-2 py-0.5 font-interface text-[10.5px] text-[#4ade80]">Connected</span>
                      )}
                    </span>
                    <span className="mt-0.5 block truncate font-sans-app text-[12.5px] text-[var(--vyme-muted)]">{subtitleFor(provider)}</span>
                  </span>
                  <ChevronRight size={17} className="shrink-0 text-[var(--vyme-subtle)]" />
                </button>
              ))}
              {rows.length === 0 && (
                <div className="rounded-[16px] border border-dashed border-[var(--vyme-border)] px-4 py-6 text-center font-sans-app text-[13px] text-[var(--vyme-muted)]">
                  No connector matches "{query}".
                </div>
              )}
            </div>
          )}
        </div>

        <div className="mt-6 space-y-1.5">
          <div className="px-1 font-interface text-[12px] font-semibold uppercase tracking-wider text-[var(--vyme-muted)]">Server</div>
          <button
            type="button"
            onClick={() => {
              setServerDraft(baseUrlHost());
              setServerOpen(true);
            }}
            className="settings-item flex min-h-[56px] w-full items-center gap-4 rounded-[16px] bg-[var(--vyme-surface)] px-4 py-3 text-left hover:bg-[var(--vyme-surface-2)]"
          >
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-white/[0.07] text-[var(--vyme-text-2)]">
              <Server size={18} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-sans-app text-[16px] text-[var(--vyme-text)]">AICode Pro server</span>
              <span className="mt-0.5 block truncate font-sans-app text-[12.5px] text-[var(--vyme-muted)]">
                {baseUrlHost()}
                {sessionLabel ? ` · this browser: ${sessionLabel}` : ''}
              </span>
            </span>
            <ChevronRight size={17} className="shrink-0 text-[var(--vyme-subtle)]" />
          </button>
        </div>
      </div>

      <WhatsAppSheet open={whatsappOpen} onClose={() => setWhatsappOpen(false)} onLinksChange={handleLinksChange} />
      <YouTubeSheet open={youtubeOpen} onClose={() => setYoutubeOpen(false)} onAccountsChange={handleYouTubeAccountsChange} />
      <GmailSheet open={gmailOpen} onClose={() => setGmailOpen(false)} onAccountsChange={handleGmailAccountsChange} />

      <Sheet open={serverOpen} onClose={() => setServerOpen(false)} title="AICode Pro server">
        <div className="space-y-4">
          <p className="font-sans-app text-[13px] leading-relaxed text-[var(--vyme-muted)]">
            The web app calls this server for the marketplace and for connector links. The live service is {baseUrlHost()}.
          </p>
          <label className="block">
            <span className="mb-1.5 block font-interface text-[12.5px] text-[var(--vyme-text-2)]">Base URL</span>
            <input
              value={serverDraft}
              onChange={(e) => setServerDraft(e.target.value)}
              spellCheck={false}
              placeholder="https://aicodepro.onrender.com"
              className="w-full rounded-[12px] border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-2.5 font-mono-app text-[13.5px] text-[var(--vyme-text)] outline-none focus:border-white/30"
            />
            <span className="mt-1 block font-sans-app text-[12px] leading-snug text-[var(--vyme-muted)]">
              Use a local server (http://localhost:8787) while you develop the backend. Saving forgets this browser's session.
            </span>
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={applyServer}
              className="rounded-full bg-white px-4 py-2 font-interface text-[13.5px] font-medium text-black transition hover:bg-white/90"
            >
              Save server
            </button>
            <button
              type="button"
              onClick={() => {
                forgetConnectorSession();
                setLinks([]);
                setLinkCountLoaded(false);
                setYoutubeAccounts([]);
                setYoutubeLoaded(false);
                setGmailAccounts([]);
                setGmailLoaded(false);
                setSessionLabel(null);
                showToast('This browser forgot its session. It registers again when you open a connector.');
              }}
              className="rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-4 py-2 font-interface text-[13.5px] transition hover:bg-white/[0.08]"
            >
              Forget session
            </button>
          </div>
        </div>
      </Sheet>
    </div>
  );
}
