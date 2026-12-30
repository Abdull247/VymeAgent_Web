import { useCallback, useEffect, useRef, useState } from 'react';
import { Book, ChevronRight, Plus, Trash2, Upload } from 'lucide-react';
import type { SkillEntry } from '@shared/types';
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
  instructions: string;
  requiredTools: string;
}

interface SkillsSectionProps {
  /** Bump to open the editor for a new skill (the mobile app's add sheet does this). */
  addNonce?: number;
  /** Bump to reload the list, e.g. after the add sheet imported a file. */
  refreshNonce?: number;
  /** Hide the "New skill" / "Import" buttons when the page top bar owns the add flow. */
  hideAddActions?: boolean;
  /** Hide the big section heading when the page top bar shows the title. */
  hideTitle?: boolean;
  initialScope?: 'global' | 'project';
}

export function SkillsSection({
  addNonce = 0,
  refreshNonce = 0,
  hideAddActions = false,
  hideTitle = false,
  initialScope = 'global',
}: SkillsSectionProps = {}) {
  const showToast = useStore((s) => s.showToast);
  const [skills, setSkills] = useState<SkillEntry[]>(() => readCache('skills') || []);
  const [loading, setLoading] = useState(() => !readCache('skills'));
  const [form, setForm] = useState<FormState | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<SkillEntry | null>(null);
  const importRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await getJson<{ skills: SkillEntry[] }>('/api/skills');
      setSkills(res.skills || []);
      writeCache('skills', res.skills || []);
    } catch (e) {
      showToast(`Could not load skills: ${(e as Error).message}`, 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    void load();
  }, [load]);

  const startNew = (scope: 'global' | 'project' = initialScope) =>
    setForm({ originalName: null, scope, name: '', description: '', instructions: '', requiredTools: '' });
  const startEdit = (s: SkillEntry) =>
    setForm({
      originalName: s.name,
      scope: s.scope,
      name: s.name,
      description: s.description,
      instructions: s.instructions,
      requiredTools: s.requiredTools.join(', '),
    });

  const lastAddNonce = useRef(0);

  useEffect(() => {
    if (!addNonce || addNonce === lastAddNonce.current) return;
    lastAddNonce.current = addNonce;
    startNew(initialScope);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addNonce, initialScope]);

  useEffect(() => {
    if (!refreshNonce) return;
    void load();
  }, [refreshNonce, load]);

  const save = async () => {
    if (!form) return;
    setSaving(true);
    try {
      await postJson('/api/skills', {
        name: form.name,
        description: form.description,
        instructions: form.instructions,
        requiredTools: form.requiredTools.split(',').map((s) => s.trim()).filter(Boolean),
        scope: form.scope,
        originalName: form.originalName,
      });
      showToast('Skill saved');
      setForm(null);
      await load();
    } catch (e) {
      showToast((e as Error).message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const toggle = async (s: SkillEntry, disabled: boolean) => {
    try {
      await postJson('/api/skills/disabled', { name: s.name, scope: s.scope, disabled });
      await load();
    } catch (e) {
      showToast((e as Error).message, 'error');
    }
  };

  const remove = async (s: SkillEntry) => {
    try {
      await deleteJson(`/api/skills/${s.scope}/${encodeURIComponent(s.name)}`);
      showToast('Skill deleted');
      await load();
    } catch (e) {
      showToast((e as Error).message, 'error');
    }
  };

  const importFile = async (file: File) => {
    try {
      const text = await file.text();
      await postJson('/api/skills/import', { text, fallbackName: file.name, scope: 'global' });
      showToast('Skill imported');
      await load();
    } catch (e) {
      showToast((e as Error).message, 'error');
    }
  };

  if (form) {
    return (
      <div>
        <SectionTitle
          title={form.originalName ? 'Edit skill' : 'New skill'}
          subtitle="Skills are instruction playbooks. The agent sees the name and description, then loads the full body with loadSkill when the task matches."
        />
        <div className="space-y-4">
          <Card className="space-y-4 p-4">
            <Field label="Scope" hint="Project skills override global skills with the same name.">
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
            <Field label="Name" hint="Also used as the folder name under the skills directory.">
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. release-checklist" className={inputCls} />
            </Field>
            <Field label="Description" hint="Short text shown to the agent: when should it use this skill?">
              <input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Use when preparing a release" className={inputCls} />
            </Field>
            <Field label="Required tools" hint="Optional comma-separated tool names (kept in frontmatter).">
              <input value={form.requiredTools} onChange={(e) => setForm({ ...form, requiredTools: e.target.value })} placeholder="Bash, readFile" className={inputCls} />
            </Field>
            <Field label="Instructions">
              <textarea
                value={form.instructions}
                onChange={(e) => setForm({ ...form, instructions: e.target.value })}
                spellCheck={false}
                placeholder="Write the step-by-step skill body here…"
                className={cn(inputCls, 'h-[40vh] resize-y font-mono-app text-[13px] leading-relaxed')}
              />
            </Field>
          </Card>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || !form.name.trim() || !form.instructions.trim()}
              className="rounded-full bg-white px-4 py-2 font-interface text-[13.5px] font-medium text-black transition hover:bg-white/90 disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save skill'}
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

  const project = skills.filter((s) => s.scope === 'project');
  const global = skills.filter((s) => s.scope === 'global');

  return (
    <div>
      {!hideTitle && (
        <SectionTitle title="Skills" subtitle="Instruction playbooks stored in ~/.vyme/skills and <project>/.vyme/skills. Enabled skills are listed to the agent; it loads the body with loadSkill." />
      )}
      {!hideAddActions && (
        <div className="mb-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => startNew('global')}
          className="inline-flex items-center gap-1.5 rounded-full bg-white px-3.5 py-2 font-interface text-[13px] font-medium text-black transition hover:bg-white/90"
        >
          <Plus size={14} /> New skill
        </button>
        <button
          type="button"
          onClick={() => importRef.current?.click()}
          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-2 font-interface text-[13px] text-[var(--vyme-text)] transition hover:bg-white/[0.08]"
        >
          <Upload size={14} /> Import SKILL.md
        </button>
        <input
          ref={importRef}
          type="file"
          accept=".md,text/markdown,text/plain"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void importFile(f);
            e.target.value = '';
          }}
        />
        </div>
      )}

      {loading ? (
        <LoadingBlock />
      ) : skills.length === 0 ? (
        <div className="rounded-[20px] bg-[var(--vyme-surface)] p-6 text-center">
          <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-white/[0.07] text-[var(--vyme-text-2)]">
            <Book size={20} />
          </div>
          <div className="font-interface text-[15px] text-[var(--vyme-text)]">No skills yet</div>
          <p className="mx-auto mt-1 max-w-[420px] font-sans-app text-[13px] leading-relaxed text-[var(--vyme-muted)]">
            Create a skill or import a SKILL.md file. Skills can also be dropped into ~/.vyme/skills/&lt;name&gt;/SKILL.md.
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {[
            { label: 'Project skills', items: project, empty: 'No project skills in this workspace.' },
            { label: 'Global skills', items: global, empty: 'No global skills installed.' },
          ].map((group) => (
            <div key={group.label}>
              <div className="mb-2 px-1 font-interface text-[12px] font-semibold uppercase tracking-wider text-[var(--vyme-muted)]">{group.label}</div>
              {group.items.length === 0 ? (
                <div className="rounded-[16px] border border-dashed border-[var(--vyme-border)] px-4 py-4 font-sans-app text-[13px] text-[var(--vyme-muted)]">{group.empty}</div>
              ) : (
                <div className="space-y-1.5">
                  {group.items.map((s) => (
                    <div key={`${s.scope}:${s.name}`} className="flex items-center gap-2 rounded-[16px] bg-[var(--vyme-surface)] pr-2 pl-1 settings-item">
                      <button type="button" onClick={() => startEdit(s)} className="flex min-w-0 flex-1 items-center gap-3 rounded-[14px] px-3 py-3 text-left transition hover:bg-[var(--vyme-surface-2)]">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-white/[0.07] text-[var(--vyme-text-2)]">
                          <Book size={17} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span
                            className={cn(
                              'block truncate font-interface text-[14.5px] font-medium',
                              s.disabled ? 'text-[var(--vyme-muted)]' : 'text-[var(--vyme-text)]',
                            )}
                            title={s.name}
                          >
                            {s.name}
                          </span>
                          <span className="mt-0.5 flex min-w-0 items-center gap-1.5">
                            <span className="shrink-0">
                              <ScopeBadge scope={s.scope} />
                            </span>
                            <span className="min-w-0 truncate font-sans-app text-[12.5px] text-[var(--vyme-muted)]">{s.description || 'No description'}</span>
                          </span>
                        </span>
                        <ChevronRight size={17} className="hidden shrink-0 text-[var(--vyme-subtle)] sm:block" />
                      </button>
                      <Toggle checked={!s.disabled} onChange={(v) => void toggle(s, !v)} size="sm" />
                      <button
                        type="button"
                        aria-label="Delete skill"
                        onClick={() => setDeleteTarget(s)}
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
        title="Delete skill"
        message={deleteTarget ? `Delete skill "${deleteTarget.name}"? Its folder and instructions will be removed.` : ''}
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
