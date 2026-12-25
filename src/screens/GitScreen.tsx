import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  GitBranch,
  GitCommitHorizontal,
  History,
  Menu,
  RefreshCw,
  Send,
} from 'lucide-react';
import { useStore } from '../store';
import { updateQuery } from '../lib/router';
import { getJson, postJson } from '../lib/api';
import { ConfirmDialog, IconButton, Sheet, Spinner } from '../components/ui';
import { cn, timeAgo } from '../lib/utils';

interface GitStatus {
  isRepo: boolean;
  branch?: string;
  ahead?: number;
  behind?: number;
  files?: { path: string; status: string; staged: boolean }[];
  error?: string;
}

interface GitCommit {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  message: string;
  refs: string;
}

const STATUS_META: Record<string, { label: string; color: string }> = {
  M: { label: 'Modified', color: '#fbbf24' },
  A: { label: 'Added', color: '#4ade80' },
  D: { label: 'Deleted', color: '#f87171' },
  R: { label: 'Renamed', color: '#6aabf1' },
  C: { label: 'Copied', color: '#6aabf1' },
  '?': { label: 'Untracked', color: '#4ade80' },
  U: { label: 'Conflict', color: '#f87171' },
};

export function GitScreen() {
  const setDrawerOpen = useStore((s) => s.setDrawerOpen);
  const setView = useStore((s) => s.setView);
  const showToast = useStore((s) => s.showToast);

  const [status, setStatus] = useState<GitStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'changes' | 'history'>('changes');
  const [diffFile, setDiffFile] = useState<string | null>(null);
  const [diffText, setDiffText] = useState('');
  const [diffLoading, setDiffLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [committing, setCommitting] = useState(false);
  const [commits, setCommits] = useState<GitCommit[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [branches, setBranches] = useState<{ current: string; branches: string[] }>({ current: '', branches: [] });
  const [branchSheet, setBranchSheet] = useState(false);
  const [checkoutTarget, setCheckoutTarget] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getJson<GitStatus>('/api/git/status');
      setStatus(res);
    } catch (e) {
      setStatus({ isRepo: false, error: (e as Error).message });
    } finally {
      setLoading(false);
    }
  }, []);

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    try {
      const res = await getJson<{ commits: GitCommit[] }>('/api/git/log?limit=40');
      setCommits(res.commits || []);
    } catch {
      setCommits([]);
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  const loadBranches = useCallback(async () => {
    try {
      const res = await getJson<{ current: string; branches: string[] }>('/api/git/branches');
      setBranches({ current: res.current || '', branches: res.branches || [] });
    } catch {
      setBranches({ current: '', branches: [] });
    }
  }, []);

  useEffect(() => {
    void loadStatus();
    void loadBranches();
  }, [loadStatus, loadBranches]);

  useEffect(() => {
    if (tab === 'history') void loadHistory();
  }, [tab, loadHistory]);

  const openDiff = useCallback(async (file: string) => {
    setDiffFile(file);
    setDiffText('');
    setDiffLoading(true);
    try {
      const res = await getJson<{ diff: string }>(`/api/git/diff?path=${encodeURIComponent(file)}`);
      setDiffText(res.diff || '(No diff available — the file may be untracked or newly added.)');
    } catch (e) {
      setDiffText(`Could not load diff: ${(e as Error).message}`);
    } finally {
      setDiffLoading(false);
    }
  }, []);

  // Restore the tab, diff sheet and branch sheet from the URL, then keep the URL in sync.
  const restoredRef = useRef(false);
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    const params = new URLSearchParams(window.location.search);
    if (params.get('tab') === 'history') setTab('history');
    if (params.get('branches') === '1') setBranchSheet(true);
    const diff = params.get('diff');
    if (diff) void openDiff(diff);
    setRestored(true);
  }, [openDiff]);

  useEffect(() => {
    if (!restored) return;
    updateQuery({
      tab: tab === 'history' ? 'history' : null,
      diff: diffFile || null,
      branches: branchSheet ? '1' : null,
    });
  }, [restored, tab, diffFile, branchSheet]);

  const commit = async () => {
    if (!message.trim()) {
      showToast('Write a commit message first.', 'error');
      return;
    }
    setCommitting(true);
    try {
      const res = await postJson<{ ok: boolean; output: string }>('/api/git/commit', { message: message.trim() });
      showToast('Committed');
      setMessage('');
      await loadStatus();
      if (tab === 'history') await loadHistory();
      void res;
    } catch (e) {
      showToast(`Commit failed: ${(e as Error).message}`, 'error');
    } finally {
      setCommitting(false);
    }
  };

  const checkout = async (branch: string) => {
    setCheckoutTarget(null);
    try {
      await postJson('/api/git/checkout', { branch });
      showToast(`Switched to ${branch}`);
      await loadStatus();
      await loadBranches();
    } catch (e) {
      showToast(`Checkout failed: ${(e as Error).message}`, 'error');
    }
  };

  const files = status?.files || [];
  const diffLines = useMemo(() => diffText.split('\n'), [diffText]);

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--vyme-bg)]">
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-[var(--vyme-border)] bg-[var(--vyme-surface)] px-1.5">
        <IconButton label="Menu" className="md:hidden" onClick={() => setDrawerOpen(true)}>
          <Menu size={19} />
        </IconButton>
        <div className="min-w-0 flex-1 px-1">
          <div className="font-serif-app text-[17px] font-medium text-[var(--vyme-text)]">Git</div>
        </div>
        <button
          type="button"
          onClick={() => setView('chat')}
          className="mr-1 rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-3 py-1.5 font-interface text-[12px] text-[var(--vyme-text-2)] hover:bg-white/[0.08]"
        >
          ← Chat
        </button>
        <IconButton label="Refresh" onClick={() => { void loadStatus(); void loadBranches(); if (tab === 'history') void loadHistory(); }}>
          {loading ? <Spinner size={16} /> : <RefreshCw size={18} />}
        </IconButton>
      </header>

      {loading && !status ? (
        <div className="flex flex-1 items-center justify-center text-[var(--vyme-muted)]">
          <Spinner size={22} />
        </div>
      ) : !status?.isRepo ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
          <GitBranch size={30} className="text-[var(--vyme-muted)]" />
          <div className="font-serif-app text-[19px] text-[var(--vyme-text)]">Not a git repository</div>
          <p className="max-w-sm font-sans-app text-[13.5px] leading-relaxed text-[var(--vyme-muted)]">
            The workspace folder is not inside a git repository. Run <span className="font-mono-app text-[12.5px]">git init</span> in the workspace terminal to start tracking changes.
          </p>
        </div>
      ) : (
        <>
          {/* Repo summary */}
          <div className="mx-auto w-full max-w-[860px] px-4 pt-3.5">
            <div className="flex flex-wrap items-center gap-2 rounded-[16px] bg-[var(--vyme-surface)] px-4 py-3">
              <button
                type="button"
                onClick={() => setBranchSheet(true)}
                className="flex items-center gap-2 rounded-full bg-white/[0.07] px-3 py-1.5 font-mono-app text-[12.5px] text-[var(--vyme-text)] transition hover:bg-white/[0.12]"
              >
                <GitBranch size={14} />
                {status.branch || 'detached'}
                <ChevronRight size={13} className="text-[var(--vyme-muted)]" />
              </button>
              {(status.ahead || 0) > 0 && (
                <span className="flex items-center gap-1 font-mono-app text-[12px] text-[var(--vyme-green)]">
                  <ArrowUp size={13} /> {status.ahead}
                </span>
              )}
              {(status.behind || 0) > 0 && (
                <span className="flex items-center gap-1 font-mono-app text-[12px] text-[var(--vyme-red)]">
                  <ArrowDown size={13} /> {status.behind}
                </span>
              )}
              <span className="ml-auto font-interface text-[12.5px] text-[var(--vyme-muted)]">
                {files.length === 0 ? 'Working tree clean' : `${files.length} change${files.length === 1 ? '' : 's'}`}
              </span>
            </div>

            {/* Tabs */}
            <div className="mt-4 flex gap-1 rounded-full bg-white/[0.05] p-1">
              <button
                type="button"
                onClick={() => setTab('changes')}
                className={cn(
                  'flex flex-1 items-center justify-center gap-1.5 rounded-full py-2 font-interface text-[13px] transition',
                  tab === 'changes' ? 'bg-[var(--vyme-text)] text-[var(--vyme-bg)]' : 'text-[var(--vyme-muted)] hover:text-[var(--vyme-text)]',
                )}
              >
                <GitCommitHorizontal size={15} /> Changes
                {files.length > 0 && (
                  <span className={cn('rounded-full px-1.5 py-0.5 text-[10.5px]', tab === 'changes' ? 'bg-black/10' : 'bg-white/10')}>{files.length}</span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setTab('history')}
                className={cn(
                  'flex flex-1 items-center justify-center gap-1.5 rounded-full py-2 font-interface text-[13px] transition',
                  tab === 'history' ? 'bg-[var(--vyme-text)] text-[var(--vyme-bg)]' : 'text-[var(--vyme-muted)] hover:text-[var(--vyme-text)]',
                )}
              >
                <History size={15} /> History
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="mx-auto w-full max-w-[860px] px-4 pb-8 pt-3">
              {tab === 'changes' ? (
                <>
                  <div className="mb-3 overflow-hidden rounded-[16px] bg-[var(--vyme-surface)]">
                    {files.length === 0 ? (
                      <div className="flex items-center gap-2 px-4 py-4 font-sans-app text-[13.5px] text-[var(--vyme-muted)]">
                        <Check size={15} className="text-[var(--vyme-green)]" /> No uncommitted changes.
                      </div>
                    ) : (
                      files.map((f, i) => {
                        const meta = STATUS_META[f.status] || { label: f.status, color: '#9b9992' };
                        return (
                          <button
                            key={f.path}
                            type="button"
                            onClick={() => void openDiff(f.path)}
                            className={cn('flex w-full items-center gap-3 px-4 py-2.5 text-left transition hover:bg-white/[0.05]', i > 0 && 'border-t border-[var(--vyme-border)]')}
                          >
                            <span className="w-4 shrink-0 text-center font-mono-app text-[12px] font-semibold" style={{ color: meta.color }}>
                              {f.status === '?' ? 'U' : f.status}
                            </span>
                            <span className="min-w-0 flex-1 truncate font-mono-app text-[12.5px] text-[var(--vyme-text-2)]">{f.path}</span>
                            {f.staged && <span className="shrink-0 rounded-full bg-[var(--vyme-green)]/15 px-2 py-0.5 font-interface text-[10.5px] text-[var(--vyme-green)]">staged</span>}
                            <span className="shrink-0 font-interface text-[11.5px]" style={{ color: meta.color }}>
                              {meta.label}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>

                  {/* Commit box */}
                  <div className="rounded-[16px] bg-[var(--vyme-surface)] p-3.5">
                    <div className="mb-2 font-interface text-[12px] font-semibold uppercase tracking-wider text-[var(--vyme-muted)]">Commit</div>
                    <textarea
                      value={message}
                      onChange={(e) => setMessage(e.target.value)}
                      rows={3}
                      placeholder="Commit message (commits all changes with git add -A)"
                      className="w-full resize-y rounded-[12px] border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-2.5 font-sans-app text-[14px] leading-relaxed text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)] focus:border-white/30"
                    />
                    <div className="mt-2.5 flex items-center justify-between gap-3">
                      <span className="font-sans-app text-[12px] text-[var(--vyme-muted)]">{files.length === 0 ? 'Nothing to commit' : 'Stages all files, then commits'}</span>
                      <button
                        type="button"
                        disabled={committing || files.length === 0 || !message.trim()}
                        onClick={() => void commit()}
                        className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 font-interface text-[13.5px] font-medium text-black transition hover:bg-white/90 disabled:opacity-35"
                      >
                        {committing ? <Spinner size={13} /> : <Send size={13} />} Commit all
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <div className="overflow-hidden rounded-[16px] bg-[var(--vyme-surface)]">
                  {historyLoading && commits.length === 0 ? (
                    <div className="flex justify-center py-8 text-[var(--vyme-muted)]">
                      <Spinner size={18} />
                    </div>
                  ) : commits.length === 0 ? (
                    <div className="px-4 py-5 font-sans-app text-[13.5px] text-[var(--vyme-muted)]">No commits yet.</div>
                  ) : (
                    commits.map((c, i) => (
                      <div key={c.hash} className={cn('px-4 py-3', i > 0 && 'border-t border-[var(--vyme-border)]')}>
                        <div className="flex items-start gap-3">
                          <span className="mt-0.5 shrink-0 rounded-md bg-white/[0.07] px-1.5 py-0.5 font-mono-app text-[11px] text-[var(--vyme-text-2)]">{c.shortHash}</span>
                          <div className="min-w-0 flex-1">
                            <div className="font-interface text-[14px] leading-snug text-[var(--vyme-text)]">{c.message}</div>
                            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 font-sans-app text-[12px] text-[var(--vyme-muted)]">
                              <span>{c.author}</span>
                              <span>·</span>
                              <span>{timeAgo(new Date(c.date).getTime())}</span>
                              {c.refs && <span className="rounded-full bg-[var(--vyme-blue)]/15 px-2 py-0.5 font-mono-app text-[10.5px] text-[var(--vyme-blue)]">{c.refs}</span>}
                            </div>
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {status.error && (
                <div className="mt-3 flex items-center gap-2 font-sans-app text-[12.5px] text-[#fca5a5]">
                  <AlertCircle size={14} /> {status.error}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* Diff sheet */}
      <Sheet open={Boolean(diffFile)} onClose={() => setDiffFile(null)} title={diffFile || 'Diff'} wide>
        {diffLoading ? (
          <div className="flex justify-center py-8 text-[var(--vyme-muted)]">
            <Spinner size={18} />
          </div>
        ) : (
          <div className="overflow-x-auto rounded-[12px] border border-[var(--vyme-border)] bg-[#141414] py-2 font-mono-code text-[12px] leading-[1.6]">
            {diffLines.map((line, i) => {
              const isAdd = line.startsWith('+') && !line.startsWith('+++');
              const isDel = line.startsWith('-') && !line.startsWith('---');
              const isHeader = line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@');
              return (
                <div
                  key={i}
                  className={cn(
                    'min-w-max whitespace-pre px-3',
                    isAdd && 'bg-[var(--vyme-diff-add-bg)] text-[#a7f3c0]',
                    isDel && 'bg-[var(--vyme-diff-remove-bg)] text-[#fca5a5]',
                    isHeader && 'text-[var(--vyme-muted)]',
                    line.startsWith('@@') && 'bg-white/[0.04]',
                  )}
                >
                  {line || ' '}
                </div>
              );
            })}
          </div>
        )}
      </Sheet>

      {/* Branch sheet */}
      <Sheet open={branchSheet} onClose={() => setBranchSheet(false)} title="Switch branch">
        <div className="space-y-1">
          {branches.branches.map((b) => {
            const current = b === (status?.branch || branches.current);
            return (
              <button
                key={b}
                type="button"
                disabled={current}
                onClick={() => {
                  setBranchSheet(false);
                  setCheckoutTarget(b);
                }}
                className="flex w-full items-center gap-2.5 rounded-[12px] px-3.5 py-2.5 text-left font-mono-app text-[12.5px] text-[var(--vyme-text)] transition hover:bg-white/[0.06] disabled:opacity-60"
              >
                <GitBranch size={14} className="text-[var(--vyme-muted)]" />
                <span className="flex-1 truncate">{b}</span>
                {current && <Check size={15} />}
              </button>
            );
          })}
          {branches.branches.length === 0 && <div className="py-4 text-center font-sans-app text-[13px] text-[var(--vyme-muted)]">No branches found.</div>}
        </div>
      </Sheet>

      <ConfirmDialog
        open={Boolean(checkoutTarget)}
        title="Switch branch"
        message={`Checkout "${checkoutTarget}"? Uncommitted changes may block the switch.`}
        confirmLabel="Switch"
        destructive={false}
        onCancel={() => setCheckoutTarget(null)}
        onConfirm={() => {
          if (checkoutTarget) void checkout(checkoutTarget);
        }}
      />
    </div>
  );
}
