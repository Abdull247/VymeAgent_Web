import { useMemo, useState } from 'react';
import { Check, ChevronRight, Search } from 'lucide-react';
import type { ReasoningEffort } from '@shared/types';
import { activeProviderFor, useStore } from '../store';
import { Collapse, Sheet, ProviderIcon } from './ui';
import { ModelLogo } from './ModelLogo';
import { cn, formatTokenCount } from '../lib/utils';

const EFFORTS: { value: ReasoningEffort; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
];

/** Providers the user collapsed last time, same idea as the mobile app's SharedPreferences store. */
const COLLAPSED_KEY = 'vyme:modelSheetCollapsed';

function readCollapsed(): string[] {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function writeCollapsed(ids: string[]): void {
  try {
    window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify(ids));
  } catch {
    /* storage can be blocked */
  }
}

export function ModelSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const config = useStore((s) => s.config);
  const detail = useStore((s) => s.detail);
  const patchSession = useStore((s) => s.patchSession);
  const contextUsage = useStore((s) => (detail ? s.contextUsage[detail.session.id] : undefined));
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<string[]>(readCollapsed);

  const session = detail?.session;
  const current = useMemo(() => activeProviderFor(config, session), [config, session]);
  const searching = query.trim().length > 0;

  const providers = useMemo(() => {
    if (!config) return [];
    const q = query.trim().toLowerCase();
    return config.providers
      .filter((p) => p.isEnabled && (p.apiKey || (p.apiKeys && p.apiKeys.length)))
      .map((p) => ({
        ...p,
        models: p.models.filter((m) => !q || m.toLowerCase().includes(q) || p.name.toLowerCase().includes(q)),
      }))
      .filter((p) => p.models.length > 0);
  }, [config, query]);

  if (!session) return null;

  const selectModel = async (providerId: string, model: string) => {
    await patchSession(session.id, { providerId, model });
    onClose();
  };

  const toggleProvider = (id: string) => {
    setCollapsed((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      writeCollapsed(next);
      return next;
    });
  };

  const usagePct = contextUsage && contextUsage.budget > 0 ? Math.min(100, Math.round((contextUsage.tokens / contextUsage.budget) * 100)) : 0;

  return (
    <Sheet open={open} onClose={onClose} title="Model">
      {current && (
        <div className="mb-3 flex items-center gap-3 rounded-[14px] bg-white/[0.045] px-3 py-2.5">
          <ModelLogo model={current.model} size={20} />
          <div className="min-w-0 flex-1">
            <div className="truncate font-interface text-[14px] text-[var(--vyme-text)]">{current.model}</div>
            <div className="truncate font-interface text-[12px] text-[var(--vyme-muted)]">{current.providerName}</div>
          </div>
          {contextUsage && (
            <div className="shrink-0 text-right">
              <div className="font-mono-app text-[11px] text-[var(--vyme-text-2)]">
                {formatTokenCount(contextUsage.tokens)} / {formatTokenCount(contextUsage.budget)}
              </div>
              <div className="mt-1 h-1 w-20 overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-[var(--vyme-blue)] transition-[width] duration-300"
                  style={{ width: `${usagePct}%` }}
                />
              </div>
            </div>
          )}
        </div>
      )}

      <div className="mb-3 flex items-center gap-2 rounded-full bg-white/[0.06] px-3.5 py-2">
        <Search size={16} className="text-[var(--vyme-muted)]" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search models"
          className="w-full bg-transparent font-sans-app text-[14px] text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)]"
        />
      </div>

      {providers.length === 0 && (
        <div className="py-8 text-center font-sans-app text-[14px] text-[var(--vyme-muted)]">
          No models available. Add a vendor and models in Settings → AI Vendors.
        </div>
      )}

      <div className="space-y-1.5">
        {providers.map((p) => {
          // Searching always shows every group, but the saved state stays as it was.
          const groupCollapsed = !searching && collapsed.includes(p.id);
          return (
            <div key={p.id} className="overflow-hidden rounded-[14px] bg-white/[0.035]">
              <button
                type="button"
                onClick={() => toggleProvider(p.id)}
                aria-expanded={!groupCollapsed}
                className="flex min-h-[46px] w-full items-center gap-2.5 px-3 py-2 text-left transition-colors hover:bg-white/[0.05] active:bg-white/[0.08]"
              >
                <ProviderIcon name={p.name} type={p.type} size={24} className="rounded-[7px]" />
                <span className="min-w-0 flex-1 truncate font-interface text-[14px] font-medium text-[var(--vyme-text)]">
                  {p.name}
                  <span className="ml-1 font-normal text-[var(--vyme-muted)]">({p.models.length})</span>
                </span>
                <ChevronRight
                  size={17}
                  className={cn(
                    'shrink-0 text-[var(--vyme-muted)] transition-transform duration-200 ease-out',
                    !groupCollapsed && 'rotate-90',
                  )}
                />
              </button>
              <Collapse open={!groupCollapsed}>
                <div className="border-t border-[var(--vyme-border)]">
                  {p.models.map((m, i) => {
                    const active = session.providerId === p.id && session.model === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() => void selectModel(p.id, m)}
                        className={cn(
                          'flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-white/[0.05] active:bg-white/[0.07]',
                          i > 0 && 'border-t border-[var(--vyme-border)]',
                        )}
                      >
                        <ModelLogo model={m} size={17} />
                        <span
                          className={cn(
                            'min-w-0 flex-1 truncate font-mono-app text-[12.5px]',
                            active ? 'text-[var(--vyme-text)]' : 'text-[var(--vyme-text-2)]',
                          )}
                        >
                          {m}
                        </span>
                        {active && <Check size={16} className="shrink-0 text-[var(--vyme-text)]" />}
                      </button>
                    );
                  })}
                </div>
              </Collapse>
            </div>
          );
        })}
      </div>

      <div className="mt-5">
        <div className="mb-2 px-1 font-interface text-[13px] text-[var(--vyme-muted)]">Reasoning effort</div>
        <div className="flex rounded-full bg-white/[0.06] p-1">
          {EFFORTS.map((e) => {
            const active = (session.reasoningEffort || 'medium') === e.value;
            return (
              <button
                key={e.value}
                type="button"
                onClick={() => void patchSession(session.id, { reasoningEffort: e.value })}
                className={cn(
                  'flex-1 rounded-full px-2 py-1.5 font-interface text-[12.5px] transition-colors duration-150',
                  active ? 'bg-[var(--vyme-text)] text-[var(--vyme-bg)]' : 'text-[var(--vyme-muted)] hover:text-[var(--vyme-text)]',
                )}
              >
                {e.label}
              </button>
            );
          })}
        </div>
      </div>
    </Sheet>
  );
}
