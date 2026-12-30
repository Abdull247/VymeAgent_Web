import { useCallback, useEffect, useState } from 'react';
import { Box, ChevronRight, Plus, RefreshCw, Trash2 } from 'lucide-react';
import type { McpScope, McpServerConfig, McpServerEntry, McpServerStatus } from '@shared/types';
import { deleteJson, getJson, postJson, putJson } from '../../lib/api';
import { useStore } from '../../store';
import { ConfirmDialog, Segmented, Spinner, Toggle } from '../../components/ui';
import { Card, Field, LoadingBlock, ScopeBadge, SectionTitle, inputCls } from './common';
import { cn } from '../../lib/utils';
import { readCache, writeCache } from '../../lib/cache';

interface McpStateResponse {
  servers?: (McpServerEntry & { status: McpServerStatus })[];
}

interface FormState {
  originalName: string | null;
  originalScope: McpScope;
  scope: McpScope;
  type: 'http' | 'stdio';
  name: string;
  url: string;
  headersText: string;
  command: string;
  argsText: string;
  envText: string;
  enabled: boolean;
}

function parseKv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    const colon = trimmed.indexOf(':');
    const idx = eq >= 0 && (colon < 0 || eq < colon) ? eq : colon;
    if (idx <= 0) continue;
    out[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim();
  }
  return out;
}

function formatKv(obj?: Record<string, string>): string {
  return Object.entries(obj || {})
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
}

function statusColor(state: McpServerStatus['state']): string {
  switch (state) {
    case 'connected':
      return 'bg-[#4ade80]/15 text-[#4ade80]';
    case 'connecting':
      return 'bg-[#fbbf24]/15 text-[#fcd34d]';
    case 'failed':
      return 'bg-[#f87171]/15 text-[#fca5a5]';
    default:
      return 'bg-white/[0.07] text-[var(--vyme-muted)]';
  }
}

export function McpSection() {
  const showToast = useStore((s) => s.showToast);
  const [servers, setServers] = useState<(McpServerEntry & { status: McpServerStatus })[]>(() => readCache('mcp') || []);
  const [loading, setLoading] = useState(() => !readCache('mcp'));
  const [reloading, setReloading] = useState(false);
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<McpServerEntry | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await getJson<McpStateResponse>('/api/mcp');
      setServers(res.servers || []);
      writeCache('mcp', res.servers || []);
    } catch (e) {
      showToast(`Could not load MCP servers: ${(e as Error).message}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const startNew = () =>
    setForm({
      originalName: null,
      originalScope: 'global',
      scope: 'global',
      type: 'http',
      name: '',
      url: '',
      headersText: '',
      command: '',
      argsText: '',
      envText: '',
      enabled: true,
    });

  const startEdit = (s: McpServerEntry) => {
    const cfg = s.config || {};
    const isStdio = Boolean(cfg.command);
    setForm({
      originalName: s.name,
      originalScope: s.scope,
      scope: s.scope,
      type: isStdio ? 'stdio' : 'http',
      name: s.name,
      url: cfg.url || '',
      headersText: formatKv(cfg.headers),
      command: cfg.command || '',
      argsText: (cfg.args || []).join(' '),
      envText: formatKv(cfg.env),
      enabled: cfg.enabled !== false,
    });
  };

  const save = async () => {
    if (!form) return;
    setSaving(true);
    try {
      const config: McpServerConfig = form.type === 'http'
        ? { url: form.url.trim(), headers: parseKv(form.headersText), enabled: form.enabled }
        : { command: form.command.trim(), args: form.argsText.split(/\s+/).filter(Boolean), env: parseKv(form.envText), enabled: form.enabled };
      const res = await putJson<McpStateResponse>('/api/mcp/servers', { name: form.name, scope: form.scope, config });
      setServers(res.servers || []);
      showToast('MCP server saved');
      setForm(null);
    } catch (e) {
      showToast((e as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (entry: McpServerEntry, enabled: boolean) => {
    try {
      const res = await putJson<McpStateResponse>('/api/mcp/servers', {
        name: entry.name,
        scope: entry.scope,
        config: { ...entry.config, enabled },
      });
      setServers(res.servers || []);
    } catch (e) {
      showToast((e as Error).message, 'error');
      await load();
    }
  };

  const remove = async (entry: McpServerEntry) => {
    try {
      const res = await deleteJson<McpStateResponse>(`/api/mcp/servers/${encodeURIComponent(entry.name)}?scope=${entry.scope}`);
      setServers(res.servers || []);
      showToast('MCP server removed');
    } catch (e) {
      showToast((e as Error).message, 'error');
      await load();
    }
  };

  const reload = async () => {
    setReloading(true);
    try {
      const res = await postJson<McpStateResponse>('/api/mcp/reload', {});
      setServers(res.servers || []);
      showToast('MCP servers reloaded');
    } catch (e) {
      showToast((e as Error).message, 'error');
    } finally {
      setReloading(false);
    }
  };

  if (form) {
    return (
      <div>
        <SectionTitle
          title={form.originalName ? 'Edit MCP server' : 'Add MCP server'}
          subtitle="Remote HTTP (Streamable HTTP) servers and local stdio commands are supported. Connected tools appear to the agent as mcp__<server>__<tool>."
        />
        <div className="space-y-4">
          <Card className="space-y-4 p-4">
            <Field label="Scope" hint="Project servers override global servers with the same name.">
              <div className="w-[220px] max-w-full">
                <Segmented
                  value={form.scope}
                  onChange={(v) => setForm({ ...form, scope: v as McpScope })}
                  options={[
                    { value: 'global', label: 'Global' },
                    { value: 'project', label: 'Project' },
                  ]}
                />
              </div>
            </Field>
            <Field label="Name" hint="Letters, numbers, underscores and hyphens only. Used in the tool name.">
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. context7" className={inputCls} />
            </Field>
            <Field label="Transport">
              <div className="w-[220px] max-w-full">
                <Segmented
                  value={form.type}
                  onChange={(v) => setForm({ ...form, type: v as 'http' | 'stdio' })}
                  options={[
                    { value: 'http', label: 'HTTP' },
                    { value: 'stdio', label: 'stdio' },
                  ]}
                />
              </div>
            </Field>
            {form.type === 'http' ? (
              <>
                <Field label="Server URL">
                  <input value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="https://example.com/mcp" className={inputCls} />
                </Field>
                <Field label="Headers (optional)" hint="One per line: Header: value. For example Authorization: Bearer <token>.">
                  <textarea value={form.headersText} onChange={(e) => setForm({ ...form, headersText: e.target.value })} rows={3} spellCheck={false} className={cn(inputCls, 'font-mono-app text-[13px]')} />
                </Field>
              </>
            ) : (
              <>
                <Field label="Command" hint="Executable started on the server inside the project workspace.">
                  <input value={form.command} onChange={(e) => setForm({ ...form, command: e.target.value })} placeholder="npx" className={inputCls} />
                </Field>
                <Field label="Arguments">
                  <input value={form.argsText} onChange={(e) => setForm({ ...form, argsText: e.target.value })} placeholder="-y @modelcontextprotocol/server-filesystem ." className={cn(inputCls, 'font-mono-app text-[13px]')} />
                </Field>
                <Field label="Environment (optional)" hint="One per line: KEY=value.">
                  <textarea value={form.envText} onChange={(e) => setForm({ ...form, envText: e.target.value })} rows={3} spellCheck={false} className={cn(inputCls, 'font-mono-app text-[13px]')} />
                </Field>
              </>
            )}
          </Card>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || !form.name.trim()}
              className="rounded-full bg-white px-4 py-2 font-interface text-[13.5px] font-medium text-black transition hover:bg-white/90 disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save server'}
            </button>
            <button
              type="button"
              onClick={() => setForm(null)}
              className="rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-4 py-2 font-interface text-[13.5px] text-[var(--vyme-text)] transition hover:bg-white/[0.08]"
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <SectionTitle title="MCP Servers" subtitle="Model Context Protocol servers add tools to the agent. Config is stored in ~/.vyme/mcp.json and <project>/.vyme/mcp.json (project overrides global)." />
      <div className="mb-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={startNew}
          className="inline-flex items-center gap-1.5 rounded-full bg-white px-3.5 py-2 font-interface text-[13px] font-medium text-black transition hover:bg-white/90"
        >
          <Plus size={14} /> Add server
        </button>
        <button
          type="button"
          onClick={() => void reload()}
          disabled={reloading}
          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-2 font-interface text-[13px] text-[var(--vyme-text)] transition hover:bg-white/[0.08] disabled:opacity-50"
        >
          {reloading ? <Spinner size={13} /> : <RefreshCw size={14} />} Reconnect all
        </button>
      </div>

      {loading ? (
        <LoadingBlock />
      ) : servers.length === 0 ? (
        <div className="rounded-[20px] bg-[var(--vyme-surface)] p-6 text-center">
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-white/[0.07] text-[var(--vyme-text-2)]">
            <Box size={20} />
          </div>
          <div className="font-interface text-[15px] text-[var(--vyme-text)]">No MCP servers configured</div>
          <p className="mx-auto mt-1 max-w-[440px] font-sans-app text-[13px] leading-relaxed text-[var(--vyme-muted)]">
            Add a remote HTTP endpoint or a local stdio command. Connected servers expose their tools to the agent automatically.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          {servers.map((s) => (
            <div key={`${s.scope}:${s.name}`} className="rounded-[18px] bg-[var(--vyme-surface)] p-4 settings-item">
              <div className="flex items-start gap-3">
                <button type="button" onClick={() => startEdit(s)} className="flex min-w-0 flex-1 items-start gap-3 text-left">
                  <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-white/[0.07] text-[var(--vyme-text-2)]">
                    <Box size={17} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-interface text-[14.5px] font-medium text-[var(--vyme-text)]">{s.name}</span>
                      <span className={cn('rounded-full px-2 py-0.5 font-interface text-[10.5px]', statusColor(s.status.state))}>
                        {s.status.state === 'connected' ? `Connected · ${s.status.toolCount} tool${s.status.toolCount === 1 ? '' : 's'}` : s.status.state}
                      </span>
                      <span className="rounded-full bg-white/[0.07] px-2 py-0.5 font-interface text-[10.5px] text-[var(--vyme-text-2)]">{s.config.command ? 'stdio' : 'http'}</span>
                      <ScopeBadge scope={s.scope} />
                    </span>
                    <span className="mt-1 block truncate font-mono-app text-[12px] text-[var(--vyme-muted)]">{s.config.command ? `${s.config.command} ${(s.config.args || []).join(' ')}` : s.config.url || ''}</span>
                    {s.status.error && <span className="mt-1 block break-words font-sans-app text-[12px] leading-snug text-[#fca5a5]">{s.status.error}</span>}
                    {s.status.tools.length > 0 && (
                      <span className="mt-1.5 flex flex-wrap gap-1.5">
                        {s.status.tools.slice(0, 8).map((t) => (
                          <span key={t} className="rounded-md bg-white/[0.05] px-1.5 py-0.5 font-mono-app text-[11px] text-[var(--vyme-text-2)]">{t}</span>
                        ))}
                        {s.status.tools.length > 8 && <span className="font-sans-app text-[11px] text-[var(--vyme-muted)]">+{s.status.tools.length - 8} more</span>}
                      </span>
                    )}
                  </span>
                  <ChevronRight size={17} className="mt-1.5 shrink-0 text-[var(--vyme-subtle)]" />
                </button>
                <Toggle checked={s.config.enabled !== false} onChange={(v) => void toggle(s, v)} size="sm" />
                <button
                  type="button"
                  aria-label="Delete MCP server"
                  onClick={() => setDeleteTarget(s)}
                  className="rounded-full p-2 text-[var(--vyme-muted)] transition hover:bg-white/10 hover:text-[#f87171]"
                >
                  <Trash2 size={15} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Remove MCP server"
        message={deleteTarget ? `Remove MCP server "${deleteTarget.name}" from the ${deleteTarget.scope} config? Its tools will be unregistered.` : ''}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          const target = deleteTarget;
          setDeleteTarget(null);
          if (target) void remove(target);
        }}
      />
    </div>
  );
}
