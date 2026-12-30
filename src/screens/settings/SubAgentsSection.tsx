import { useCallback, useEffect, useState } from 'react';
import { ChevronRight, Plus, Trash2, Users } from 'lucide-react';
import type { AgentDefinitionEntry } from '@shared/types';
import { deleteJson, getJson, postJson } from '../../lib/api';
import { useStore } from '../../store';
import { ConfirmDialog, Segmented, Toggle } from '../../components/ui';
import { Card, Field, LoadingBlock, ScopeBadge, SectionTitle, inputCls } from './common';
import { cn } from '../../lib/utils';
import { readCache, writeCache } from '../../lib/cache';

interface FormState {
  originalName: string | null;
  scope: 'global' | 'project';
  name: string;
  description: string;
  model: string;
  provider: string;
  allowedTools: string;
  disallowedTools: string;
  prompt: string;
  disabled: boolean;
}

export function SubAgentsSection() {
  const showToast = useStore((s) => s.showToast);
  const config = useStore((s) => s.config);
  const [agents, setAgents] = useState<AgentDefinitionEntry[]>(() => readCache('subagents') || []);
  const [loading, setLoading] = useState(() => !readCache('subagents'));
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AgentDefinitionEntry | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await getJson<{ agents: AgentDefinitionEntry[] }>('/api/agents');
      setAgents(res.agents || []);
      writeCache('subagents', res.agents || []);
    } catch (e) {
      showToast(`Could not load subagents: ${(e as Error).message}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const startNew = () =>
    setForm({ originalName: null, scope: 'global', name: '', description: '', model: '', provider: '', allowedTools: '', disallowedTools: '', prompt: '', disabled: false });
  const startEdit = (a: AgentDefinitionEntry) =>
    setForm({
      originalName: a.name,
      scope: a.scope,
      name: a.name,
      description: a.description,
      model: a.model || '',
      provider: a.provider || '',
      allowedTools: a.allowedTools.join(', '),
      disallowedTools: a.disallowedTools.join(', '),
      prompt: a.prompt,
      disabled: a.disabled,
    });

  const save = async () => {
    if (!form) return;
    setSaving(true);
    try {
      await postJson('/api/agents', {
        name: form.name,
        description: form.description,
        model: form.model,
        provider: form.provider,
        allowedTools: form.allowedTools.split(',').map((s) => s.trim()).filter(Boolean),
        disallowedTools: form.disallowedTools.split(',').map((s) => s.trim()).filter(Boolean),
        prompt: form.prompt,
        disabled: form.disabled,
        scope: form.scope,
        originalName: form.originalName,
      });
      showToast('Subagent saved');
      setForm(null);
      await load();
    } catch (e) {
      showToast((e as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (a: AgentDefinitionEntry, disabled: boolean) => {
    try {
      await postJson('/api/agents', {
        name: a.name,
        description: a.description,
        model: a.model,
        provider: a.provider,
        allowedTools: a.allowedTools,
        disallowedTools: a.disallowedTools,
        prompt: a.prompt,
        disabled,
        scope: a.scope,
        originalName: a.name,
      });
      await load();
    } catch (e) {
      showToast((e as Error).message, 'error');
    }
  };

  const remove = async (a: AgentDefinitionEntry) => {
    try {
      await deleteJson(`/api/agents/${a.scope}/${encodeURIComponent(a.name)}`);
      showToast('Subagent deleted');
      await load();
    } catch (e) {
      showToast((e as Error).message, 'error');
    }
  };

  if (form) {
    const modelOptions = (config?.providers || []).flatMap((p) => (p.isEnabled ? p.models.map((m) => ({ provider: p.name, model: m })) : []));
    return (
      <div>
        <SectionTitle
          title={form.originalName ? 'Edit subagent' : 'New subagent'}
          subtitle="Custom subagents run with an independent context. The agent picks them with task(agent=name) and gets the final reply back."
        />
        <div className="space-y-4">
          <Card className="space-y-4 p-4">
            <Field label="Scope" hint="Project definitions override global ones with the same name.">
              <div className="w-[220px] max-w-full">
                <Segmented
                  value={form.scope}
                  onChange={(v) => setForm({ ...form, scope: v as 'global' | 'project' })}
                  options={[
                    { value: 'global', label: 'Global' },
                    { value: 'project', label: 'Project' },
                  ]}
                />
              </div>
            </Field>
            <Field label="Name" hint="Identifier used by task(agent=...). Letters, numbers, dashes, underscores.">
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. code-reviewer" className={inputCls} />
            </Field>
            <Field label="Description" hint="When should the agent dispatch this subagent?">
              <input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Reviews recent changes for bugs" className={inputCls} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Model (optional)" hint="Leave empty to inherit the parent session model.">
                <input
                  value={form.model}
                  onChange={(e) => setForm({ ...form, model: e.target.value })}
                  placeholder="Inherit parent model"
                  list="vyme-agent-models"
                  className={inputCls}
                />
                <datalist id="vyme-agent-models">
                  {Array.from(new Set(modelOptions.map((o) => o.model))).map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </Field>
              <Field label="Provider (optional)" hint="Vendor id or name. Empty = inherit parent vendor.">
                <input value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })} placeholder="Inherit parent vendor" className={inputCls} />
              </Field>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Allowed tools (optional)" hint="Comma-separated allow list. Empty = all tools. Supports prefix* like mcp__server__*.">
                <input value={form.allowedTools} onChange={(e) => setForm({ ...form, allowedTools: e.target.value })} placeholder="readFile, search, Bash" className={inputCls} />
              </Field>
              <Field label="Disallowed tools (optional)" hint="Comma-separated deny list. Applied before the allow list.">
                <input value={form.disallowedTools} onChange={(e) => setForm({ ...form, disallowedTools: e.target.value })} placeholder="writeFile, editFile" className={inputCls} />
              </Field>
            </div>
            <Field label="Instructions (system prompt)">
              <textarea
                value={form.prompt}
                onChange={(e) => setForm({ ...form, prompt: e.target.value })}
                spellCheck={false}
                placeholder="Describe how this subagent should work and what its final reply must include…"
                className={cn(inputCls, 'h-[36vh] resize-y font-mono-app text-[13px] leading-relaxed')}
              />
            </Field>
          </Card>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || !form.name.trim() || !form.prompt.trim()}
              className="rounded-full bg-white px-4 py-2 font-interface text-[13.5px] font-medium text-black transition hover:bg-white/90 disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save subagent'}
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

  const project = agents.filter((a) => a.scope === 'project');
  const global = agents.filter((a) => a.scope === 'global');

  return (
    <div>
      <SectionTitle title="Subagents" subtitle="Definitions live in ~/.vyme/agents/<name>.md and <project>/.vyme/agents/. Without custom definitions, the agent can still spawn the default general subagent." />
      <div className="mb-4">
        <button
          type="button"
          onClick={startNew}
          className="inline-flex items-center gap-1.5 rounded-full bg-white px-3.5 py-2 font-interface text-[13px] font-medium text-black transition hover:bg-white/90"
        >
          <Plus size={14} /> New subagent
        </button>
      </div>

      {loading ? (
        <LoadingBlock />
      ) : agents.length === 0 ? (
        <div className="rounded-[20px] bg-[var(--vyme-surface)] p-6 text-center">
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-white/[0.07] text-[var(--vyme-text-2)]">
            <Users size={20} />
          </div>
          <div className="font-interface text-[15px] text-[var(--vyme-text)]">No custom subagents yet</div>
          <p className="mx-auto mt-1 max-w-[440px] font-sans-app text-[13px] leading-relaxed text-[var(--vyme-muted)]">
            Create one to give the main agent a specialist (for example a reviewer or test writer). The task tool spawns up to 5 subagents in parallel.
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {[
            { label: 'Project subagents', items: project, empty: 'No project subagents.' },
            { label: 'Global subagents', items: global, empty: 'No global subagents.' },
          ].map((group) => (
            <div key={group.label}>
              <div className="mb-2 px-1 font-interface text-[12px] font-semibold uppercase tracking-wider text-[var(--vyme-muted)]">{group.label}</div>
              {group.items.length === 0 ? (
                <div className="rounded-[16px] border border-dashed border-[var(--vyme-border)] px-4 py-4 font-sans-app text-[13px] text-[var(--vyme-muted)]">{group.empty}</div>
              ) : (
                <div className="space-y-1.5">
                  {group.items.map((a) => (
                    <div key={`${a.scope}:${a.name}`} className="flex items-center gap-2 rounded-[16px] bg-[var(--vyme-surface)] pr-2 pl-1 settings-item">
                      <button type="button" onClick={() => startEdit(a)} className="flex min-w-0 flex-1 items-center gap-3 rounded-[14px] px-3 py-3 text-left transition hover:bg-[var(--vyme-surface-2)]">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-white/[0.07] text-[var(--vyme-text-2)]">
                          <Users size={17} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="truncate font-interface text-[14.5px] font-medium text-[var(--vyme-text)]">{a.name}</span>
                            {a.model && <span className="rounded-full bg-[#6aabf1]/15 px-2 py-0.5 font-interface text-[10.5px] text-[#6aabf1]">{a.model}</span>}
                            <span className={cn('rounded-full px-2 py-0.5 font-interface text-[10.5px]', a.disabled ? 'bg-white/[0.07] text-[var(--vyme-muted)]' : 'bg-[#4ade80]/15 text-[#4ade80]')}>
                              {a.disabled ? 'Disabled' : 'Enabled'}
                            </span>
                            <ScopeBadge scope={a.scope} />
                          </span>
                          <span className="mt-0.5 block truncate font-sans-app text-[12.5px] text-[var(--vyme-muted)]">{a.description || 'No description'}</span>
                        </span>
                        <ChevronRight size={17} className="shrink-0 text-[var(--vyme-subtle)]" />
                      </button>
                      <Toggle checked={!a.disabled} onChange={(v) => void toggle(a, !v)} size="sm" />
                      <button
                        type="button"
                        aria-label="Delete subagent"
                        onClick={() => setDeleteTarget(a)}
                        className="rounded-full p-2 text-[var(--vyme-muted)] transition hover:bg-white/10 hover:text-[#f87171]"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete subagent"
        message={deleteTarget ? `Delete subagent "${deleteTarget.name}"? Its definition file will be removed.` : ''}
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
