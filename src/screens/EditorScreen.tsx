import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import type { FileNode } from '@shared/types';
import {
  ChevronDown,
  ChevronRight,
  Eye,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  Menu,
  RefreshCw,
  Redo2,
  Save,
  Settings as SettingsIcon,
  Undo2,
  X,
} from 'lucide-react';
import { useStore } from '../store';
import { getJson, putJson } from '../lib/api';
import { updateQuery } from '../lib/router';
import { cn, baseName } from '../lib/utils';
import { Markdown } from '../components/Markdown';
import { ConfirmDialog, Spinner } from '../components/ui';

interface OpenFile {
  path: string;
  content: string;
  original: string;
  loading: boolean;
  error?: string;
}

const LANG_BY_EXT: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  jsonc: 'json',
  md: 'markdown',
  mdx: 'markdown',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  htm: 'html',
  xml: 'xml',
  svg: 'xml',
  py: 'python',
  rb: 'ruby',
  go: 'go',
  rs: 'rust',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  php: 'php',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'ini',
  ini: 'ini',
  sql: 'sql',
  swift: 'swift',
  dart: 'dart',
  dockerfile: 'dockerfile',
  vue: 'html',
  svelte: 'html',
  txt: 'plaintext',
  env: 'ini',
};

function languageOf(path: string): string {
  const name = baseName(path).toLowerCase();
  if (name === 'dockerfile') return 'dockerfile';
  if (name === 'makefile') return 'makefile';
  const ext = name.includes('.') ? name.split('.').pop() || '' : '';
  return LANG_BY_EXT[ext] || 'plaintext';
}

function fileIconColor(name: string): string {
  const ext = name.includes('.') ? name.split('.').pop()?.toLowerCase() : '';
  if (ext === 'ts' || ext === 'tsx') return '#6aabf1';
  if (ext === 'js' || ext === 'jsx' || ext === 'mjs' || ext === 'cjs') return '#fbbf24';
  if (ext === 'json') return '#4ade80';
  if (ext === 'md' || ext === 'mdx') return '#c9c7bf';
  if (ext === 'css' || ext === 'scss') return '#c084fc';
  if (ext === 'html') return '#fb923c';
  if (ext === 'py') return '#facc15';
  return '#9b9992';
}

export function EditorScreen() {
  const setDrawerOpen = useStore((s) => s.setDrawerOpen);
  const openSettings = useStore((s) => s.openSettings);
  const setView = useStore((s) => s.setView);
  const showToast = useStore((s) => s.showToast);
  const openFileRequest = useStore((s) => s.openFileRequest);
  const clearOpenFileRequest = useStore((s) => s.clearOpenFileRequest);
  const health = useStore((s) => s.health);
  const settings = useStore((s) => s.config?.settings);

  const [tree, setTree] = useState<FileNode | null>(null);
  const [treeLoading, setTreeLoading] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [showTree, setShowTree] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 900 : true));
  const [files, setFiles] = useState<OpenFile[]>([]);
  const [activePath, setActivePath] = useState<string | null>(null);
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [newFileMode, setNewFileMode] = useState(false);
  const [newFileName, setNewFileName] = useState('');
  const [discardPath, setDiscardPath] = useState<string | null>(null);
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const filesRef = useRef<OpenFile[]>([]);
  filesRef.current = files;

  const activeFile = useMemo(() => files.find((f) => f.path === activePath) || null, [files, activePath]);

  const loadTree = useCallback(async () => {
    setTreeLoading(true);
    try {
      const res = await getJson<FileNode>('/api/fs/tree');
      setTree(res);
      if (res.children) {
        setExpanded((prev) => {
          if (prev.size > 0) return prev;
          const firstDirs = res.children!.filter((c) => c.type === 'dir').slice(0, 3);
          return new Set(firstDirs.map((d) => d.path));
        });
      }
    } catch (e) {
      showToast(`Could not load files: ${(e as Error).message}`, 'error');
    } finally {
      setTreeLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void loadTree();
  }, [loadTree]);

  const openFile = useCallback(
    async (path: string) => {
      const existing = filesRef.current.find((f) => f.path === path);
      if (existing) {
        setActivePath(path);
        if (window.innerWidth < 900) setShowTree(false);
        return;
      }
      const placeholder: OpenFile = { path, content: '', original: '', loading: true };
      setFiles((prev) => [...prev, placeholder]);
      setActivePath(path);
      if (window.innerWidth < 900) setShowTree(false);
      try {
        const res = await getJson<{ content: string }>(`/api/fs/file?path=${encodeURIComponent(path)}`);
        setFiles((prev) => prev.map((f) => (f.path === path ? { ...f, content: res.content, original: res.content, loading: false } : f)));
      } catch (e) {
        setFiles((prev) => prev.map((f) => (f.path === path ? { ...f, loading: false, error: (e as Error).message } : f)));
      }
    },
    [],
  );

  // Restore open tabs, active file and layout from the URL once, so a reload keeps the editor state.
  const restoredRef = useRef(false);
  const [restored, setRestored] = useState(false);
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    const params = new URLSearchParams(window.location.search);
    const openList = (params.get('open') || '').split(',').filter(Boolean);
    const file = params.get('file') || '';
    const treeParam = params.get('tree');
    const dirs = (params.get('dirs') || '').split(',').filter(Boolean);
    if (treeParam === '0' || treeParam === '1') setShowTree(treeParam === '1');
    if (dirs.length) setExpanded(new Set(dirs));
    setPreview(params.get('preview') === '1');
    void (async () => {
      for (const path of openList) await openFile(path);
      if (file) await openFile(file);
      setRestored(true);
    })();
  }, [openFile]);

  // Keep the URL in sync with the editor state.
  const openPaths = files.map((f) => f.path).join(',');
  const expandedKey = useMemo(() => Array.from(expanded).join(','), [expanded]);
  const defaultShowTreeRef = useRef(showTree);
  useEffect(() => {
    if (!restored) return;
    updateQuery({
      open: openPaths || null,
      file: activePath || null,
      preview: preview ? '1' : null,
      // Only store an explicit tree choice, so the screen-width default keeps working.
      tree: showTree === defaultShowTreeRef.current ? null : showTree ? '1' : '0',
      dirs: expandedKey || null,
    });
  }, [restored, openPaths, activePath, preview, showTree, expandedKey]);

  // Open file requests from other screens (e.g. project files sheet).
  useEffect(() => {
    if (!openFileRequest) return;
    void openFile(openFileRequest.path);
    clearOpenFileRequest();
  }, [openFileRequest, openFile, clearOpenFileRequest]);

  const closeFile = (path: string) => {
    const f = filesRef.current.find((x) => x.path === path);
    const doClose = () => {
      setFiles((prev) => {
        const idx = prev.findIndex((x) => x.path === path);
        const next = prev.filter((x) => x.path !== path);
        if (activePath === path) {
          const neighbor = next[idx] || next[idx - 1] || null;
          setActivePath(neighbor ? neighbor.path : null);
        }
        return next;
      });
    };
    if (f && f.content !== f.original) {
      setDiscardPath(path);
    } else {
      doClose();
    }
  };

  const updateContent = (value: string) => {
    if (!activePath) return;
    setFiles((prev) => prev.map((f) => (f.path === activePath ? { ...f, content: value } : f)));
  };

  const saveActive = useCallback(async () => {
    const f = filesRef.current.find((x) => x.path === activePath);
    if (!f || f.loading || f.error) return;
    if (f.content === f.original) return;
    setSaving(true);
    try {
      await putJson('/api/fs/file', { path: f.path, content: f.content });
      setFiles((prev) => prev.map((x) => (x.path === f.path ? { ...x, original: x.content } : x)));
      showToast('File saved');
    } catch (e) {
      showToast(`Save failed: ${(e as Error).message}`, 'error');
    } finally {
      setSaving(false);
    }
  }, [activePath, showToast]);

  // Ctrl/Cmd+S
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveActive();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [saveActive]);

  const createFile = async () => {
    const name = newFileName.trim().replace(/^\/+/, '');
    if (!name) return;
    try {
      await putJson('/api/fs/file', { path: name, content: '' });
      setNewFileMode(false);
      setNewFileName('');
      await loadTree();
      await openFile(name);
      showToast(`Created ${name}`);
    } catch (e) {
      showToast(`Could not create file: ${(e as Error).message}`, 'error');
    }
  };

  const dirty = activeFile && activeFile.content !== activeFile.original;
  const isMarkdown = activeFile ? /\.(md|mdx)$/i.test(activeFile.path) : false;
  const lightMode = typeof document !== 'undefined' && document.documentElement.dataset.mode === 'light';

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--vyme-bg)]">
      {/* Toolbar (VSCode-like) */}
      <header className="flex h-11 shrink-0 items-center gap-0.5 border-b border-[var(--vyme-border)] bg-[var(--vyme-surface)] px-1.5">
        <ToolbarBtn label="Menu" className="md:hidden" onClick={() => setDrawerOpen(true)}>
          <Menu size={18} />
        </ToolbarBtn>
        <ToolbarBtn label={showTree ? 'Hide explorer' : 'Show explorer'} onClick={() => setShowTree((v) => !v)} active={showTree}>
          <FolderOpen size={18} />
        </ToolbarBtn>
        <div className="mx-1 h-5 w-px bg-[var(--vyme-border)]" />
        <ToolbarBtn label="Undo" onClick={() => editorRef.current?.trigger('toolbar', 'undo', null)} disabled={!activeFile || preview}>
          <Undo2 size={18} />
        </ToolbarBtn>
        <ToolbarBtn label="Redo" onClick={() => editorRef.current?.trigger('toolbar', 'redo', null)} disabled={!activeFile || preview}>
          <Redo2 size={18} />
        </ToolbarBtn>
        <ToolbarBtn label={saving ? 'Saving…' : 'Save'} onClick={() => void saveActive()} disabled={!dirty || saving} active={Boolean(dirty)}>
          {saving ? <Spinner size={16} /> : <Save size={18} />}
        </ToolbarBtn>
        {isMarkdown && (
          <ToolbarBtn label={preview ? 'Show source' : 'Preview markdown'} onClick={() => setPreview((v) => !v)} active={preview}>
            <Eye size={18} />
          </ToolbarBtn>
        )}
        <div className="min-w-0 flex-1 px-2 text-center">
          <span className="block truncate font-mono-app text-[11.5px] text-[var(--vyme-muted)]">
            {activeFile ? activeFile.path : health?.workspace || 'Editor'}
          </span>
        </div>
        <ToolbarBtn label="Settings" onClick={() => openSettings('menu')}>
          <SettingsIcon size={18} />
        </ToolbarBtn>
      </header>

      <div className="relative flex min-h-0 flex-1">
        {/* Explorer */}
        {showTree && (
          <>
            <div className="absolute inset-0 z-10 bg-black/50 md:hidden" onClick={() => setShowTree(false)} />
            <aside className="absolute inset-y-0 left-0 z-20 flex w-[260px] flex-col border-r border-[var(--vyme-border)] bg-[#171717] md:static md:z-auto">
              <div className="flex h-9 items-center justify-between px-3">
                <span className="font-interface text-[11px] font-semibold uppercase tracking-wider text-[var(--vyme-muted)]">Explorer</span>
                <div className="flex items-center gap-0.5">
                  <button type="button" aria-label="New file" title="New file" onClick={() => { setNewFileMode((v) => !v); setShowTree(true); }} className="rounded p-1.5 text-[var(--vyme-muted)] hover:bg-white/10 hover:text-white">
                    <FilePlus2 size={15} />
                  </button>
                  <button type="button" aria-label="Refresh" title="Refresh files" onClick={() => void loadTree()} className="rounded p-1.5 text-[var(--vyme-muted)] hover:bg-white/10 hover:text-white">
                    {treeLoading ? <Spinner size={14} /> : <RefreshCw size={14} />}
                  </button>
                </div>
              </div>
              {newFileMode && (
                <div className="border-b border-[var(--vyme-border)] px-2.5 pb-2.5">
                  <input
                    autoFocus
                    value={newFileName}
                    onChange={(e) => setNewFileName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void createFile();
                      if (e.key === 'Escape') { setNewFileMode(false); setNewFileName(''); }
                    }}
                    placeholder="path/to/new-file.ts"
                    className="w-full rounded-md border border-[var(--vyme-border)] bg-white/[0.05] px-2 py-1.5 font-mono-app text-[12px] text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)] focus:border-white/30"
                  />
                  <div className="mt-1.5 flex justify-end gap-1.5">
                    <button type="button" onClick={() => { setNewFileMode(false); setNewFileName(''); }} className="rounded px-2 py-1 font-interface text-[11.5px] text-[var(--vyme-muted)] hover:bg-white/8">Cancel</button>
                    <button type="button" onClick={() => void createFile()} disabled={!newFileName.trim()} className="rounded bg-white px-2.5 py-1 font-interface text-[11.5px] font-medium text-black disabled:opacity-40">Create</button>
                  </div>
                </div>
              )}
              <div className="min-h-0 flex-1 overflow-y-auto pb-4 pt-1">
                {tree?.children?.map((node) => (
                  <TreeNode
                    key={node.path}
                    node={node}
                    depth={0}
                    expanded={expanded}
                    activePath={activePath}
                    dirtyPaths={new Set(files.filter((f) => f.content !== f.original).map((f) => f.path))}
                    onToggle={(p) =>
                      setExpanded((prev) => {
                        const next = new Set(prev);
                        if (next.has(p)) next.delete(p);
                        else next.add(p);
                        return next;
                      })
                    }
                    onOpen={(p) => void openFile(p)}
                  />
                ))}
                {tree && (!tree.children || tree.children.length === 0) && (
                  <div className="px-4 py-3 font-sans-app text-[12.5px] text-[var(--vyme-muted)]">Workspace is empty</div>
                )}
              </div>
            </aside>
          </>
        )}

        {/* Editor main */}
        <div className="flex min-w-0 flex-1 flex-col bg-[#151515]">
          {/* Tabs */}
          {files.length > 0 && (
            <div className="flex h-9 shrink-0 items-stretch overflow-x-auto border-b border-[var(--vyme-border)] bg-[#171717] no-scrollbar">
              {files.map((f) => {
                const active = f.path === activePath;
                const isDirty = f.content !== f.original;
                return (
                  <div
                    key={f.path}
                    className={cn(
                      'group flex shrink-0 cursor-pointer items-center gap-2 border-r border-[var(--vyme-border)] px-3 text-[12.5px]',
                      active ? 'bg-[#151515] text-[var(--vyme-text)]' : 'bg-[#171717] text-[var(--vyme-muted)] hover:text-[var(--vyme-text-2)]',
                    )}
                    onClick={() => setActivePath(f.path)}
                  >
                    <span className="h-4 w-4 shrink-0" style={{ color: fileIconColor(f.path) }}>
                      <FileText size={11} />
                    </span>
                    <span className="max-w-[150px] truncate font-interface">{baseName(f.path)}</span>
                    {isDirty ? (
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--vyme-blue)]" title="Unsaved changes" />
                    ) : null}
                    <button
                      type="button"
                      aria-label={`Close ${f.path}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        closeFile(f.path);
                      }}
                      className="rounded p-0.5 opacity-0 transition hover:bg-white/10 group-hover:opacity-100"
                    >
                      <X size={13} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <div className="relative min-h-0 flex-1">
            {!activeFile ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
                <div className="font-display text-[34px] text-white/10">Vyme</div>
                <div className="font-interface text-[14px] text-[var(--vyme-muted)]">Open a file from the explorer to start editing</div>
                <div className="flex flex-wrap justify-center gap-x-4 gap-y-1 font-mono-app text-[11px] text-[var(--vyme-subtle)]">
                  <span>Ctrl/Cmd+S save</span>
                  <span>Ctrl/Cmd+Z undo</span>
                  <span>{health?.workspace || ''}</span>
                </div>
              </div>
            ) : activeFile.loading ? (
              <div className="flex h-full items-center justify-center text-[var(--vyme-muted)]">
                <Spinner size={20} />
              </div>
            ) : activeFile.error ? (
              <div className="flex h-full items-center justify-center px-6 text-center font-sans-app text-[14px] text-[#fca5a5]">{activeFile.error}</div>
            ) : preview && isMarkdown ? (
              <div className="h-full overflow-y-auto px-6 py-5">
                <div className="mx-auto max-w-[760px]">
                  <Markdown content={activeFile.content} />
                </div>
              </div>
            ) : (
              <Editor
                path={activeFile.path}
                language={languageOf(activeFile.path)}
                value={activeFile.content}
                onChange={(v) => updateContent(v ?? '')}
                onMount={(editor, monaco) => {
                  editorRef.current = editor;
                  monaco.editor.defineTheme('vyme-dark', {
                    base: 'vs-dark',
                    inherit: true,
                    rules: [
                      { token: 'comment', foreground: '6f6d67', fontStyle: 'italic' },
                      { token: 'keyword', foreground: 'c586c0' },
                      { token: 'string', foreground: 'ce9178' },
                      { token: 'number', foreground: 'b5cea8' },
                      { token: 'type', foreground: '4ec9b0' },
                      { token: 'function', foreground: 'dcdcaa' },
                      { token: 'heading', foreground: '569cd6', fontStyle: 'bold' },
                      { token: 'string.link', foreground: '6aabf1', fontStyle: 'underline' },
                    ],
                    colors: {
                      'editor.background': '#151515',
                      'editor.foreground': '#e7e5df',
                      'editor.lineHighlightBackground': '#1d1d1d',
                      'editorLineNumber.foreground': '#4f4d48',
                      'editorLineNumber.activeForeground': '#c9c7bf',
                      'editor.selectionBackground': '#2f4a6b',
                      'editorCursor.foreground': '#f5f5f3',
                      'editorIndentGuide.background1': '#262626',
                      'editorIndentGuide.activeBackground1': '#3a3a3a',
                      'editorWidget.background': '#1c1c1c',
                      'editorWidget.border': '#2c2c2c',
                      'editorSuggestWidget.background': '#1c1c1c',
                      'editorGutter.background': '#151515',
                      'scrollbarSlider.background': '#ffffff22',
                      'scrollbarSlider.hoverBackground': '#ffffff33',
                    },
                  });
                  monaco.editor.defineTheme('vyme-light', {
                    base: 'vs',
                    inherit: true,
                    rules: [],
                    colors: {
                      'editor.background': '#f7f6f3',
                      'editor.foreground': '#1c1b19',
                      'editor.lineHighlightBackground': '#efede8',
                    },
                  });
                  monaco.editor.setTheme(lightMode ? 'vyme-light' : 'vyme-dark');
                  editor.focus();
                }}
                theme={lightMode ? 'vyme-light' : 'vyme-dark'}
                options={{
                  fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                  fontSize: 13.5,
                  lineHeight: 21,
                  minimap: { enabled: false },
                  scrollBeyondLastLine: false,
                  smoothScrolling: true,
                  cursorBlinking: 'smooth',
                  automaticLayout: true,
                  padding: { top: 10 },
                  renderLineHighlight: 'all',
                  wordWrap: 'off',
                  tabSize: 2,
                  scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 },
                  overviewRulerLanes: 0,
                  hideCursorInOverviewRuler: true,
                }}
              />
            )}
          </div>

          {/* Status bar */}
          <footer className="flex h-6 shrink-0 items-center gap-3 border-t border-[var(--vyme-border)] bg-[var(--vyme-surface)] px-3 font-mono-app text-[10.5px] text-[var(--vyme-muted)]">
            <button type="button" onClick={() => setView('chat')} className="hover:text-[var(--vyme-text)]">← Chat</button>
            <span className="flex-1 truncate">{activeFile ? baseName(activeFile.path) : 'No file open'}</span>
            {activeFile && !activeFile.loading && !activeFile.error && (
              <>
                <span>{languageOf(activeFile.path)}</span>
                <span>{activeFile.content.split('\n').length} lines</span>
                {dirty && <span className="text-[var(--vyme-blue)]">Unsaved</span>}
              </>
            )}
            {settings && <span className="hidden sm:inline">LF · UTF-8 · Spaces: 2</span>}
          </footer>
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(discardPath)}
        title="Unsaved changes"
        message={`"${discardPath ? baseName(discardPath) : ''}" has unsaved changes. Close it without saving?`}
        confirmLabel="Discard & close"
        onCancel={() => setDiscardPath(null)}
        onConfirm={() => {
          if (discardPath) {
            const path = discardPath;
            setFiles((prev) => {
              const idx = prev.findIndex((x) => x.path === path);
              const next = prev.filter((x) => x.path !== path);
              if (activePath === path) {
                const neighbor = next[idx] || next[idx - 1] || null;
                setActivePath(neighbor ? neighbor.path : null);
              }
              return next;
            });
          }
          setDiscardPath(null);
        }}
      />
    </div>
  );
}

function ToolbarBtn({
  label,
  onClick,
  children,
  disabled,
  active,
  className,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  disabled?: boolean;
  active?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex h-8 w-8 items-center justify-center rounded-md transition-colors hover:bg-white/10 disabled:opacity-30',
        active ? 'text-[var(--vyme-text)]' : 'text-[var(--vyme-text-2)]',
        className,
      )}
    >
      {children}
    </button>
  );
}

function TreeNode({
  node,
  depth,
  expanded,
  activePath,
  dirtyPaths,
  onToggle,
  onOpen,
}: {
  node: FileNode;
  depth: number;
  expanded: Set<string>;
  activePath: string | null;
  dirtyPaths: Set<string>;
  onToggle: (path: string) => void;
  onOpen: (path: string) => void;
}) {
  const pad = 8 + depth * 12;
  if (node.type === 'dir') {
    const open = expanded.has(node.path);
    const children = node.children || [];
    return (
      <div>
        <button
          type="button"
          onClick={() => onToggle(node.path)}
          className="flex h-[26px] w-full items-center gap-1 pr-2 text-left hover:bg-white/[0.05]"
          style={{ paddingLeft: pad }}
        >
          {open ? <ChevronDown size={14} className="shrink-0 text-[var(--vyme-muted)]" /> : <ChevronRight size={14} className="shrink-0 text-[var(--vyme-muted)]" />}
          {open ? <FolderOpen size={14} className="shrink-0 text-[#8fb4db]" /> : <Folder size={14} className="shrink-0 text-[#8fb4db]" />}
          <span className="truncate font-interface text-[12.5px] text-[var(--vyme-text-2)]">{node.name}</span>
        </button>
        {open &&
          children
            .slice()
            .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1))
            .map((child) => (
              <TreeNode
                key={child.path}
                node={child}
                depth={depth + 1}
                expanded={expanded}
                activePath={activePath}
                dirtyPaths={dirtyPaths}
                onToggle={onToggle}
                onOpen={onOpen}
              />
            ))}
        {open && children.length === 0 && (
          <div className="h-[24px] font-sans-app text-[11.5px] italic text-[var(--vyme-subtle)]" style={{ paddingLeft: pad + 20 }}>
            empty
          </div>
        )}
      </div>
    );
  }
  const active = node.path === activePath;
  return (
    <button
      type="button"
      onClick={() => onOpen(node.path)}
      className={cn('flex h-[26px] w-full items-center gap-1.5 pr-2 text-left hover:bg-white/[0.05]', active && 'bg-white/[0.08]')}
      style={{ paddingLeft: pad + 18 }}
    >
      <FileText size={13} className="shrink-0" style={{ color: fileIconColor(node.name) }} />
      <span className={cn('truncate font-interface text-[12.5px]', active ? 'text-[var(--vyme-text)]' : 'text-[var(--vyme-text-2)]')}>{node.name}</span>
      {dirtyPaths.has(node.path) && <span className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--vyme-blue)]" />}
    </button>
  );
}
