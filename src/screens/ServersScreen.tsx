import { useState } from 'react';
import {
  ArrowRight,
  Check,
  CircleAlert,
  Info,
  Plus,
  Server,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { ConfirmDialog, Spinner } from '../components/ui';
import { Mascot } from '../components/Mascot';
import { cn } from '../lib/utils';
import {
  addServer,
  removeServer,
  serverUrlLabel,
  setActiveServer,
  useServers,
  verifyServer,
  type ServerEntry,
  type VerifyResult,
} from '../lib/servers';

type CheckState = { status: 'idle' | 'checking' | 'ok' | 'error'; result?: VerifyResult };

function initialCheck(): CheckState {
  return { status: 'idle' };
}

function CheckResult({ state }: { state: CheckState }) {
  if (state.status === 'checking') {
    return (
      <div className="mt-3 flex items-center gap-2 rounded-[14px] border border-[var(--vyme-border)] bg-white/[0.03] px-3.5 py-3 font-sans-app text-[13px] text-[var(--vyme-text-2)]">
        <Spinner size={14} />
        Checking the server…
      </div>
    );
  }
  const result = state.result;
  if (!result || state.status === 'idle') return null;
  if (state.status === 'ok' && result.health) {
    const health = result.health;
    return (
      <div className="mt-3 rounded-[14px] border border-[#4ade80]/25 bg-[#4ade80]/[0.07] px-3.5 py-3">
        <div className="flex items-center gap-2 font-interface text-[13px] font-medium text-[#86efac]">
          <Check size={15} strokeWidth={2.2} />
          Server is online
        </div>
        <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 font-sans-app text-[12px] text-[var(--vyme-muted)]">
          <span>
            Version <span className="text-[var(--vyme-text-2)]">{health.version || '—'}</span>
          </span>
          <span>
            Answer time <span className="text-[var(--vyme-text-2)]">{result.latencyMs ?? 0} ms</span>
          </span>
          {(health.workspaceName || health.workspace) && (
            <span className="col-span-2 truncate">
              Workspace <span className="text-[var(--vyme-text-2)]">{health.workspaceName || health.workspace}</span>
            </span>
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="mt-3 rounded-[14px] border border-[#f87171]/25 bg-[#f87171]/[0.07] px-3.5 py-3">
      <div className="flex items-start gap-2 font-sans-app text-[13px] leading-relaxed text-[#fca5a5]">
        <CircleAlert size={15} className="mt-0.5 shrink-0" />
        <span>{result.error || 'Connection failed.'}</span>
      </div>
    </div>
  );
}

function Heading({ onboarding }: { onboarding: boolean }) {
  if (onboarding) {
    return (
      <div className="relative overflow-hidden rounded-[28px] border border-white/[0.07] bg-[linear-gradient(160deg,#232323_0%,#181818_55%,#101010_100%)] px-5 pb-7 pt-7 text-center">
        <div
          className="pointer-events-none absolute left-1/2 top-[-70px] h-[240px] w-[240px] -translate-x-1/2 rounded-full opacity-70 blur-2xl"
          style={{ background: 'radial-gradient(circle, rgba(241,238,255,0.22) 0%, rgba(241,238,255,0) 70%)' }}
        />
        <div className="relative flex justify-center">
          <Mascot size={112} />
        </div>
        <div className="relative mt-2 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/[0.05] px-3 py-1 font-interface text-[10.5px] font-medium uppercase tracking-[0.18em] text-[var(--vyme-muted)]">
          Vyme Agent
        </div>
        <h1 className="relative mt-3 font-serif-app text-[31px] font-semibold leading-[1.08] tracking-tight text-[var(--vyme-text)]">
          Connect your server
        </h1>
        <p className="relative mx-auto mt-2.5 max-w-[350px] font-sans-app text-[14px] leading-relaxed text-[var(--vyme-text-2)]">
          Vyme runs on your computer or server. Add its address to start. You can connect more than one server and
          switch between them at any time.
        </p>
      </div>
    );
  }
  return (
    <div className="mb-6 mt-6">
      <h1 className="font-serif-app text-[32px] font-semibold leading-tight text-[var(--vyme-text)]">Servers</h1>
      <p className="mt-1.5 font-sans-app text-[13.5px] leading-relaxed text-[var(--vyme-muted)]">
        Connect to your own Vyme servers and switch between them. Each server keeps its own projects, chats and
        settings.
      </p>
    </div>
  );
}

export function ServersScreen({ onboarding = false }: { onboarding?: boolean }) {
  const { servers, active } = useServers();

  const [formOpen, setFormOpen] = useState(servers.length === 0);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [formCheck, setFormCheck] = useState<CheckState>(initialCheck);
  const [formError, setFormError] = useState<string | null>(null);
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const [checks, setChecks] = useState<Record<string, CheckState>>({});
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<ServerEntry | null>(null);

  const showForm = onboarding || formOpen;

  const resetFormState = () => {
    setFormError(null);
    setFormCheck(initialCheck());
  };

  const verifyForm = async () => {
    if (!address.trim()) return;
    setFormError(null);
    setFormCheck({ status: 'checking' });
    const result = await verifyServer(address);
    setFormCheck({ status: result.ok ? 'ok' : 'error', result });
  };

  const submitAdd = () => {
    setFormError(null);
    setJustAdded(null);
    try {
      const entry = addServer({ name, url: address });
      setName('');
      setAddress('');
      setFormCheck(initialCheck());
      setJustAdded(entry.name);
      if (!onboarding) setFormOpen(false);
    } catch (e) {
      setFormError((e as Error).message);
    }
  };

  const verifyOne = async (entry: ServerEntry) => {
    setChecks((prev) => ({ ...prev, [entry.id]: { status: 'checking' } }));
    const result = await verifyServer(entry.url);
    setChecks((prev) => ({ ...prev, [entry.id]: { status: result.ok ? 'ok' : 'error', result } }));
  };

  const connect = (entry: ServerEntry) => {
    if (connectingId) return;
    setConnectingId(entry.id);
    try {
      setActiveServer(entry.id);
    } catch (e) {
      setConnectingId(null);
      setFormError((e as Error).message);
      return;
    }
    // Reload at the root so all stores and sockets start against the new server.
    window.setTimeout(() => window.location.replace('/'), 120);
  };

  const content = (
    <>
      <Heading onboarding={onboarding} />

      {/* Saved servers */}
      {servers.length > 0 && (
        <div className="mt-5">
          <div className="mb-2.5 flex items-center justify-between px-1">
            <span className="font-interface text-[11.5px] font-semibold uppercase tracking-[0.16em] text-[var(--vyme-muted)]">
              Your servers
            </span>
            <span className="font-interface text-[12px] text-[var(--vyme-subtle)]">
              {servers.length} saved
            </span>
          </div>
          <div className="space-y-3">
            {servers.map((entry) => {
              const isActive = active?.id === entry.id;
              const check = checks[entry.id] || initialCheck();
              return (
                <div
                  key={entry.id}
                  className={cn(
                    'rounded-[20px] border p-4 transition',
                    isActive
                      ? 'border-[#4ade80]/35 bg-[linear-gradient(150deg,rgba(74,222,128,0.11),rgba(74,222,128,0.02))]'
                      : 'border-[var(--vyme-border)] bg-[var(--vyme-surface)]',
                  )}
                >
                  <div className="flex items-start gap-3">
                    <span
                      className={cn(
                        'flex h-11 w-11 shrink-0 items-center justify-center rounded-[14px]',
                        isActive ? 'bg-[#4ade80]/15 text-[#4ade80]' : 'bg-white/[0.06] text-[var(--vyme-text-2)]',
                      )}
                    >
                      <Server size={21} strokeWidth={1.7} />
                    </span>
                    <div className="min-w-0 flex-1 pt-0.5">
                      <div className="flex items-center gap-2">
                        <span className="truncate font-interface text-[16px] font-medium text-[var(--vyme-text)]">
                          {entry.name}
                        </span>
                        {isActive && (
                          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-[#4ade80]/15 px-2.5 py-0.5 font-interface text-[10.5px] font-medium text-[#4ade80]">
                            <span className="h-1.5 w-1.5 rounded-full bg-[#4ade80]" />
                            Active
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 truncate font-mono-app text-[11.5px] text-[var(--vyme-muted)]">
                        {serverUrlLabel(entry.url)}
                      </div>
                    </div>
                  </div>

                  <CheckResult state={check} />

                  <div className="mt-3.5 flex flex-wrap items-center gap-2">
                    {!isActive && (
                      <button
                        type="button"
                        onClick={() => connect(entry)}
                        disabled={connectingId !== null}
                        className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[var(--vyme-text)] px-4 font-interface text-[13px] font-medium text-[var(--vyme-bg)] transition hover:opacity-90 disabled:opacity-50"
                      >
                        {connectingId === entry.id ? <Spinner size={14} /> : <ArrowRight size={14} />}
                        {connectingId === entry.id ? 'Connecting…' : 'Connect'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void verifyOne(entry)}
                      disabled={check.status === 'checking'}
                      className="inline-flex h-9 items-center gap-1.5 rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 font-interface text-[13px] text-[var(--vyme-text-2)] transition hover:bg-white/[0.08] hover:text-[var(--vyme-text)] disabled:opacity-50"
                    >
                      {check.status === 'checking' ? <Spinner size={14} /> : <ShieldCheck size={14} />}
                      Verify
                    </button>
                    {!entry.isLocal && (
                      <button
                        type="button"
                        aria-label={`Remove ${entry.name}`}
                        onClick={() => setConfirmDelete(entry)}
                        className="ml-auto flex h-9 w-9 items-center justify-center rounded-full text-[var(--vyme-muted)] transition hover:bg-[#f87171]/10 hover:text-[#f87171]"
                      >
                        <Trash2 size={16} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {onboarding && !active && (
            <p className="mt-3 px-1 text-center font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">
              Tap <span className="text-[var(--vyme-text-2)]">Connect</span> on a server to open Vyme Agent. Add as many
              servers as you like now, or later under Settings → Servers.
            </p>
          )}
        </div>
      )}

      {/* Add server */}
      {!showForm && (
        <button
          type="button"
          onClick={() => {
            resetFormState();
            setJustAdded(null);
            setFormOpen(true);
          }}
          className="mt-4 flex h-[52px] w-full items-center justify-center gap-2 rounded-[16px] border border-dashed border-[var(--vyme-border)] bg-[var(--vyme-surface)] font-interface text-[14px] font-medium text-[var(--vyme-text-2)] transition hover:border-white/25 hover:text-[var(--vyme-text)]"
        >
          <Plus size={17} />
          Add server
        </button>
      )}

      {showForm && (
        <div className="mt-5 rounded-[22px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)] p-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white/[0.06] text-[var(--vyme-text-2)]">
              <Plus size={16} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="font-interface text-[15.5px] font-medium text-[var(--vyme-text)]">Add a server</div>
              <div className="font-sans-app text-[12.5px] text-[var(--vyme-muted)]">
                Use your computer's address and the server port.
              </div>
            </div>
            {!onboarding && (
              <button
                type="button"
                aria-label="Close add server form"
                onClick={() => {
                  setFormOpen(false);
                  resetFormState();
                  setJustAdded(null);
                }}
                className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--vyme-muted)] transition hover:bg-white/[0.08] hover:text-[var(--vyme-text)]"
              >
                <X size={16} />
              </button>
            )}
          </div>

          <div className="mt-4 space-y-3">
            <label className="block">
              <span className="mb-1.5 block font-interface text-[12.5px] text-[var(--vyme-text-2)]">
                Name <span className="text-[var(--vyme-subtle)]">(optional)</span>
              </span>
              <input
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setJustAdded(null);
                }}
                placeholder="Home computer"
                autoComplete="off"
                spellCheck={false}
                className="h-12 w-full rounded-[14px] border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 font-sans-app text-[15px] text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)] focus:border-white/30"
              />
            </label>
            <label className="block">
              <span className="mb-1.5 block font-interface text-[12.5px] text-[var(--vyme-text-2)]">
                Server address
              </span>
              <input
                value={address}
                onChange={(e) => {
                  setAddress(e.target.value);
                  resetFormState();
                  setJustAdded(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    submitAdd();
                  }
                }}
                placeholder="http://192.168.1.20:4319"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                className="h-12 w-full rounded-[14px] border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 font-mono-app text-[14px] text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)] focus:border-white/30"
              />
            </label>
          </div>

          <div className="mt-3 flex gap-2.5 rounded-[14px] bg-white/[0.035] px-3.5 py-3">
            <Info size={15} className="mt-0.5 shrink-0 text-[var(--vyme-blue)]" />
            <div className="min-w-0 font-sans-app text-[12px] leading-relaxed text-[var(--vyme-muted)]">
              On the computer that runs Vyme, start the server with{' '}
              <code className="break-all rounded-[5px] bg-white/[0.07] px-1.5 py-0.5 font-mono-app text-[11px] text-[var(--vyme-text-2)]">
                vyme serve --host 0.0.0.0
              </code>
              . Then open{' '}
              <span className="text-[var(--vyme-text-2)]">http://&lt;computer-ip&gt;:4319</span>. The phone and the
              computer must be on the same network.
            </div>
          </div>

          <CheckResult state={formCheck} />

          {formError && (
            <div className="mt-3 flex items-start gap-2 rounded-[14px] border border-[#f87171]/25 bg-[#f87171]/[0.07] px-3.5 py-3 font-sans-app text-[13px] leading-relaxed text-[#fca5a5]">
              <CircleAlert size={15} className="mt-0.5 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          {justAdded && (
            <div className="mt-3 flex items-start gap-2 rounded-[14px] border border-[#4ade80]/25 bg-[#4ade80]/[0.07] px-3.5 py-3 font-sans-app text-[13px] leading-relaxed text-[#86efac]">
              <Check size={15} className="mt-0.5 shrink-0" />
              <span>
                {justAdded} was added.{onboarding ? ' Tap Connect on its card above to open Vyme Agent.' : ''}
              </span>
            </div>
          )}

          <div className="mt-4 flex gap-2.5">
            <button
              type="button"
              onClick={() => void verifyForm()}
              disabled={!address.trim() || formCheck.status === 'checking'}
              className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-full border border-[var(--vyme-border)] bg-white/[0.04] font-interface text-[14px] font-medium text-[var(--vyme-text)] transition hover:bg-white/[0.08] disabled:opacity-40"
            >
              {formCheck.status === 'checking' ? <Spinner size={15} /> : <ShieldCheck size={15} />}
              Verify
            </button>
            <button
              type="button"
              onClick={submitAdd}
              disabled={!address.trim()}
              className="inline-flex h-11 flex-1 items-center justify-center gap-1.5 rounded-full bg-[var(--vyme-text)] font-interface text-[14px] font-medium text-[var(--vyme-bg)] transition hover:opacity-90 disabled:opacity-40"
            >
              <Plus size={15} />
              Add server
            </button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmDelete !== null}
        title="Remove server"
        message={`Remove "${confirmDelete?.name || ''}" from your list? This does not delete any data on the server.`}
        confirmLabel="Remove"
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (confirmDelete) removeServer(confirmDelete.id);
          setConfirmDelete(null);
        }}
      />
    </>
  );

  if (onboarding) {
    return (
      <div className="relative h-full w-full overflow-y-auto overscroll-contain bg-[var(--vyme-bg)] text-[var(--vyme-text)]">
        <div
          className="pointer-events-none fixed inset-x-0 top-[-140px] h-[360px] opacity-60"
          style={{ background: 'radial-gradient(ellipse at top, rgba(255,255,255,0.08) 0%, rgba(255,255,255,0) 65%)' }}
        />
        <div className="relative pt-safe pb-safe">
          <div className="mx-auto w-full max-w-[520px] px-4 pb-10 pt-5">{content}</div>
        </div>
      </div>
    );
  }

  return <div>{content}</div>;
}
