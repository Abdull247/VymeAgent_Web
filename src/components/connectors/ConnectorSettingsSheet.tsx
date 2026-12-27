import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronRight, MessageSquare, Save, TriangleAlert } from 'lucide-react';
import { useStore } from '../../store';
import { Sheet, Spinner, Toggle } from '../ui';
import {
  getWhatsAppSettings,
  saveWhatsAppSettings,
  type AutoReplyScope,
  type ConnectorSettings,
  type ConnectorSettingsResponse,
  type WhatsAppLink,
} from '../../lib/aicode';
import { cn } from '../../lib/utils';

const scopes: { value: AutoReplyScope; label: string }[] = [
  { value: 'dm', label: 'Direct chats' },
  { value: 'groups', label: 'Groups' },
  { value: 'all', label: 'Both' },
];

const inputCls =
  'w-full rounded-[12px] border border-[var(--vyme-border)] bg-[var(--vyme-input-bg)] px-3.5 py-2.5 font-interface text-[14px] text-[var(--vyme-text)] outline-none transition placeholder:text-[var(--vyme-subtle)] focus:border-white/30';

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="font-interface text-[12.5px] text-[var(--vyme-text-2)]">{label}</span>
      <div className="mt-1.5">{children}</div>
      {hint && <span className="mt-1.5 block font-sans-app text-[12px] leading-relaxed text-[var(--vyme-muted)]">{hint}</span>}
    </label>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mt-5">
      <div className="mb-2 px-1 font-interface text-[11.5px] font-semibold uppercase tracking-wider text-[var(--vyme-muted)]">
        {title}
      </div>
      <div className="space-y-3 rounded-[18px] bg-white/[0.03] p-4">{children}</div>
    </div>
  );
}

/**
 * Connector settings for a linked WhatsApp account: auto-reply, the model and
 * fallbacks the agent uses, its prompt, allowed tools and workspace.
 */
export function ConnectorSettingsSheet({
  open,
  link,
  onClose,
  onOpenChats,
}: {
  open: boolean;
  link: WhatsAppLink | null;
  onClose: () => void;
  onOpenChats: () => void;
}) {
  const showToast = useStore((s) => s.showToast);
  const [data, setData] = useState<ConnectorSettingsResponse | null>(null);
  const [form, setForm] = useState<ConnectorSettings | null>(null);
  const [fallbacksText, setFallbacksText] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (linkId: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await getWhatsAppSettings(linkId);
      setData(res);
      setForm(res.settings);
      setFallbacksText(res.settings.fallbackModels.join(', '));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open || !link) return;
    setData(null);
    setForm(null);
    void load(link.id);
  }, [open, link?.id, load]);

  const toolGroups = useMemo(() => {
    const groups = new Map<string, ConnectorSettingsResponse['tools']>();
    for (const tool of data?.tools || []) {
      const key = tool.category || 'other';
      const list = groups.get(key) || [];
      list.push(tool);
      groups.set(key, list);
    }
    return [...groups.entries()];
  }, [data]);

  const update = (patch: Partial<ConnectorSettings>) => setForm((prev) => (prev ? { ...prev, ...patch } : prev));

  const toggleTool = (name: string) => {
    if (!form) return;
    const has = form.allowedTools.includes(name);
    update({ allowedTools: has ? form.allowedTools.filter((n) => n !== name) : [...form.allowedTools, name] });
  };

  const save = async () => {
    if (!link || !form) return;
    setSaving(true);
    setError(null);
    try {
      const fallbackModels = fallbacksText
        .split(/[,\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await saveWhatsAppSettings(link.id, { ...form, fallbackModels });
      setData(res);
      setForm(res.settings);
      setFallbacksText(res.settings.fallbackModels.join(', '));
      showToast(res.settings.autoReply ? 'Connector settings saved. Auto-reply is on.' : 'Connector settings saved.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Connector settings"
      footer={
        form ? (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-full bg-white px-4 py-2.5 font-interface text-[13.5px] font-medium text-black transition hover:bg-white/90 disabled:opacity-60"
            >
              {saving ? <Spinner size={15} /> : <Save size={15} />} {saving ? 'Saving…' : 'Save settings'}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-4 py-2.5 font-interface text-[13.5px] text-[var(--vyme-text)] transition hover:bg-white/[0.08]"
            >
              Close
            </button>
          </div>
        ) : undefined
      }
    >
      {loading || !form || !data ? (
        <div className="flex flex-col items-center gap-3 py-10 text-[var(--vyme-muted)]">
          {error ? (
            <>
              <p className="font-sans-app text-[13px] text-[#fca5a5]">{error}</p>
              <button
                type="button"
                onClick={() => link && void load(link.id)}
                className="rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-2 font-interface text-[13px]"
              >
                Try again
              </button>
            </>
          ) : (
            <Spinner size={20} />
          )}
        </div>
      ) : (
        <div className="pb-1">
          {link?.phoneNumber && (
            <p className="font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">
              Settings for +{link.phoneNumber}. The agent answers with the tools below and can read and manage this WhatsApp account.
            </p>
          )}

          {!data.defaults.llmConfigured && (
            <div className="mt-3 flex items-start gap-2 rounded-[14px] border border-[#fbbf24]/25 bg-[#fbbf24]/10 px-3.5 py-3 font-sans-app text-[12.5px] leading-relaxed text-[#fcd34d]">
              <TriangleAlert size={15} className="mt-0.5 shrink-0" />
              <span>
                The server has no language model key yet. Add <b>AGENT_LLM_API_KEY</b> to the server env, then auto-reply can answer.
              </span>
            </div>
          )}

          <Group title="Auto-reply">
            <div className="flex items-center justify-between gap-4">
              <div className="min-w-0">
                <div className="font-interface text-[14px] text-[var(--vyme-text)]">Let the agent reply by itself</div>
                <div className="mt-0.5 font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">
                  New messages are sent to the model with the allowed tools. The reply goes out on your number.
                </div>
              </div>
              <Toggle checked={form.autoReply} onChange={(v) => update({ autoReply: v })} />
            </div>

            {form.autoReply && (
              <>
                <div>
                  <span className="font-interface text-[12.5px] text-[var(--vyme-text-2)]">Reply to</span>
                  <div className="mt-1.5 flex rounded-full bg-white/[0.06] p-1">
                    {scopes.map((scope) => (
                      <button
                        key={scope.value}
                        type="button"
                        onClick={() => update({ replyTo: scope.value })}
                        className={cn(
                          'flex-1 rounded-full px-3 py-1.5 font-interface text-[12.5px] transition-colors',
                          form.replyTo === scope.value
                            ? 'bg-[var(--vyme-text)] font-medium text-[var(--vyme-bg)]'
                            : 'text-[var(--vyme-muted)] hover:text-[var(--vyme-text)]',
                        )}
                      >
                        {scope.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Reply delay (ms)">
                    <input
                      type="number"
                      min={0}
                      max={60000}
                      step={500}
                      value={form.replyDelayMs}
                      onChange={(e) => update({ replyDelayMs: Math.max(0, Number(e.target.value) || 0) })}
                      className={inputCls}
                    />
                  </Field>
                  <Field label="Ignore messages that start with">
                    <input
                      value={form.ignorePrefix}
                      onChange={(e) => update({ ignorePrefix: e.target.value })}
                      placeholder="e.g. ."
                      className={inputCls}
                    />
                  </Field>
                </div>
              </>
            )}
          </Group>

          <Group title="Model">
            <Field label="Default model" hint={`The server default is ${data.defaults.model}. Type any chat model name the server can call.`}>
              <input
                value={form.model}
                onChange={(e) => update({ model: e.target.value })}
                placeholder={data.defaults.model}
                spellCheck={false}
                className={inputCls}
              />
            </Field>
            <Field label="Fallback models" hint="Comma separated. Tried in order when the default model fails.">
              <input
                value={fallbacksText}
                onChange={(e) => setFallbacksText(e.target.value)}
                placeholder="gpt-4o-mini, gpt-4.1-mini"
                spellCheck={false}
                className={inputCls}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="History messages" hint="How many older messages the agent reads.">
                <input
                  type="number"
                  min={1}
                  max={60}
                  value={form.historyLimit}
                  onChange={(e) => update({ historyLimit: Math.max(1, Number(e.target.value) || 1) })}
                  className={inputCls}
                />
              </Field>
              <Field label="Default workspace" hint="Name the agent uses for its notes and files.">
                <input
                  value={form.workspace}
                  onChange={(e) => update({ workspace: e.target.value })}
                  placeholder="personal-assistant"
                  className={inputCls}
                />
              </Field>
            </div>
          </Group>

          <Group title="Prompt">
            <Field label="Custom instructions" hint="Added after the built-in assistant prompt. Tell the agent how to talk and what to do.">
              <textarea
                value={form.systemPrompt}
                onChange={(e) => update({ systemPrompt: e.target.value })}
                rows={5}
                placeholder="For example: Answer in Yoruba for family chats. Always confirm meetings before you accept."
                className={cn(inputCls, 'resize-y font-sans-app text-[13.5px] leading-relaxed')}
              />
            </Field>
          </Group>

          <Group title="Allowed tools">
            <p className="font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">
              {form.allowedTools.length === 0
                ? 'No tools picked, so the agent uses the safe default set (text replies, reactions, reading chats and groups).'
                : `${form.allowedTools.length} tool${form.allowedTools.length === 1 ? '' : 's'} allowed. send_text is always allowed.`}
            </p>
            <div className="max-h-[260px] space-y-3 overflow-y-auto pr-1">
              {toolGroups.map(([groupName, tools]) => (
                <div key={groupName}>
                  <div className="mb-1.5 font-interface text-[11px] font-semibold uppercase tracking-wider text-[var(--vyme-muted)]">
                    {groupName}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {tools.map((tool) => {
                      const on = form.allowedTools.includes(tool.name);
                      return (
                        <button
                          key={tool.name}
                          type="button"
                          title={tool.description}
                          onClick={() => toggleTool(tool.name)}
                          className={cn(
                            'rounded-full px-2.5 py-1 font-mono-app text-[11.5px] transition-colors',
                            on
                              ? 'bg-[var(--vyme-text)] text-[var(--vyme-bg)]'
                              : 'bg-white/[0.06] text-[var(--vyme-muted)] hover:text-[var(--vyme-text)]',
                          )}
                        >
                          {tool.name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
            {form.allowedTools.length > 0 && (
              <button
                type="button"
                onClick={() => update({ allowedTools: [] })}
                className="font-interface text-[12.5px] text-[var(--vyme-text-2)] underline-offset-2 hover:underline"
              >
                Reset to the default tools
              </button>
            )}
          </Group>

          {form.autoReply && (
            <button
              type="button"
              onClick={onOpenChats}
              className="settings-item mt-5 flex w-full items-center gap-3 rounded-[18px] bg-[var(--vyme-surface-2)] px-4 py-3.5 text-left transition hover:bg-white/[0.08]"
            >
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[#25d366]/15 text-[#4ade80]">
                <MessageSquare size={17} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-interface text-[14.5px] font-medium text-[var(--vyme-text)]">Agent chats</span>
                <span className="mt-0.5 block font-sans-app text-[12.5px] leading-snug text-[var(--vyme-muted)]">
                  Chats and groups the agent has talked in, with the full messages.
                </span>
              </span>
              <ChevronRight size={17} className="shrink-0 text-[var(--vyme-subtle)]" />
            </button>
          )}

          {error && <p className="mt-3 font-sans-app text-[12.5px] text-[#fca5a5]">{error}</p>}
        </div>
      )}
    </Sheet>
  );
}
