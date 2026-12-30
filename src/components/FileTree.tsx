import { useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Trash2,
} from 'lucide-react';
import type { FileNode } from '@shared/types';
import { deleteJson, postJson } from '../lib/api';
import { useStore } from '../store';
import { cn } from '../lib/utils';
import { ConfirmDialog, Sheet } from './ui';

const LANG_COLORS: Record<string, string> = {
  ts: '#6aabf1',
  tsx: '#6aabf1',
  js: '#fbbf24',
  jsx: '#fbbf24',
  mjs: '#fbbf24',
  cjs: '#fbbf24',
  json: '#4ade80',
  md: '#c9c7bf',
  mdx: '#c9c7bf',
  css: '#c084fc',
  scss: '#c084fc',
  html: '#fb923c',
  py: '#facc15',
};

export function fileColor(name: string): string {
  const ext = name.includes('.') ? name.split('.').pop()?.toLowerCase() || '' : '';
  return LANG_COLORS[ext] || '#9b9992';
}

export function parentPath(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(0, idx) : '';
}

function joinPath(parent: string, name: string): string {
  return parent ? `${parent}/${name}` : name;
}

function sortNodes(nodes: FileNode[]): FileNode[] {
  return [...nodes].sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
}

function formatSize(bytes?: number): string {
  if (!bytes || bytes < 1) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface AnchorMenu {
  node: FileNode;
  x: number;
  y: number;
}

export interface FileTreeProps {
  tree: FileNode | null;
  expanded: Set<string>;
  onToggle: (path: string) => void;
  activePath?: string | null;
  dirtyPaths?: Set<string>;
  onOpen?: (node: FileNode) => void;
  onChanged: () => void | Promise<void>;
  /** Show a workspace root row above the tree. */
  rootLabel?: string;
  className?: string;
}

/**
 * Shared workspace file tree used by the Editor explorer and Settings → Storage.
 * Every row has a menu button with actions (new file/folder, rename, copy path, delete).
 */
export function FileTree({
  tree,
  expanded,
  onToggle,
  activePath,
  dirtyPaths,
  onOpen,
  onChanged,
  rootLabel,
  className,
}: FileTreeProps) {
  const showToast = useStore((s) => s.showToast);
  const updateToast = useStore((s) => s.updateToast);
  const dismissToast = useStore((s) => s.dismissToast);

  const [menu, setMenu] = useState<AnchorMenu | null>(null);
  const [create, setCreate] = useState<{ parent: string; type: 'file' | 'dir'; value: string } | null>(null);
  const [rename, setRename] = useState<{ node: FileNode; value: string } | null>(null);
  const [remove, setRemove] = useState<FileNode | null>(null);

  const openMenu = (node: FileNode, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    setMenu({ node, x: Math.round(rect.right), y: Math.round(rect.bottom + 4) });
  };

  const submitCreate = async () => {
    if (!create) return;
    const name = create.value.trim().replace(/^\/+/, '');
    if (!name) return;
    const path = create.type === 'dir' ? joinPath(create.parent, name) : joinPath(create.parent, name);
    try {
      if (create.type === 'dir') await postJson('/api/fs/create', { path, type: 'dir' });
      else await postJson('/api/fs/create', { path, type: 'file' });
      setCreate(null);
      showToast(`Created ${path}`, 'success');
      await onChanged();
    } catch (e) {
      showToast(`Could not create: ${(e as Error).message}`, 'error');
    }
  };

  const submitRename = async () => {
    if (!rename) return;
    const name = rename.value.trim().replace(/^\/+/, '');
    if (!name) return;
    const from = rename.node.path;
    const to = joinPath(parentPath(from), name);
    if (to === from) {
      setRename(null);
      return;
    }
    try {
      await postJson('/api/fs/rename', { from, to });
      setRename(null);
      showToast(`Renamed to ${name}`, 'success');
      await onChanged();
    } catch (e) {
      showToast(`Could not rename: ${(e as Error).message}`, 'error');
    }
  };

  const copyPath = async (node: FileNode) => {
    const text = node.path || '.';
    try {
      await navigator.clipboard.writeText(text);
      showToast('Path copied', 'success');
    } catch {
      showToast(text);
    }
  };

  const toggleDir = (path: string) => onToggle(path);

  return (
    <>
      <div className={cn('min-w-0', className)}>
        {rootLabel && (
          <div className="group flex h-[28px] items-center bg-white/[0.03] pr-1">
            <span className="flex h-full min-w-0 flex-1 items-center gap-1.5 pl-2">
              <FolderOpen size={14} className="shrink-0 text-[#8fb4db]" />
              <span className="truncate font-interface text-[12.5px] font-medium text-[var(--vyme-text)]">{rootLabel}</span>
            </span>
            <RowMenuButton onOpen={(el) => openMenu({ name: rootLabel, path: '', type: 'dir' }, el)} />
          </div>
        )}
        {tree?.children &&
          sortNodes(tree.children).map((child) => (
            <TreeRow
              key={child.path}
              node={child}
              depth={0}
              expanded={expanded}
              activePath={activePath}
              dirtyPaths={dirtyPaths}
              onToggle={toggleDir}
              onOpen={onOpen}
              onMenu={openMenu}
            />
          ))}
        {tree && (!tree.children || tree.children.length === 0) && (
          <div className="px-4 py-3 font-sans-app text-[12.5px] text-[var(--vyme-muted)]">This folder is empty</div>
        )}
      </div>

      {menu &&
        createPortal(
          <>
            <div
              className="fixed inset-0 z-[90]"
              onMouseDown={() => setMenu(null)}
              onTouchStart={() => setMenu(null)}
              onContextMenu={(e) => e.preventDefault()}
            />
            <div
              className="fixed z-[91] w-[196px] overflow-hidden rounded-[12px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)] py-1 shadow-2xl animate-pop"
              style={{ top: Math.min(menu.y, window.innerHeight - 230), right: Math.max(8, window.innerWidth - menu.x) }}
            >
              <div className="truncate px-3 pb-1 pt-1 font-interface text-[11px] text-[var(--vyme-muted)]">{menu.node.name || 'workspace'}</div>
              {onOpen && menu.node.type === 'file' && (
                <FileMenuRow
                  icon={<FileText size={15} />}
                  label="Open"
                  onClick={() => {
                    const node = menu.node;
                    setMenu(null);
                    onOpen(node);
                  }}
                />
              )}
              <FileMenuRow
                icon={<FilePlus2 size={15} />}
                label="New file"
                onClick={() => {
                  const parent = menu.node.type === 'dir' ? menu.node.path : parentPath(menu.node.path);
                  setMenu(null);
                  setCreate({ parent, type: 'file', value: '' });
                }}
              />
              <FileMenuRow
                icon={<FolderPlus size={15} />}
                label="New folder"
                onClick={() => {
                  const parent = menu.node.type === 'dir' ? menu.node.path : parentPath(menu.node.path);
                  setMenu(null);
                  setCreate({ parent, type: 'dir', value: '' });
                }}
              />
              <div className="mx-2 my-1 h-px bg-[var(--vyme-border)]" />
              {menu.node.path && (
                <>
                  <FileMenuRow
                    icon={<Pencil size={15} />}
                    label="Rename"
                    onClick={() => {
                      const node = menu.node;
                      setMenu(null);
                      setRename({ node, value: node.name });
                    }}
                  />
                  <FileMenuRow
                    icon={<Copy size={15} />}
                    label="Copy path"
                    onClick={() => {
                      const node = menu.node;
                      setMenu(null);
                      void copyPath(node);
                    }}
                  />
                  <div className="mx-2 my-1 h-px bg-[var(--vyme-border)]" />
                  <FileMenuRow
                    icon={<Trash2 size={15} />}
                    label="Delete"
                    destructive
                    onClick={() => {
                      const node = menu.node;
                      setMenu(null);
                      setRemove(node);
                    }}
                  />
                </>
              )}
            </div>
          </>,
          document.body,
        )}

      <Sheet
        open={Boolean(create)}
        onClose={() => setCreate(null)}
        title={create?.type === 'dir' ? 'New folder' : 'New file'}
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setCreate(null)} className="rounded-full px-4 py-2 text-[14px] text-[var(--vyme-text-2)] hover:bg-white/8">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void submitCreate()}
              disabled={!create?.value.trim()}
              className="rounded-full bg-[var(--vyme-text)] px-4 py-2 text-[14px] font-medium text-[var(--vyme-bg)] disabled:opacity-40"
            >
              Create
            </button>
          </div>
        }
      >
        <div className="mb-2 break-all font-mono-app text-[12px] text-[var(--vyme-muted)]">
          {create?.parent ? `${create.parent}/` : 'workspace root'}
        </div>
        <input
          autoFocus
          value={create?.value || ''}
          onChange={(e) => setCreate((prev) => (prev ? { ...prev, value: e.target.value } : prev))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submitCreate();
          }}
          placeholder={create?.type === 'dir' ? 'folder-name' : 'file-name.ts'}
          spellCheck={false}
          className="w-full rounded-[12px] border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-2.5 font-mono-app text-[14px] text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)] focus:border-white/30"
        />
      </Sheet>

      <Sheet
        open={Boolean(rename)}
        onClose={() => setRename(null)}
        title="Rename"
        footer={
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setRename(null)} className="rounded-full px-4 py-2 text-[14px] text-[var(--vyme-text-2)] hover:bg-white/8">
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void submitRename()}
              disabled={!rename?.value.trim()}
              className="rounded-full bg-[var(--vyme-text)] px-4 py-2 text-[14px] font-medium text-[var(--vyme-bg)] disabled:opacity-40"
            >
              Save
            </button>
          </div>
        }
      >
        <div className="mb-2 break-all font-mono-app text-[12px] text-[var(--vyme-muted)]">{rename?.node.path}</div>
        <input
          autoFocus
          value={rename?.value || ''}
          onChange={(e) => setRename((prev) => (prev ? { ...prev, value: e.target.value } : prev))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void submitRename();
          }}
          spellCheck={false}
          className="w-full rounded-[12px] border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-2.5 font-sans-app text-[15px] text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)] focus:border-white/30"
        />
      </Sheet>

      <ConfirmDialog
        open={Boolean(remove)}
        title={remove?.type === 'dir' ? 'Delete folder' : 'Delete file'}
        message={
          remove?.type === 'dir'
            ? `Delete "${remove?.name}" and everything inside it? This cannot be undone.`
            : `Delete "${remove?.name}"? This cannot be undone.`
        }
        pendingLabel="Deleting"
        onCancel={() => setRemove(null)}
        onConfirm={async () => {
          if (!remove) return;
          const target = remove;
          const toastId = showToast(`Deleting "${target.name}"…`, 'loading');
          try {
            await deleteJson(`/api/fs/file?path=${encodeURIComponent(target.path)}`);
            updateToast(toastId, { message: `Deleted ${target.name}`, kind: 'success' });
            setRemove(null);
            await onChanged();
          } catch (e) {
            dismissToast(toastId);
            showToast(`Could not delete: ${(e as Error).message}`, 'error');
          }
        }}
      />
    </>
  );
}

function RowMenuButton({ onOpen }: { onOpen: (el: HTMLElement) => void }) {
  return (
    <button
      type="button"
      aria-label="File options"
      title="Options"
      onClick={(e) => {
        e.stopPropagation();
        onOpen(e.currentTarget);
      }}
      className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--vyme-muted)] transition hover:bg-white/10 hover:text-[var(--vyme-text)]"
    >
      <MoreHorizontal size={14} />
    </button>
  );
}

function TreeRow({
  node,
  depth,
  expanded,
  activePath,
  dirtyPaths,
  onToggle,
  onOpen,
  onMenu,
}: {
  node: FileNode;
  depth: number;
  expanded: Set<string>;
  activePath?: string | null;
  dirtyPaths?: Set<string>;
  onToggle: (path: string) => void;
  onOpen?: (node: FileNode) => void;
  onMenu: (node: FileNode, el: HTMLElement) => void;
}) {
  const pad = 8 + depth * 12;
  const menuButton = <RowMenuButton onOpen={(el) => onMenu(node, el)} />;

  if (node.type === 'dir') {
    const open = expanded.has(node.path);
    const children = sortNodes(node.children || []);
    return (
      <div>
        <div className="flex h-[28px] items-center pr-1 transition-colors hover:bg-white/[0.05]" style={{ paddingLeft: pad }}>
          <button type="button" onClick={() => onToggle(node.path)} className="flex h-full min-w-0 flex-1 items-center gap-1 text-left">
            {open ? (
              <ChevronDown size={14} className="shrink-0 text-[var(--vyme-muted)]" />
            ) : (
              <ChevronRight size={14} className="shrink-0 text-[var(--vyme-muted)]" />
            )}
            {open ? <FolderOpen size={14} className="shrink-0 text-[#8fb4db]" /> : <Folder size={14} className="shrink-0 text-[#8fb4db]" />}
            <span className="truncate font-interface text-[12.5px] text-[var(--vyme-text-2)]">{node.name}</span>
          </button>
          {menuButton}
        </div>
        {open &&
          children.map((child) => (
            <TreeRow
              key={child.path}
              node={child}
              depth={depth + 1}
              expanded={expanded}
              activePath={activePath}
              dirtyPaths={dirtyPaths}
              onToggle={onToggle}
              onOpen={onOpen}
              onMenu={onMenu}
            />
          ))}
        {open && children.length === 0 && (
          <div className="flex h-[24px] items-center font-sans-app text-[11.5px] italic text-[var(--vyme-subtle)]" style={{ paddingLeft: pad + 20 }}>
            empty
          </div>
        )}
      </div>
    );
  }

  const active = node.path === activePath;
  return (
    <div
      className={cn('flex h-[28px] items-center pr-1 transition-colors hover:bg-white/[0.05]', active && 'bg-white/[0.08]')}
      style={{ paddingLeft: pad + 18 }}
    >
      <button type="button" onClick={() => onOpen?.(node)} className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left">
        <FileText size={13} className="shrink-0" style={{ color: fileColor(node.name) }} />
        <span className={cn('truncate font-interface text-[12.5px]', active ? 'text-[var(--vyme-text)]' : 'text-[var(--vyme-text-2)]')}>
          {node.name}
        </span>
        {node.size != null && node.size > 0 && (
          <span className="ml-1 shrink-0 font-mono-app text-[10.5px] text-[var(--vyme-subtle)]">{formatSize(node.size)}</span>
        )}
        {dirtyPaths?.has(node.path) && <span className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--vyme-blue)]" />}
      </button>
      {menuButton}
    </div>
  );
}

function FileMenuRow({
  icon,
  label,
  onClick,
  destructive,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  destructive?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'flex h-8 w-full items-center gap-2.5 px-3 text-left font-interface text-[13px] transition hover:bg-white/[0.07]',
        destructive ? 'text-[#f87171]' : 'text-[var(--vyme-text)]',
      )}
    >
      {icon}
      {label}
    </button>
  );
}
