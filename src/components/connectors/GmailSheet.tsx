import { useCallback, useEffect, useState } from 'react';
import { oauthReturnUrl } from '../../lib/servers';
import { openExternalUrl } from '../../lib/platform';
import { Check, Mail, RefreshCw, Star, Trash2 } from 'lucide-react';
import { useStore } from '../../store';
import { ConfirmDialog, Sheet, Spinner } from '../ui';
import {
  connectGmail,
  deleteGmailAccount,
  ensureSession,
  listGmailAccounts,
  setDefaultGmailAccount,
  type GmailAccount,
} from '../../lib/aicode';

type Action = 'connect' | 'default' | 'remove' | null;

function accountStatusLabel(account: GmailAccount): string {
  switch (account.status) {
    case 'connected':
      return 'Connected';
    case 'reauthorization_required':
      return 'Reconnect needed';
    case 'disconnected':
      return 'Disconnected';
    default:
      return account.status || 'Unknown';
  }
}

/**
 * Gmail connector sheet. Connect opens Google OAuth in this tab; Google
 * returns to the Vyme app with ?gmail=connected (or an error message).
 * Multiple accounts can be connected; the default one is used by the agent.
 */
export function GmailSheet({
  open,
  onClose,
  onAccountsChange,
}: {
  open: boolean;
  onClose: () => void;
  onAccountsChange: (accounts: GmailAccount[]) => void;
}) {
  const showToast = useStore((s) => s.showToast);
  const [accounts, setAccounts] = useState<GmailAccount[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [action, setAction] = useState<Action>(null);
  const [confirmRemove, setConfirmRemove] = useState<GmailAccount | null>(null);

  const publish = useCallback(
    (next: GmailAccount[]) => {
      setAccounts(next);
      onAccountsChange(next);
    },
    [onAccountsChange],
  );

  const loadAccounts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await ensureSession();
      publish(await listGmailAccounts());
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [publish]);

  useEffect(() => {
    if (!open) return;
    setAccounts([]);
    setError(null);
    void loadAccounts();
  }, [open, loadAccounts]);

  const connect = async () => {
    setAction('connect');
    setError(null);
    try {
      const returnUrl = oauthReturnUrl();
      const res = await connectGmail(returnUrl);
      if (!res?.url) throw new Error('The server did not return a Google sign-in link.');
      await openExternalUrl(res.url);
    } catch (e) {
      setError((e as Error).message);
      setAction(null);
    }
  };

  const makeDefault = async (account: GmailAccount) => {
    setAction('default');
    setError(null);
    try {
      await setDefaultGmailAccount(account.id);
      publish(
        accounts.map((entry) => ({
          ...entry,
          isDefault: entry.id === account.id,
          updatedAt: entry.id === account.id ? new Date().toISOString() : entry.updatedAt,
        })),
      );
      showToast(`${account.email || 'Account'} is the default Gmail account`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAction(null);
    }
  };

  const remove = async (account: GmailAccount) => {
    setAction('remove');
    setError(null);
    try {
      await deleteGmailAccount(account.id);
      showToast('Gmail account disconnected');
      await loadAccounts();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAction(null);
    }
  };

  return (
    <>
      <Sheet open={open} onClose={onClose} title="Gmail">
        {loading ? (
          <div className="flex flex-col items-center gap-3 py-12 text-[var(--vyme-muted)]">
            <Spinner size={22} />
            <span className="font-sans-app text-[13px]">Checking connected accounts…</span>
          </div>
        ) : (
          <div>
            {accounts.length === 0 ? (
              <div className="rounded-[16px] bg-white/[0.04] px-4 py-4">
                <div className="font-interface text-[15px] font-medium text-[var(--vyme-text)]">Connect a Gmail account</div>
                <p className="mt-1 font-sans-app text-[13px] leading-relaxed text-[var(--vyme-text-2)]">
                  Sign in with the Google account you want Vyme to manage. Vyme can then read and search email, send
                  messages and replies, write drafts, manage labels and clean up mail.
                </p>
                <ol className="mt-3 space-y-1.5 font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">
                  <li>1. Tap Connect Gmail. A Google sign-in page opens in this tab.</li>
                  <li>2. Choose the Google account and allow the Gmail permissions.</li>
                  <li>3. Google sends you back here. The account shows as connected.</li>
                </ol>
              </div>
            ) : (
              <div className="space-y-2">
                {accounts.map((account) => {
                  const connected = account.status === 'connected';
                  return (
                    <div key={account.id} className="rounded-[16px] bg-white/[0.04] px-4 py-3.5">
                      <div className="flex items-center gap-3">
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[#ea4335]/15 text-[#ff6b5b]">
                          {account.avatarUrl ? (
                            <img src={account.avatarUrl} alt="" className="h-full w-full object-cover" />
                          ) : (
                            <Mail size={20} />
                          )}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="truncate font-interface text-[15px] font-medium text-[var(--vyme-text)]">
                              {account.email || account.title || 'Gmail account'}
                            </span>
                            {account.isDefault && connected && (
                              <span className="shrink-0 rounded-full bg-[#4ade80]/15 px-2 py-0.5 font-interface text-[10.5px] text-[#4ade80]">
                                Default
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 truncate font-sans-app text-[12.5px] text-[var(--vyme-muted)]">
                            {[account.name, account.messagesTotal != null ? `${account.messagesTotal} messages` : null]
                              .filter(Boolean)
                              .join(' · ') || account.email}
                          </div>
                          <div
                            className={
                              connected
                                ? 'mt-1 font-interface text-[12px] text-[#4ade80]'
                                : 'mt-1 font-interface text-[12px] text-[#fbbf24]'
                            }
                          >
                            {connected ? (
                              <span className="inline-flex items-center gap-1">
                                <Check size={12} /> {accountStatusLabel(account)}
                              </span>
                            ) : (
                              accountStatusLabel(account)
                            )}
                          </div>
                        </div>
                      </div>
                      {!connected && account.lastError && (
                        <p className="mt-2 font-sans-app text-[12px] leading-relaxed text-[var(--vyme-muted)]">
                          {account.lastError}
                        </p>
                      )}
                      <div className="mt-3 flex flex-wrap gap-2">
                        {connected && !account.isDefault && (
                          <button
                            type="button"
                            onClick={() => void makeDefault(account)}
                            disabled={action !== null}
                            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-1.5 font-interface text-[12.5px] transition hover:bg-white/[0.08] disabled:opacity-60"
                          >
                            {action === 'default' ? <Spinner size={13} /> : <Star size={13} />} Set as default
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setConfirmRemove(account)}
                          disabled={action !== null}
                          className="inline-flex items-center gap-1.5 rounded-full border border-[#f87171]/30 bg-[#f87171]/10 px-3.5 py-1.5 font-interface text-[12.5px] text-[#fca5a5] transition hover:bg-[#f87171]/20 disabled:opacity-60"
                        >
                          <Trash2 size={13} /> Disconnect
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <button
              type="button"
              onClick={() => void connect()}
              disabled={action === 'connect'}
              className="mt-4 inline-flex w-full items-center justify-center gap-2 rounded-full bg-white px-4 py-2.5 font-interface text-[14px] font-medium text-black transition hover:bg-white/90 disabled:opacity-60"
            >
              {action === 'connect' ? <Spinner size={15} /> : <Mail size={16} />}
              {action === 'connect'
                ? 'Opening Google…'
                : accounts.length === 0
                  ? 'Connect Gmail'
                  : 'Connect another account'}
            </button>

            {accounts.some((account) => account.status === 'reauthorization_required') && (
              <p className="mt-3 font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">
                An account marked "Reconnect needed" lost its Google permission. Connect it again with the same Google
                account to renew it.
              </p>
            )}

            {error && (
              <p className="mt-3 font-sans-app text-[12.5px] leading-relaxed text-[#fca5a5]">{error}</p>
            )}
            {error && (
              <button
                type="button"
                onClick={() => void loadAccounts()}
                className="mt-2 inline-flex items-center gap-1.5 font-interface text-[12.5px] text-[var(--vyme-text-2)] hover:text-[var(--vyme-text)]"
              >
                <RefreshCw size={13} /> Try again
              </button>
            )}
          </div>
        )}
        <ConfirmDialog
          open={confirmRemove !== null}
          title="Disconnect Gmail account"
          message="This removes the account from Vyme and revokes the Google token. The agent will no longer manage it. You can connect it again later."
          confirmLabel="Disconnect"
          onCancel={() => setConfirmRemove(null)}
          onConfirm={() => {
            const target = confirmRemove;
            setConfirmRemove(null);
            if (target) void remove(target);
          }}
        />
      </Sheet>
    </>
  );
}
