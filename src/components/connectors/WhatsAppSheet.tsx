import { useCallback, useEffect, useState } from 'react';
import QRCode from 'react-qr-code';
import { Check, KeyRound, LogOut, QrCode, RefreshCw, Settings2, Unplug } from 'lucide-react';
import { useStore } from '../../store';
import { ConfirmDialog, Sheet, Spinner } from '../ui';
import { ConnectorSettingsSheet } from './ConnectorSettingsSheet';
import { connectorChatsPath, navigate } from '../../lib/router';
import {
  clearSession,
  connectWhatsAppLink,
  createWhatsAppLink,
  deleteWhatsAppLink,
  disconnectWhatsAppLink,
  ensureSession,
  getWhatsAppLink,
  linkStatusLabel,
  listWhatsAppLinks,
  requestWhatsAppPairingCode,
  type WhatsAppLink,
} from '../../lib/aicode';

type Action = 'connect' | 'disconnect' | 'unlink' | 'code' | null;
// Two ways to link: scan a QR code, or type a pairing code on the phone.
type LinkMode = 'qr' | 'code';

function formatPairingCode(code?: string | null): string {
  const clean = (code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return clean.length === 8 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

/** QR button (grey) above the code button (white), as on the link sheet. */
function LinkModeButtons({ mode, onSelect }: { mode: LinkMode; onSelect: (mode: LinkMode) => void }) {
  return (
    <div className="mt-4 space-y-2">
      <button
        type="button"
        onClick={() => onSelect('qr')}
        aria-pressed={mode === 'qr'}
        className="flex w-full items-center justify-center gap-2 rounded-full bg-white/10 px-4 py-2.5 font-interface text-[14px] font-medium text-[var(--vyme-text)] transition hover:bg-white/[0.16]"
      >
        <QrCode size={16} /> Show QR code
      </button>
      <button
        type="button"
        onClick={() => onSelect('code')}
        aria-pressed={mode === 'code'}
        className="flex w-full items-center justify-center gap-2 rounded-full bg-white px-4 py-2.5 font-interface text-[14px] font-medium text-black transition hover:bg-white/90"
      >
        <KeyRound size={16} /> Link with code
      </button>
    </div>
  );
}

/** The pending view of the code flow: the 8 character code plus the phone form. */
function PairingCodeView({
  code,
  label,
  phone,
  setPhone,
  busy,
  onSubmit,
  onCancel,
  cancelBusy,
  error,
}: {
  code: string | null;
  label: string;
  phone: string;
  setPhone: (value: string) => void;
  busy: boolean;
  onSubmit: () => void;
  onCancel: () => void;
  cancelBusy: boolean;
  error: string | null;
}) {
  return (
    <div className="mt-4 flex flex-col items-center">
      {code ? (
        <>
          <div className="w-full rounded-[18px] border border-[var(--vyme-border)] bg-white/[0.04] px-5 py-5 text-center">
            <div className="font-interface text-[11.5px] uppercase tracking-[0.12em] text-[var(--vyme-muted)]">
              Pairing code
            </div>
            <div className="mt-1.5 font-mono text-[32px] font-semibold tracking-[0.18em] text-[var(--vyme-text)]">
              {formatPairingCode(code)}
            </div>
            <div className="mt-1 flex items-center justify-center gap-1.5 font-interface text-[12px] text-[var(--vyme-text-2)]">
              <Spinner size={12} className="text-[#fbbf24]" /> {label}
            </div>
          </div>
          <ol className="mt-3 w-full space-y-1.5 font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">
            <li>1. Open WhatsApp on the phone, then Linked devices.</li>
            <li>2. Tap Link with phone number instead.</li>
            <li>3. Type this code. A new code replaces the old one.</li>
          </ol>
        </>
      ) : (
        <p className="w-full font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">
          Type the phone number to get an 8 character code.
        </p>
      )}
      <div className="w-full">
        <PhoneForm
          phone={phone}
          setPhone={setPhone}
          busy={busy}
          cta={code ? 'Get a new code' : 'Get code'}
          onSubmit={onSubmit}
        />
      </div>
      <div className="mt-3 flex flex-wrap justify-center gap-2">
        <button
          type="button"
          onClick={onCancel}
          disabled={cancelBusy}
          className="inline-flex items-center gap-1.5 rounded-full border border-[#f87171]/30 bg-[#f87171]/10 px-3.5 py-2 font-interface text-[12.5px] text-[#fca5a5] transition hover:bg-[#f87171]/20 disabled:opacity-60"
        >
          Cancel pairing
        </button>
      </div>
      {error && <p className="mt-3 font-sans-app text-[12.5px] text-[#fca5a5]">{error}</p>}
    </div>
  );
}

/** Phone number for the pairing code flow. WhatsApp needs the country code. */
function PhoneForm({
  phone,
  setPhone,
  busy,
  cta,
  onSubmit,
}: {
  phone: string;
  setPhone: (value: string) => void;
  busy: boolean;
  cta: string;
  onSubmit: () => void;
}) {
  return (
    <form
      className="mt-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <label htmlFor="wa-phone" className="font-interface text-[12.5px] text-[var(--vyme-text-2)]">
        Phone number
      </label>
      <input
        id="wa-phone"
        name="phone"
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        value={phone}
        onChange={(event) => setPhone(event.target.value)}
        placeholder="+234 801 234 5678"
        className="mt-1.5 w-full rounded-[12px] border border-[var(--vyme-border)] bg-[var(--vyme-input-bg)] px-3.5 py-2.5 font-interface text-[14px] text-[var(--vyme-text)] outline-none transition placeholder:text-[var(--vyme-subtle)] focus:border-white/30"
      />
      <p className="mt-1.5 font-sans-app text-[12px] leading-relaxed text-[var(--vyme-muted)]">
        Use the country code. WhatsApp asks for this number when you type the code.
      </p>
      <button
        type="submit"
        disabled={busy}
        className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-full bg-white/10 px-4 py-2.5 font-interface text-[13.5px] font-medium text-[var(--vyme-text)] transition hover:bg-white/[0.16] disabled:opacity-60"
      >
        {busy ? <Spinner size={15} /> : <KeyRound size={15} />} {busy ? 'Asking WhatsApp…' : cta}
      </button>
    </form>
  );
}

/**
 * WhatsApp auth flow for the web app. It registers this browser as a `web`
 * client (token in localStorage), then creates a link and shows the Baileys QR
 * string until the phone scans it. The same link is reused after a reload.
 */
export function WhatsAppSheet({
  open,
  onClose,
  onLinksChange,
}: {
  open: boolean;
  onClose: () => void;
  onLinksChange: (links: WhatsAppLink[]) => void;
}) {
  const showToast = useStore((s) => s.showToast);
  const [links, setLinks] = useState<WhatsAppLink[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<Action>(null);
  const [confirmUnlink, setConfirmUnlink] = useState(false);
  const [mode, setMode] = useState<LinkMode>('qr');
  const [phone, setPhone] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);

  const publish = useCallback(
    (next: WhatsAppLink[]) => {
      setLinks(next);
      onLinksChange(next);
    },
    [onLinksChange],
  );

  const upsert = useCallback(
    (fresh: WhatsAppLink) => {
      setLinks((prev) => {
        const found = prev.some((link) => link.id === fresh.id);
        const next = found ? prev.map((link) => (link.id === fresh.id ? fresh : link)) : [fresh, ...prev];
        onLinksChange(next);
        return next;
      });
    },
    [onLinksChange],
  );

  const loadLinks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await ensureSession();
      publish(await listWhatsAppLinks());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [publish]);

  useEffect(() => {
    if (!open) return;
    setLinks([]);
    setMode('qr');
    setPhone('');
    setSettingsOpen(false);
    void loadLinks();
  }, [open, loadLinks]);

  const active =
    links.find((link) => link.status === 'linked') ||
    links.find((link) => link.status === 'pending') ||
    links[0] ||
    null;

  // Pairing: poll while pending. The QR changes every ~20 s, so keep the copy fresh.
  useEffect(() => {
    if (!open || !active || active.status !== 'pending') return;
    const id = window.setInterval(() => {
      getWhatsAppLink(active.id)
        .then((fresh) => {
          upsert(fresh);
          if (fresh.status === 'linked') showToast('WhatsApp linked');
        })
        .catch(() => {
          /* a short network blink must not kill the pairing sheet */
        });
    }, 2500);
    return () => window.clearInterval(id);
  }, [open, active?.id, active?.status, showToast, upsert]);

  const startLink = async () => {
    setAction('connect');
    setError(null);
    try {
      const link = await createWhatsAppLink();
      upsert(link);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAction(null);
    }
  };

  // Pair with a code: reuse the pending link, or create one first. Asking for a
  // code stops the QR stream for that link, so the sheet shows the code.
  const requestCode = async () => {
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 8) {
      setError('Type the full phone number with the country code.');
      return;
    }
    setAction('code');
    setError(null);
    try {
      const link = active && active.status === 'pending' ? active : await createWhatsAppLink();
      upsert(link);
      upsert(await requestWhatsAppPairingCode(link.id, digits));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAction(null);
    }
  };

  const reconnect = async () => {
    if (!active) return;
    setAction('connect');
    setError(null);
    try {
      upsert(await connectWhatsAppLink(active.id));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAction(null);
    }
  };

  const disconnect = async () => {
    if (!active) return;
    setAction('disconnect');
    setError(null);
    try {
      upsert(await disconnectWhatsAppLink(active.id));
      showToast('WhatsApp socket closed. The session is kept for a reconnect.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAction(null);
    }
  };

  const unlink = async () => {
    if (!active) return;
    setAction('unlink');
    setError(null);
    try {
      await deleteWhatsAppLink(active.id);
      clearSession();
      showToast('WhatsApp unlinked');
      await loadLinks();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAction(null);
    }
  };

  return (
    <>
    <Sheet open={open} onClose={onClose} title="WhatsApp">
      {loading ? (
        <div className="flex flex-col items-center gap-3 py-12 text-[var(--vyme-muted)]">
          <Spinner size={22} />
          <span className="font-sans-app text-[13px]">Setting up this browser's session…</span>
        </div>
      ) : !active ? (
        <div>
          <div className="rounded-[16px] bg-white/[0.04] px-4 py-4">
            <div className="font-interface text-[15px] font-medium text-[var(--vyme-text)]">Link a WhatsApp account</div>
            <p className="mt-1 font-sans-app text-[13px] leading-relaxed text-[var(--vyme-text-2)]">
              The agent reads and sends messages from the phone you pair here. Scan a QR code, or type a pairing code on
              the phone. Keep the phone online.
            </p>
            <ol className="mt-3 space-y-1.5 font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">
              <li>1. Open WhatsApp on the phone, then Linked devices.</li>
              <li>2. Scan the QR code, or tap Link with phone number instead.</li>
              <li>3. This page shows the session as connected.</li>
            </ol>
          </div>
          <LinkModeButtons mode={mode} onSelect={setMode} />
          {mode === 'qr' ? (
            <button
              type="button"
              onClick={() => void startLink()}
              disabled={action === 'connect'}
              className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-full bg-[var(--vyme-surface-3)] px-4 py-2.5 font-interface text-[14px] font-medium text-[var(--vyme-text)] transition hover:bg-white/[0.14] disabled:opacity-60"
            >
              {action === 'connect' ? (
                <>
                  <Spinner size={16} /> Starting…
                </>
              ) : (
                <>
                  <QrCode size={16} /> Start QR pairing
                </>
              )}
            </button>
          ) : (
            <PhoneForm
              phone={phone}
              setPhone={setPhone}
              busy={action === 'code'}
              cta="Get code"
              onSubmit={() => void requestCode()}
            />
          )}
          {error && <p className="mt-3 font-sans-app text-[12.5px] leading-relaxed text-[#fca5a5]">{error}</p>}
          {error && (
            <button
              type="button"
              onClick={() => void loadLinks()}
              className="mt-2 inline-flex items-center gap-1.5 font-interface text-[12.5px] text-[var(--vyme-text-2)] hover:text-[var(--vyme-text)]"
            >
              <RefreshCw size={13} /> Try again
            </button>
          )}
        </div>
      ) : active.status === 'pending' ? (
        <div>
          <LinkModeButtons mode={mode} onSelect={setMode} />
          {mode === 'code' ? (
            <PairingCodeView
              code={active.pairingCode ?? null}
              label={linkStatusLabel(active)}
              phone={phone}
              setPhone={setPhone}
              busy={action === 'code'}
              onSubmit={() => void requestCode()}
              onCancel={() => setConfirmUnlink(true)}
              cancelBusy={action === 'unlink'}
              error={error}
            />
          ) : active.pairingCode ? (
            <div className="mt-4">
              <div className="rounded-[16px] bg-white/[0.04] px-4 py-4 font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">
                A pairing code is waiting for this link. WhatsApp stops the QR code while a code is active. Cancel
                pairing, then start again to get a QR code.
              </div>
              <div className="mt-3 flex justify-center">
                <button
                  type="button"
                  onClick={() => setConfirmUnlink(true)}
                  disabled={action === 'unlink'}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#f87171]/30 bg-[#f87171]/10 px-3.5 py-2 font-interface text-[12.5px] text-[#fca5a5] transition hover:bg-[#f87171]/20 disabled:opacity-60"
                >
                  Cancel pairing
                </button>
              </div>
              {error && <p className="mt-3 font-sans-app text-[12.5px] text-[#fca5a5]">{error}</p>}
            </div>
          ) : (
            <div className="mt-4 flex flex-col items-center">
              <div className="rounded-[18px] bg-white p-3">
                {active.qr ? (
                  <QRCode value={active.qr} size={208} bgColor="#ffffff" fgColor="#0b0b0b" />
                ) : (
                  <div className="flex h-[208px] w-[208px] flex-col items-center justify-center gap-2 text-black/50">
                    <Spinner size={20} />
                    <span className="font-interface text-[12px]">Waiting for a QR code…</span>
                  </div>
                )}
              </div>
              <div className="mt-3 flex items-center gap-2 font-interface text-[12.5px] text-[var(--vyme-text-2)]">
                <Spinner size={13} className="text-[#fbbf24]" /> {linkStatusLabel(active)}
              </div>
              <p className="mt-1 max-w-[340px] text-center font-sans-app text-[12px] leading-relaxed text-[var(--vyme-muted)]">
                WhatsApp → Linked devices → Link a device. This code refreshes by itself every few seconds.
              </p>
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => active && void getWhatsAppLink(active.id).then(upsert).catch(() => {})}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-2 font-interface text-[12.5px] transition hover:bg-white/[0.08]"
                >
                  <RefreshCw size={13} /> Refresh code
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmUnlink(true)}
                  disabled={action === 'unlink'}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#f87171]/30 bg-[#f87171]/10 px-3.5 py-2 font-interface text-[12.5px] text-[#fca5a5] transition hover:bg-[#f87171]/20 disabled:opacity-60"
                >
                  Cancel pairing
                </button>
              </div>
              {error && <p className="mt-3 font-sans-app text-[12.5px] text-[#fca5a5]">{error}</p>}
            </div>
          )}
        </div>
      ) : active.status === 'linked' ? (
        <div>
          <div className="flex items-center gap-3 rounded-[16px] bg-[#4ade80]/10 px-4 py-3.5">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#4ade80]/15 text-[#4ade80]">
              <Check size={20} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="font-interface text-[15px] font-medium text-[var(--vyme-text)]">
                {active.phoneNumber ? `+${active.phoneNumber}` : 'WhatsApp linked'}
              </div>
              <div className="mt-0.5 truncate font-sans-app text-[12.5px] text-[var(--vyme-muted)]">
                {linkStatusLabel(active)} · session in {active.sessionStorage === 'db' ? 'Postgres' : 'disk'}
              </div>
            </div>
          </div>
          <div className="mt-3 rounded-[16px] bg-white/[0.03] px-4 py-3">
            <div className="font-interface text-[12.5px] text-[var(--vyme-text-2)]">Device</div>
            <div className="mt-0.5 font-sans-app text-[12.5px] text-[var(--vyme-muted)]">
              {active.device?.name || 'Web browser'} · {active.device?.fid || 'web device'}
            </div>
            <div className="mt-2 font-interface text-[12.5px] text-[var(--vyme-text-2)]">Linked</div>
            <div className="mt-0.5 font-sans-app text-[12.5px] text-[var(--vyme-muted)]">
              {active.linkedAt ? new Date(active.linkedAt).toLocaleString() : 'just now'}
            </div>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void disconnect()}
              disabled={action === 'disconnect'}
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-2 font-interface text-[13px] transition hover:bg-white/[0.08] disabled:opacity-60"
            >
              {action === 'disconnect' ? <Spinner size={14} /> : <Unplug size={14} />} Disconnect
            </button>
            <button
              type="button"
              onClick={() => setConfirmUnlink(true)}
              disabled={action === 'unlink'}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#f87171]/30 bg-[#f87171]/10 px-3.5 py-2 font-interface text-[13px] text-[#fca5a5] transition hover:bg-[#f87171]/20 disabled:opacity-60"
            >
              <LogOut size={14} /> Unlink
            </button>
          </div>
          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            className="mt-4 flex w-full items-center justify-center gap-2 rounded-full bg-white px-4 py-2.5 font-interface text-[14px] font-medium text-black transition hover:bg-white/90"
          >
            <Settings2 size={16} /> Connector settings
          </button>
          {error && <p className="mt-3 font-sans-app text-[12.5px] text-[#fca5a5]">{error}</p>}
        </div>
      ) : (
        <div>
          <div className="flex items-center gap-3 rounded-[16px] bg-white/[0.04] px-4 py-3.5">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#fbbf24]/15 text-[#fbbf24]">
              <Unplug size={18} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="font-interface text-[15px] font-medium text-[var(--vyme-text)]">{linkStatusLabel(active)}</div>
              <div className="mt-0.5 font-sans-app text-[12.5px] text-[var(--vyme-muted)]">
                {active.status === 'logged_out'
                  ? 'The phone removed this device. Unlink, then pair again.'
                  : 'The socket is closed but the session is kept. Reconnect to reuse it.'}
              </div>
            </div>
          </div>
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void reconnect()}
              disabled={action === 'connect'}
              className="inline-flex items-center gap-1.5 rounded-full bg-white px-4 py-2 font-interface text-[13px] font-medium text-black transition hover:bg-white/90 disabled:opacity-60"
            >
              {action === 'connect' ? <Spinner size={14} /> : <RefreshCw size={14} />} Reconnect
            </button>
            <button
              type="button"
              onClick={() => setConfirmUnlink(true)}
              disabled={action === 'unlink'}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#f87171]/30 bg-[#f87171]/10 px-3.5 py-2 font-interface text-[13px] text-[#fca5a5] transition hover:bg-[#f87171]/20 disabled:opacity-60"
            >
              <LogOut size={14} /> Unlink
            </button>
          </div>
          {error && <p className="mt-3 font-sans-app text-[12.5px] text-[#fca5a5]">{error}</p>}
        </div>
      )}
      <ConfirmDialog
        open={confirmUnlink}
        title="Unlink WhatsApp"
        message="This removes the link and wipes the saved session. The phone must scan a new QR code to link again."
        confirmLabel="Unlink"
        onCancel={() => setConfirmUnlink(false)}
        onConfirm={() => {
          setConfirmUnlink(false);
          void unlink();
        }}
      />
    </Sheet>
    <ConnectorSettingsSheet
      open={settingsOpen && Boolean(active && active.status === 'linked')}
      link={active}
      onClose={() => setSettingsOpen(false)}
      onOpenChats={() => {
        if (!active) return;
        setSettingsOpen(false);
        onClose();
        useStore.getState().setView('connectorChats');
        navigate(connectorChatsPath(active.id));
      }}
    />
    </>
  );
}
