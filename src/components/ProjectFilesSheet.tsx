import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, FileText, Folder, RefreshCw, Search } from 'lucide-react';
import type { FileNode } from '@shared/types';
import { getJson } from '../lib/api';
import { useStore } from '../store';
import { Sheet, Spinner } from './ui';
import { cn } from '../lib/utils';
import { readCache, writeCache } from '../lib/cache';

function flatten(nodes: FileNode[], prefix = ''): { path: string; name: string; depth: number; type: 'file' | 'dir' }[] {
  const out: { path: string; name: string; depth: number; type: 'file' | 'dir' }[] = [];
  for (const n of nodes) {
    out.push({ path: n.path, name: n.name, depth: prefix ? prefix.split('/').length : 0, type: n.type });
    if (n.type === 'dir' && n.children) {
      out.push(...flatten(n.children, n.path));
    }
  }
  return out;
}

export function ProjectFilesSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  // Show the cached tree at once, then refresh it in the background.
  const [tree, setTree] = useState<FileNode | null>(() => readCache<FileNode>('fs:tree'));
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const openFileInEditor = useStore((s) => s.openFileInEditor);

  const load = async () => {
    setLoading(true);
    try {
      const data = await getJson<FileNode>('/api/fs/tree');
      setTree(data);
      writeCache('fs:tree', data);
    } catch {
      if (!readCache<FileNode>('fs:tree')) setTree(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      setQuery('');
      void load();
    }
  }, [open]);

  const flat = useMemo(() => (tree?.children ? flatten(tree.children) : []), [tree]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return flat.filter((item) => {
        // hide children of collapsed dirs
        const parts = item.path.split('/');
        for (let i = 1; i < parts.length; i++) {
          if (collapsed.has(parts.slice(0, i).join('/'))) return false;
        }
        return true;
      });
    }
    // Search: show matching files with their paths
    return flat.filter((i) => i.type === 'file' && (i.path.toLowerCase().includes(q) || i.name.toLowerCase().includes(q))).slice(0, 200);
  }, [flat, query, collapsed]);

  const toggleDir = (path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const pickFile = (path: string) => {
    onClose();
    openFileInEditor(path);
  };

  return (
    <Sheet open={open} onClose={onClose} title="Project files">
      <div className="mb-3 flex items-center gap-2">
        <div className="flex flex-1 items-center gap-2 rounded-full bg-white/[0.06] px-3.5 py-2">
          <Search size={16} className="text-[var(--vyme-muted)]" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search files"
            className="w-full bg-transparent font-sans-app text-[14px] text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)]"
          />
        </div>
        <button type="button" onClick={() => void load()} className="flex h-9 w-9 items-center justify-center rounded-full bg-white/[0.06] text-[var(--vyme-text-2)] hover:bg-white/10" aria-label="Refresh">
          {loading ? <Spinner size={15} /> : <RefreshCw size={16} />}
        </button>
      </div>
      <div className="space-y-0.5">
        {visible.map((item) => (
          <div key={item.path} style={{ paddingLeft: query ? 0 : item.depth * 14 }}>
            {item.type === 'dir' ? (
              <button
                type="button"
                onClick={() => toggleDir(item.path)}
                className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left hover:bg-white/[0.05]"
              >
                {collapsed.has(item.path) ? <ChevronRight size={14} className="text-[var(--vyme-muted)]" /> : <ChevronDown size={14} className="text-[var(--vyme-muted)]" />}
                <Folder size={15} className="text-[#8fb4db]" />
                <span className="truncate font-sans-app text-[14px] text-[var(--vyme-text)]">{item.name}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => pickFile(item.path)}
                className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-white/[0.05]"
              >
                <FileText size={15} className="shrink-0 text-[var(--vyme-muted)]" />
                <span className="truncate font-mono-app text-[12.5px] text-[var(--vyme-text-2)]">{query ? item.path : item.name}</span>
              </button>
            )}
          </div>
        ))}
        {!loading && visible.length === 0 && (
          <div className="py-8 text-center font-sans-app text-[13px] text-[var(--vyme-muted)]">{query ? 'No files match' : 'This workspace is empty'}</div>
        )}
      </div>
    </Sheet>
  );
}
