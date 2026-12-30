import { useCallback, useEffect, useRef, useState } from 'react';
import { FolderTree, HardDrive, RefreshCw } from 'lucide-react';
import type { FileNode } from '@shared/types';
import { getJson } from '../../lib/api';
import { readCache, writeCache } from '../../lib/cache';
import { useStore } from '../../store';
import { Spinner } from '../../components/ui';
import { FileTree } from '../../components/FileTree';

export const FS_TREE_CACHE = 'fs:tree';

function baseNameOf(path: string): string {
  const clean = path.replace(/[\\/]+$/, '');
  const parts = clean.split(/[\\/]/);
  return parts[parts.length - 1] || clean;
}

/**
 * Settings → Storage: browse the workspace folder on the computer that runs
 * the Vyme server. Rows have the same options menu as the sidebar (new file,
 * new folder, rename, copy path, delete).
 */
export function StorageSection() {
  const health = useStore((s) => s.health);
  const openFileInEditor = useStore((s) => s.openFileInEditor);
  const showToast = useStore((s) => s.showToast);

  const [tree, setTree] = useState<FileNode | null>(() => readCache<FileNode>(FS_TREE_CACHE));
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const autoExpanded = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getJson<FileNode>('/api/fs/tree');
      setTree(res);
      writeCache(FS_TREE_CACHE, res);
    } catch (e) {
      showToast(`Could not load files: ${(e as Error).message}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  // Open the first folders once so the tree does not start fully collapsed.
  useEffect(() => {
    if (autoExpanded.current || !tree?.children) return;
    autoExpanded.current = true;
    const dirs = tree.children.filter((c) => c.type === 'dir').slice(0, 3);
    if (dirs.length) setExpanded(new Set(dirs.map((d) => d.path)));
  }, [tree]);

  const toggle = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const workspacePath = health?.workspace || '';
  const rootLabel = health?.workspaceName || (workspacePath ? baseNameOf(workspacePath) : 'Workspace');

  return (
    <div>
      <div className="mb-6 mt-6">
        <h1 className="font-serif-app text-[32px] font-semibold leading-tight text-[var(--vyme-text)]">Storage</h1>
        <p className="mt-1.5 font-sans-app text-[13.5px] leading-relaxed text-[var(--vyme-muted)]">
          Browse the folder where the Vyme server runs. Tap a file to open it in the editor, or use the menu on each row to rename or delete it.
        </p>
      </div>

      <div className="overflow-hidden rounded-[18px] bg-[var(--vyme-surface)]">
        <div className="flex items-center gap-2 border-b border-[var(--vyme-border)] px-4 py-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-white/[0.06] text-[var(--vyme-text-2)]">
            <FolderTree size={17} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate font-interface text-[14px] font-medium text-[var(--vyme-text)]">{rootLabel}</div>
            <div className="truncate font-mono-app text-[11px] text-[var(--vyme-muted)]">{workspacePath || '…'}</div>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            aria-label="Refresh files"
            title="Refresh files"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/[0.06] text-[var(--vyme-text-2)] transition hover:bg-white/10"
          >
            {loading ? <Spinner size={15} /> : <RefreshCw size={16} />}
          </button>
        </div>
        <div className="max-h-[56vh] min-h-[120px] overflow-y-auto py-1">
          <FileTree
            tree={tree}
            expanded={expanded}
            onToggle={toggle}
            onOpen={(node) => openFileInEditor(node.path)}
            onChanged={load}
            rootLabel={`${rootLabel}/`}
          />
          {!tree && loading && (
            <div className="flex justify-center py-10 text-[var(--vyme-muted)]">
              <Spinner size={22} />
            </div>
          )}
        </div>
      </div>

      <div className="mt-5 overflow-hidden rounded-[18px] bg-[var(--vyme-surface)]">
        <div className="flex items-center gap-2 px-4 py-3">
          <HardDrive size={16} className="shrink-0 text-[var(--vyme-text-2)]" />
          <span className="font-interface text-[13.5px] text-[var(--vyme-text)]">Vyme data folders</span>
        </div>
        <div className="border-t border-[var(--vyme-border)]">
          <InfoRow label="Workspace folder" value={health?.workspace || '…'} />
          <InfoRow label="Config folder" value={health?.configDir || '~/.vyme'} />
          <InfoRow label="Config file" value={health?.configFile || '~/.vyme/vyme.json'} />
          <InfoRow label="Sessions" value="<config folder>/sessions/*.json" last />
        </div>
      </div>
    </div>
  );
}

function InfoRow({ label, value, last }: { label: string; value: string; last?: boolean }) {
  return (
    <div className={`flex items-start justify-between gap-4 px-4 py-2.5 ${last ? '' : 'border-b border-[var(--vyme-border)]'}`}>
      <span className="font-sans-app text-[13px] text-[var(--vyme-text-2)]">{label}</span>
      <span className="max-w-[62%] break-all text-right font-mono-app text-[11.5px] text-[var(--vyme-muted)]">{value}</span>
    </div>
  );
}
