import { useCallback, useEffect, useRef, useState } from 'react';
import { Book, ChevronRight, DownloadCloud, RefreshCw, Search } from 'lucide-react';
import { useStore } from '../store';
import { postJson } from '../lib/api';
import { useQueryParam } from '../lib/router';
import { BackButton, Segmented, Sheet, Spinner } from '../components/ui';
import { Markdown } from '../components/Markdown';
import {
  baseUrlHost,
  getMarketplaceSkill,
  listMarketplaceCategories,
  listMarketplaceSkills,
  type MarketplaceCategory,
  type MarketplaceSkillDetail,
  type MarketplaceSkillSummary,
} from '../lib/aicode';
import { cn } from '../lib/utils';

const PAGE_SIZE = 20;

/**
 * Skills marketplace, the web twin of the Android screen: category chips, a
 * paging list of published skills and a detail sheet with one-tap install into
 * the local skills folder. It reads the hosted AiCode Pro API.
 */
export function MarketplaceScreen() {
  const setView = useStore((s) => s.setView);
  const showToast = useStore((s) => s.showToast);
  const scopeParam = useQueryParam('scope');

  const [categories, setCategories] = useState<MarketplaceCategory[]>([]);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [items, setItems] = useState<MarketplaceSkillSummary[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [appending, setAppending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');

  const [detail, setDetail] = useState<MarketplaceSkillDetail | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [installScope, setInstallScope] = useState<'global' | 'project'>(scopeParam === 'project' ? 'project' : 'global');
  const [installing, setInstalling] = useState(false);

  const sentinelRef = useRef<HTMLDivElement>(null);

  const loadPage = useCallback(
    async (nextPage: number, category: string | null, append: boolean) => {
      if (append) setAppending(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await listMarketplaceSkills({ categoryId: category, page: nextPage, pageSize: PAGE_SIZE });
        setItems((prev) => (append ? [...prev, ...res.items] : res.items));
        setPage(res.page || nextPage);
        setTotalPages(res.totalPages || 1);
        setTotal(res.total || 0);
      } catch (e) {
        setError((e as Error).message);
        if (!append) setItems([]);
      } finally {
        setLoading(false);
        setAppending(false);
      }
    },
    [],
  );

  useEffect(() => {
    let alive = true;
    listMarketplaceCategories()
      .then((res) => {
        if (alive) setCategories(res);
      })
      .catch(() => {
        /* the list still works without the chips */
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    void loadPage(1, categoryId, false);
  }, [categoryId, loadPage]);

  // Auto-page like the mobile list: fetch the next page near the end.
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || loading || appending) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting) return;
        if (page < totalPages) void loadPage(page + 1, categoryId, true);
      },
      { rootMargin: '240px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [appending, categoryId, loadPage, loading, page, totalPages]);

  const openDetail = (id: string) => {
    setDetailId(id);
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    getMarketplaceSkill(id)
      .then(setDetail)
      .catch((e) => setDetailError((e as Error).message))
      .finally(() => setDetailLoading(false));
  };

  const closeDetail = () => {
    setDetailId(null);
    setDetail(null);
  };

  const install = async () => {
    if (!detail) return;
    setInstalling(true);
    try {
      await postJson('/api/skills', {
        name: detail.name,
        description: detail.description,
        instructions: detail.instructions,
        requiredTools: detail.requiredTools || [],
        scope: installScope,
        originalName: null,
      });
      showToast(`Installed "${detail.name}" (${installScope})`);
      closeDetail();
    } catch (e) {
      showToast((e as Error).message, 'error');
    } finally {
      setInstalling(false);
    }
  };

  const visible = query.trim()
    ? items.filter((item) => `${item.name} ${item.description}`.toLowerCase().includes(query.trim().toLowerCase()))
    : items;

  return (
    <div className="absolute inset-0 z-40 overflow-y-auto overscroll-contain bg-[var(--vyme-bg)]">
      <div className="mx-auto min-h-full w-full max-w-[680px] px-4 pt-3 pb-16">
        <div className="flex items-center gap-2">
          <BackButton onClick={() => setView('skills')} />
          <h1 className="min-w-0 flex-1 truncate font-serif-app text-[29px] font-semibold leading-none tracking-tight">Marketplace</h1>
        </div>

        <div className="mt-3 flex items-center gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2 rounded-full bg-white/[0.06] px-3 py-2">
            <Search size={15} className="shrink-0 text-[var(--vyme-muted)]" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search skills"
              className="min-w-0 flex-1 bg-transparent font-sans-app text-[13.5px] text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)]"
            />
          </div>
          <span className="max-w-[132px] shrink-0 truncate font-interface text-[11.5px] text-[var(--vyme-muted)]">{baseUrlHost()}</span>
        </div>

        <div className="-mx-4 mt-3 flex gap-2 overflow-x-auto px-4 pb-1">
          <Chip active={categoryId === null} onClick={() => setCategoryId(null)} label="All" />
          {categories.map((category) => (
            <Chip
              key={category.id}
              active={categoryId === category.id}
              onClick={() => setCategoryId(category.id)}
              label={category.name}
              count={category.skillCount}
            />
          ))}
        </div>

        <div className="mt-3">
          {loading ? (
            <SkeletonList />
          ) : error ? (
            <ErrorPane message={error} onRetry={() => void loadPage(1, categoryId, false)} />
          ) : visible.length === 0 ? (
            <div className="rounded-[20px] bg-[var(--vyme-surface)] px-5 py-8 text-center">
              <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-white/[0.07] text-[var(--vyme-text-2)]">
                <Book size={20} />
              </div>
              <div className="font-interface text-[15px] text-[var(--vyme-text)]">
                {query.trim() ? 'No skill matches this search' : 'No skills in this category'}
              </div>
              <p className="mx-auto mt-1 max-w-[380px] font-sans-app text-[13px] leading-relaxed text-[var(--vyme-muted)]">
                {query.trim() ? 'Clear the search or pick another category.' : 'Try another category, or publish a skill to AiCode Pro.'}
              </p>
            </div>
          ) : (
            <div className="space-y-1.5">
              {visible.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => openDetail(item.id)}
                  className="settings-item flex w-full items-center gap-3 rounded-[16px] bg-[var(--vyme-surface)] px-3 py-3 text-left transition hover:bg-[var(--vyme-surface-2)]"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-white/[0.07] text-[var(--vyme-text-2)]">
                    <Book size={17} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="truncate font-interface text-[14.5px] font-medium text-[var(--vyme-text)]">{item.name}</span>
                    <span className="mt-0.5 block truncate font-sans-app text-[12.5px] text-[var(--vyme-muted)]">{item.description}</span>
                  </span>
                  <ChevronRight size={17} className="shrink-0 text-[var(--vyme-subtle)]" />
                </button>
              ))}
              <div ref={sentinelRef} className="flex items-center justify-center py-4">
                {appending ? (
                  <Spinner size={18} className="text-[var(--vyme-muted)]" />
                ) : (
                  <span className="font-interface text-[11.5px] text-[var(--vyme-subtle)]">
                    {total > 0 ? `${Math.min(items.length, total)} of ${total}` : ''}
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      <Sheet
        open={Boolean(detailId)}
        onClose={closeDetail}
        wide
        footer={
          detail && !detailLoading && !detailError ? (
            <div>
              <Segmented
                value={installScope}
                onChange={(value) => setInstallScope(value as 'global' | 'project')}
                options={[
                  { value: 'global', label: 'Global skills' },
                  { value: 'project', label: 'This project' },
                ]}
              />
              <button
                type="button"
                onClick={() => void install()}
                disabled={installing}
                className="mt-2.5 inline-flex w-full items-center justify-center gap-2 rounded-full bg-white px-4 py-2.5 font-interface text-[14px] font-medium text-black transition hover:bg-white/90 disabled:opacity-60"
              >
                {installing ? (
                  <>
                    <Spinner size={16} /> Installing…
                  </>
                ) : (
                  <>
                    <DownloadCloud size={16} /> Install skill
                  </>
                )}
              </button>
              <p className="mt-1.5 text-center font-sans-app text-[11px] leading-snug text-[var(--vyme-muted)]">
                The agent reads it in the next turn.
              </p>
            </div>
          ) : undefined
        }
      >
        {detailLoading ? (
          <div className="flex justify-center py-12 text-[var(--vyme-muted)]">
            <Spinner size={22} />
          </div>
        ) : detailError ? (
          <div className="py-6 text-center">
            <div className="font-interface text-[15px] text-[var(--vyme-text)]">Could not load this skill</div>
            <p className="mt-1 font-sans-app text-[13px] text-[var(--vyme-muted)]">{detailError}</p>
            <button
              type="button"
              onClick={() => detailId && openDetail(detailId)}
              className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-2 font-interface text-[13px] transition hover:bg-white/[0.08]"
            >
              <RefreshCw size={14} /> Try again
            </button>
          </div>
        ) : detail ? (
          <div>
            <div className="flex items-start gap-3">
              <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[13px] bg-white/[0.07] text-[var(--vyme-text-2)]">
                <Book size={20} />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="font-serif-app text-[21px] font-semibold leading-tight text-[var(--vyme-text)]">{detail.name}</h2>
                <div className="mt-1 font-sans-app text-[12px] text-[var(--vyme-muted)]">
                  {[detail.creator, formatPublished(detail.publishedAt), detail.version ? `v${detail.version}` : null]
                    .filter(Boolean)
                    .join('  ·  ')}
                </div>
              </div>
            </div>

            <p className="mt-4 font-sans-app text-[14px] leading-relaxed text-[var(--vyme-text-2)]">{detail.description}</p>

            {detail.requiredTools && detail.requiredTools.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {detail.requiredTools.map((tool) => (
                  <span key={tool} className="rounded-full bg-white/[0.07] px-2.5 py-0.5 font-interface text-[11px] text-[var(--vyme-text-2)]">
                    {tool}
                  </span>
                ))}
              </div>
            )}

            <div className="mt-4 rounded-[14px] border border-[var(--vyme-border)] bg-white/[0.02] px-3.5 py-3">
              <div className="mb-2 font-interface text-[11.5px] font-semibold uppercase tracking-wider text-[var(--vyme-muted)]">Instructions</div>
              <div className="max-h-[34vh] overflow-y-auto pr-1">
                <Markdown content={detail.instructions} />
              </div>
            </div>

          </div>
        ) : null}
      </Sheet>
    </div>
  );
}

function Chip({ active, label, count, onClick }: { active: boolean; label: string; count?: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'shrink-0 rounded-full px-3.5 py-1.5 font-interface text-[13px] transition-colors',
        active
          ? 'bg-[var(--vyme-text)] text-[var(--vyme-bg)]'
          : 'bg-white/[0.06] text-[var(--vyme-text-2)] hover:bg-white/[0.1] hover:text-[var(--vyme-text)]',
      )}
    >
      {label}
      {typeof count === 'number' && count > 0 && <span className={cn('ml-1.5 text-[11px]', active ? 'opacity-70' : 'text-[var(--vyme-muted)]')}>{count}</span>}
    </button>
  );
}

function SkeletonList() {
  return (
    <div className="space-y-1.5">
      {[0, 1, 2, 3, 4].map((i) => (
        <div key={i} className="flex items-center gap-3 rounded-[16px] bg-[var(--vyme-surface)] px-3 py-3">
          <div className="h-9 w-9 shrink-0 animate-pulse rounded-[10px] bg-white/[0.07]" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="h-3 w-2/5 animate-pulse rounded-full bg-white/[0.09]" />
            <div className="h-2.5 w-4/5 animate-pulse rounded-full bg-white/[0.05]" />
          </div>
        </div>
      ))}
    </div>
  );
}

function ErrorPane({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="rounded-[20px] bg-[var(--vyme-surface)] px-5 py-7 text-center">
      <div className="font-interface text-[15px] text-[var(--vyme-text)]">Marketplace not reachable</div>
      <p className="mx-auto mt-1 max-w-[400px] font-sans-app text-[13px] leading-relaxed text-[var(--vyme-muted)]">{message}</p>
      <button
        type="button"
        onClick={onRetry}
        className="mt-4 inline-flex items-center gap-1.5 rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-2 font-interface text-[13px] text-[var(--vyme-text)] transition hover:bg-white/[0.08]"
      >
        <RefreshCw size={14} /> Try again
      </button>
    </div>
  );
}

function formatPublished(raw?: string | null): string | null {
  if (!raw) return null;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}
