import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronRight,
  Eye,
  EyeOff,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { ProviderConfig, ProviderPreset, ProviderType, VymeConfig } from '@shared/types';
import { useStore } from '../../store';
import { getJson, postJson } from '../../lib/api';
import { ConfirmDialog, ProviderIcon, Segmented, Sheet, Spinner, Toggle } from '../../components/ui';
import { cn } from '../../lib/utils';

const TYPE_LABELS: Record<ProviderType, string> = { OPENAI: 'OpenAI', ANTHROPIC: 'Anthropic', GEMINI: 'Gemini' };

function newId(): string {
  return `prov_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

interface ProvidersSectionProps {
  onTitleChange?: (title: string) => void;
}

export function ProvidersSection({ onTitleChange }: ProvidersSectionProps) {
  const config = useStore((s) => s.config);
  const saveConfig = useStore((s) => s.saveConfig);
  const showToast = useStore((s) => s.showToast);

  const [presets, setPresets] = useState<ProviderPreset[]>([]);
  const [addOpen, setAddOpen] = useState(false);
  const [presetQuery, setPresetQuery] = useState('');
  const [presetsLoading, setPresetsLoading] = useState(false);
  const [draft, setDraft] = useState<ProviderConfig | null>(null);
  const [isNew, setIsNew] = useState(false);

  useEffect(() => {
    onTitleChange?.(draft ? draft.name || 'Provider' : 'AI Vendors');
  }, [draft, onTitleChange]);

  useEffect(() => {
    if (!addOpen || presets.length > 0) return;
    setPresetsLoading(true);
    getJson<ProviderPreset[] | { presets: ProviderPreset[] }>('/api/presets')
      .then((res) => {
        const list = Array.isArray(res) ? res : (res as { presets?: ProviderPreset[] }).presets || [];
        setPresets(list);
      })
      .catch(() => setPresets([]))
      .finally(() => setPresetsLoading(false));
  }, [addOpen, presets.length]);

  const providers = config?.providers ?? [];

  const startPreset = (preset: ProviderPreset | null) => {
    setAddOpen(false);
    setPresetQuery('');
    setIsNew(true);
    setDraft({
      id: newId(),
      name: preset?.name || '',
      type: (preset?.type as ProviderType) || 'OPENAI',
      baseUrl: preset?.baseUrl || '',
      apiKey: '',
      models: preset?.models ? [...preset.models] : [],
      defaultModel: preset?.models?.[0] || '',
      selectedModel: preset?.models?.[0] || '',
      isEnabled: true,
      useFullUrl: false,
      useResponseApi: false,
      anthropicCacheBreakpoints: true,
      openaiChatCacheKey: false,
      multiKeyEnabled: false,
      apiKeys: [],
    });
  };

  const startEdit = (p: ProviderConfig) => {
    setIsNew(false);
    setDraft({ ...p, models: [...p.models], apiKeys: p.apiKeys ? [...p.apiKeys] : [] });
  };

  const saveDraft = async () => {
    if (!draft || !config) return;
    if (!draft.name.trim()) {
      showToast('Vendor name is required.', 'error');
      return;
    }
    if (!draft.baseUrl.trim()) {
      showToast('Base URL is required.', 'error');
      return;
    }
    const cleaned: ProviderConfig = {
      ...draft,
      name: draft.name.trim(),
      baseUrl: draft.baseUrl.trim().replace(/\/+$/, ''),
      apiKey: draft.apiKey.trim(),
      models: Array.from(new Set(draft.models.map((m) => m.trim()).filter(Boolean))),
      defaultModel: draft.defaultModel && draft.models.includes(draft.defaultModel) ? draft.defaultModel : draft.models[0] || '',
      selectedModel: draft.selectedModel && draft.models.includes(draft.selectedModel) ? draft.selectedModel : draft.models[0] || '',
      updatedAt: Date.now(),
      createdAt: draft.createdAt || Date.now(),
    };
    const next: VymeConfig = {
      ...config,
      providers: isNew || !providers.some((p) => p.id === cleaned.id) ? [...providers, cleaned] : providers.map((p) => (p.id === cleaned.id ? cleaned : p)),
    };
    // Set as default if first enabled provider.
    if (!next.defaultProviderId && cleaned.isEnabled) {
      next.defaultProviderId = cleaned.id;
      next.defaultModel = cleaned.defaultModel;
    }
    try {
      await saveConfig(next);
      showToast('Vendor saved');
      setDraft(null);
      setIsNew(false);
    } catch {
      /* toast shown by store */
    }
  };

  const deleteDraft = async () => {
    if (!draft || !config || isNew) return;
    try {
      await saveConfig({ ...config, providers: providers.filter((p) => p.id !== draft.id) });
      showToast('Vendor deleted');
      setDraft(null);
    } catch {
      /* ignore */
    }
  };

  if (draft) {
    return (
      <ProviderEditor
        draft={draft}
        setDraft={setDraft}
        isNew={isNew}
        onBack={() => {
          setDraft(null);
          setIsNew(false);
        }}
        onSave={saveDraft}
        onDelete={deleteDraft}
        presets={presets}
      />
    );
  }

  const enabledCount = providers.filter((p) => p.isEnabled).length;
  const q = presetQuery.trim().toLowerCase();
  const filteredPresets = presets.filter(
    (p) => !q || p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q) || p.type.toLowerCase().includes(q),
  );

  return (
    <>
      <div className="mb-5 mt-7 flex items-end justify-between gap-3">
        <div>
          <h1 className="font-serif-app text-[34px] font-semibold leading-tight text-[var(--vyme-text)]">AI Vendors</h1>
          {providers.length > 0 && (
            <p className="mt-1 font-sans-app text-[13px] text-[var(--vyme-muted)]">
              {providers.length} vendor{providers.length === 1 ? '' : 's'} · {enabledCount} enabled
            </p>
          )}
        </div>
        <button
          type="button"
          aria-label="Add vendor"
          onClick={() => setAddOpen(true)}
          className="mb-1 flex h-10 w-10 items-center justify-center rounded-full text-[var(--vyme-text)] transition hover:bg-white/10"
        >
          <Plus size={24} strokeWidth={1.8} />
        </button>
      </div>

      {providers.length === 0 ? (
        <div className="rounded-[22px] border border-dashed border-[var(--vyme-border)] px-6 py-10 text-center">
          <p className="font-serif-app text-[19px] text-[var(--vyme-text)]">No vendors yet</p>
          <p className="mx-auto mt-1.5 max-w-sm font-sans-app text-[14px] leading-relaxed text-[var(--vyme-muted)]">
            Add an AI vendor to connect a model. You can pick a preset (OpenAI, Anthropic, DeepSeek, Gemini, Kimi, Qwen and more) or configure a custom endpoint.
          </p>
          <button
            type="button"
            onClick={() => setAddOpen(true)}
            className="mt-5 inline-flex items-center gap-2 rounded-full bg-white px-5 py-2.5 font-interface text-[14px] font-medium text-black hover:bg-white/90"
          >
            <Plus size={16} /> Add vendor
          </button>
        </div>
      ) : (
        <div className="space-y-2.5">
          {providers.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => startEdit(p)}
              className="flex w-full items-center gap-3.5 rounded-[22px] bg-[var(--vyme-surface)] p-3.5 text-left transition hover:bg-[#202020]"
            >
              <ProviderIcon id={p.id} name={p.name} type={p.type} size={44} className="rounded-[12px] bg-white/[0.06]" />
              <div className="min-w-0 flex-1">
                <div className="truncate font-sans-app text-[18px] leading-tight text-[var(--vyme-text)]">{p.name || 'Unnamed vendor'}</div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <span className="rounded-full bg-white/[0.07] px-2 py-0.5 font-interface text-[12px] text-[var(--vyme-text-2)]">{TYPE_LABELS[p.type]}</span>
                  <span className="rounded-full bg-white/[0.07] px-2 py-0.5 font-interface text-[12px] text-[var(--vyme-text-2)]">
                    {p.models.length} model{p.models.length === 1 ? '' : 's'}
                  </span>
                  {!p.apiKey && !(p.apiKeys && p.apiKeys.length) && (
                    <span className="rounded-full bg-[#fbbf24]/12 px-2 py-0.5 font-interface text-[12px] text-[#fbbf24]">No API key</span>
                  )}
                </div>
              </div>
              <span
                className={cn(
                  'shrink-0 rounded-full px-2.5 py-1 font-interface text-[12.5px]',
                  p.isEnabled ? 'bg-[#4ade80]/15 text-[#4ade80]' : 'bg-white/[0.07] text-[var(--vyme-muted)]',
                )}
              >
                {p.isEnabled ? 'Enabled' : 'Disabled'}
              </span>
              <ChevronRight size={18} className="shrink-0 text-[var(--vyme-muted)]" />
            </button>
          ))}
        </div>
      )}

      {/* Add vendor sheet */}
      <Sheet open={addOpen} onClose={() => setAddOpen(false)} title="Add AI Vendor">
        <div className="mb-3 flex items-center gap-2 rounded-full bg-white/[0.06] px-3.5 py-2">
          <Search size={16} className="text-[var(--vyme-muted)]" />
          <input
            autoFocus
            value={presetQuery}
            onChange={(e) => setPresetQuery(e.target.value)}
            placeholder="Search vendors"
            className="w-full bg-transparent font-sans-app text-[14px] outline-none placeholder:text-[var(--vyme-subtle)]"
          />
        </div>
        {presetsLoading ? (
          <div className="flex justify-center py-8 text-[var(--vyme-muted)]">
            <Spinner size={20} />
          </div>
        ) : (
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={() => startPreset(null)}
              className="flex w-full items-center gap-3 rounded-[14px] border border-dashed border-[var(--vyme-border)] px-3.5 py-3 text-left transition hover:bg-white/[0.05]"
            >
              <span className="flex h-9 w-9 items-center justify-center rounded-[10px] bg-white/[0.07]">
                <Plus size={18} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block font-interface text-[15px] text-[var(--vyme-text)]">Custom provider</span>
                <span className="block font-sans-app text-[12.5px] text-[var(--vyme-muted)]">OpenAI, Anthropic or Gemini compatible endpoint</span>
              </span>
            </button>
            {filteredPresets.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => startPreset(p)}
                className="flex w-full items-center gap-3 rounded-[14px] px-3 py-2.5 text-left transition hover:bg-white/[0.06]"
              >
                <ProviderIcon id={p.id} name={p.name} type={p.type} size={36} className="rounded-[10px]" />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate font-interface text-[15px] text-[var(--vyme-text)]">{p.name}</span>
                    {p.isRecommended && <span className="rounded-full bg-[#4ade80]/15 px-2 py-0.5 font-interface text-[10.5px] text-[#4ade80]">Recommended</span>}
                  </span>
                  <span className="mt-0.5 block truncate font-mono-app text-[11px] text-[var(--vyme-muted)]">{p.baseUrl}</span>
                </span>
                {p.models && p.models.length > 0 && (
                  <span className="shrink-0 font-interface text-[12px] text-[var(--vyme-muted)]">{p.models.length} models</span>
                )}
              </button>
            ))}
            {filteredPresets.length === 0 && !presetsLoading && (
              <div className="py-6 text-center font-sans-app text-[13px] text-[var(--vyme-muted)]">No matching vendor presets. Use a custom provider.</div>
            )}
          </div>
        )}
      </Sheet>
    </>
  );
}

// ---------------- Editor ----------------

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block font-interface text-[13px] font-medium text-[var(--vyme-text-2)]">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block font-sans-app text-[12.5px] leading-snug text-[var(--vyme-muted)]">{hint}</span>}
    </label>
  );
}

const inputCls =
  'w-full rounded-[12px] border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-2.5 font-sans-app text-[15px] text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)] focus:border-white/30';

function ProviderEditor({
  draft,
  setDraft,
  isNew,
  onBack,
  onSave,
  onDelete,
  presets,
}: {
  draft: ProviderConfig;
  setDraft: (p: ProviderConfig) => void;
  isNew: boolean;
  onBack: () => void;
  onSave: () => Promise<void>;
  onDelete: () => Promise<void>;
  presets: ProviderPreset[];
}) {
  const showToast = useStore((s) => s.showToast);
  const [showKey, setShowKey] = useState(false);
  const [modelInput, setModelInput] = useState('');
  const [fetching, setFetching] = useState(false);
  const [testing, setTesting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, setSaving] = useState(false);
  const modelInputRef = useRef<HTMLInputElement>(null);

  const patch = (p: Partial<ProviderConfig>) => setDraft({ ...draft, ...p });

  const addModel = (raw?: string) => {
    const value = (raw ?? modelInput).trim();
    if (!value) return;
    const models = Array.from(new Set([...draft.models, value]));
    patch({
      models,
      defaultModel: draft.defaultModel || value,
      selectedModel: draft.selectedModel || value,
    });
    setModelInput('');
  };

  const removeModel = (m: string) => {
    const models = draft.models.filter((x) => x !== m);
    patch({
      models,
      defaultModel: draft.defaultModel === m ? models[0] || '' : draft.defaultModel,
      selectedModel: draft.selectedModel === m ? models[0] || '' : draft.selectedModel,
    });
  };

  const fetchModels = async () => {
    if (!draft.baseUrl.trim()) {
      showToast('Enter a Base URL first.', 'error');
      return;
    }
    setFetching(true);
    try {
      const res = await postJson<{ models: string[] }>('/api/providers/fetch-models', {
        type: draft.type,
        baseUrl: draft.baseUrl,
        apiKey: draft.apiKey,
        useFullUrl: draft.useFullUrl,
        customHeaders: draft.customHeaders,
      });
      const fetched = res.models || [];
      if (fetched.length === 0) {
        showToast('The endpoint returned no models. Add model names manually.');
      } else {
        const merged = Array.from(new Set([...fetched, ...draft.models]));
        patch({
          models: merged,
          defaultModel: draft.defaultModel || fetched[0],
          selectedModel: draft.selectedModel || fetched[0],
        });
        showToast(`Fetched ${fetched.length} models`);
      }
    } catch (e) {
      showToast(`Fetch failed: ${(e as Error).message}`, 'error');
    } finally {
      setFetching(false);
    }
  };

  const testConnection = async () => {
    setTesting(true);
    try {
      const res = await postJson<{ ok: boolean; message?: string; error?: string }>('/api/providers/test', {
        type: draft.type,
        baseUrl: draft.baseUrl,
        apiKey: draft.apiKey,
        useFullUrl: draft.useFullUrl,
        customHeaders: draft.customHeaders,
      });
      showToast(res.message || 'Connection OK');
    } catch (e) {
      showToast(`Connection failed: ${(e as Error).message}`, 'error');
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    setSaving(true);
    await onSave();
    setSaving(false);
  };

  const matchingPreset = useMemo(
    () => presets.find((p) => p.id === draft.id || (p.baseUrl && draft.baseUrl && p.baseUrl.replace(/\/+$/, '') === draft.baseUrl.replace(/\/+$/, ''))),
    [presets, draft.id, draft.baseUrl],
  );

  const hasKey = Boolean(draft.apiKey || (draft.apiKeys && draft.apiKeys.length > 0));

  return (
    <div>
      <div className="mb-5 mt-5">
        <div className="flex items-center gap-2.5">
          <ProviderIcon id={draft.id} name={draft.name || matchingPreset?.name} type={draft.type} size={42} className="rounded-[12px]" />
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-serif-app text-[28px] font-semibold leading-tight">{draft.name || (isNew ? 'New Vendor' : 'Vendor')}</h1>
            <div className="font-interface text-[12.5px] text-[var(--vyme-muted)]">{isNew ? 'Not saved yet' : 'Vendor configuration'}</div>
          </div>
        </div>
      </div>

      <div className="space-y-5">
        {/* Enable */}
        <div className="flex items-center justify-between rounded-[16px] bg-[var(--vyme-surface)] px-4 py-3.5">
          <div>
            <div className="font-interface text-[15px] font-medium">Enabled</div>
            <div className="mt-0.5 font-sans-app text-[12.5px] text-[var(--vyme-muted)]">Disabled vendors are hidden from model selection and never called.</div>
          </div>
          <Toggle checked={draft.isEnabled} onChange={(v) => patch({ isEnabled: v })} />
        </div>

        <div className="space-y-4 rounded-[18px] bg-[var(--vyme-surface)] p-4">
          <div className="font-interface text-[12px] font-semibold uppercase tracking-wider text-[var(--vyme-muted)]">Connection</div>
          <Field label="Vendor name">
            <input
              value={draft.name}
              onChange={(e) => patch({ name: e.target.value })}
              placeholder={matchingPreset?.name || 'My provider'}
              className={inputCls}
            />
          </Field>
          <Field label="API type">
            <Segmented
              value={draft.type}
              onChange={(v) => patch({ type: v as ProviderType })}
              options={[
                { value: 'OPENAI', label: 'OpenAI' },
                { value: 'ANTHROPIC', label: 'Anthropic' },
                { value: 'GEMINI', label: 'Gemini' },
              ]}
            />
          </Field>
          <Field
            label="Base URL"
            hint={
              draft.type === 'ANTHROPIC'
                ? 'Anthropic-compatible endpoint, e.g. https://api.anthropic.com'
                : draft.type === 'GEMINI'
                  ? 'Gemini-compatible endpoint, e.g. https://generativelanguage.googleapis.com'
                  : 'OpenAI-compatible endpoint, e.g. https://api.openai.com/v1'
            }
          >
            <input
              value={draft.baseUrl}
              onChange={(e) => patch({ baseUrl: e.target.value })}
              placeholder="https://api.openai.com/v1"
              spellCheck={false}
              className={cn(inputCls, 'font-mono-app text-[13px]')}
            />
          </Field>
          <Field label="API key" hint="Stored only in your local config file (~/.vyme/vyme.json). Never sent anywhere except the vendor endpoint.">
            <div className="relative">
              <input
                type={showKey ? 'text' : 'password'}
                value={draft.apiKey}
                onChange={(e) => patch({ apiKey: e.target.value })}
                placeholder="sk-…"
                spellCheck={false}
                autoComplete="off"
                className={cn(inputCls, 'pr-11 font-mono-app text-[13px]')}
              />
              <button
                type="button"
                aria-label={showKey ? 'Hide API key' : 'Show API key'}
                onClick={() => setShowKey((v) => !v)}
                className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full text-[var(--vyme-muted)] hover:bg-white/10"
              >
                {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </Field>

          <div className="flex flex-wrap gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => void testConnection()}
              disabled={testing || !draft.baseUrl}
              className="inline-flex items-center gap-2 rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-2 font-interface text-[13px] text-[var(--vyme-text)] hover:bg-white/[0.08] disabled:opacity-40"
            >
              {testing ? <Spinner size={14} /> : <Check size={14} />} Test connection
            </button>
            <span className="self-center font-interface text-[12px] text-[var(--vyme-muted)]">
              {hasKey ? 'Key set' : 'No key set — local endpoints may work without one'}
            </span>
          </div>
        </div>

        {/* Models */}
        <div className="space-y-3 rounded-[18px] bg-[var(--vyme-surface)] p-4">
          <div className="flex items-center justify-between">
            <div>
              <div className="font-interface text-[12px] font-semibold uppercase tracking-wider text-[var(--vyme-muted)]">Models</div>
              <div className="mt-0.5 font-sans-app text-[12.5px] text-[var(--vyme-muted)]">{draft.models.length} configured</div>
            </div>
            <button
              type="button"
              onClick={() => void fetchModels()}
              disabled={fetching}
              className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.07] px-3 py-1.5 font-interface text-[12.5px] text-[var(--vyme-text)] hover:bg-white/[0.12] disabled:opacity-50"
            >
              {fetching ? <Spinner size={13} /> : <RefreshCw size={13} />} Fetch models
            </button>
          </div>

          <div className="flex gap-2">
            <input
              ref={modelInputRef}
              value={modelInput}
              onChange={(e) => setModelInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addModel();
                }
              }}
              placeholder="Add a model name, e.g. gpt-4o-mini"
              spellCheck={false}
              className={cn(inputCls, 'flex-1 font-mono-app text-[13px]')}
            />
            <button
              type="button"
              onClick={() => addModel()}
              disabled={!modelInput.trim()}
              className="shrink-0 rounded-[12px] bg-white px-4 font-interface text-[13.5px] font-medium text-black hover:bg-white/90 disabled:opacity-35"
            >
              Add
            </button>
          </div>

          {draft.models.length === 0 ? (
            <div className="rounded-[12px] border border-dashed border-[var(--vyme-border)] px-3 py-4 text-center font-sans-app text-[13px] text-[var(--vyme-muted)]">
              No models yet. Use "Fetch models" or add model names manually.
            </div>
          ) : (
            <div className="overflow-hidden rounded-[12px] border border-[var(--vyme-border)]">
              {draft.models.map((m, i) => (
                <div key={m} className={cn('flex items-center gap-2 px-3 py-2', i > 0 && 'border-t border-[var(--vyme-border)]')}>
                  <span className="min-w-0 flex-1 truncate font-mono-app text-[12.5px] text-[var(--vyme-text)]">{m}</span>
                  {draft.defaultModel === m && (
                    <span className="shrink-0 rounded-full bg-[#4ade80]/15 px-2 py-0.5 font-interface text-[10.5px] text-[#4ade80]">Default</span>
                  )}
                  <button
                    type="button"
                    aria-label={`Remove ${m}`}
                    onClick={() => removeModel(m)}
                    className="shrink-0 rounded-full p-1.5 text-[var(--vyme-muted)] hover:bg-white/10 hover:text-[#f87171]"
                  >
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}

          {draft.models.length > 0 && (
            <Field label="Default model for this vendor">
              <select
                value={draft.defaultModel}
                onChange={(e) => patch({ defaultModel: e.target.value, selectedModel: e.target.value })}
                className={cn(inputCls, 'font-mono-app text-[13px]')}
              >
                {draft.models.map((m) => (
                  <option key={m} value={m} className="bg-[#1a1a1a]">
                    {m}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </div>

        {/* Advanced */}
        <div className="overflow-hidden rounded-[18px] bg-[var(--vyme-surface)]">
          <div className="px-4 pt-3.5 pb-1 font-interface text-[12px] font-semibold uppercase tracking-wider text-[var(--vyme-muted)]">Advanced</div>
          <ToggleRow
            label="Use full URL"
            hint="Base URL is the complete request URL; do not append /chat/completions or /messages."
            checked={draft.useFullUrl}
            onChange={(v) => patch({ useFullUrl: v })}
          />
          {draft.type === 'OPENAI' && (
            <>
              <ToggleRow
                label="Use Responses API"
                hint="Call /responses instead of /chat/completions (for OpenAI reasoning models and compatible endpoints)."
                checked={draft.useResponseApi}
                onChange={(v) => patch({ useResponseApi: v })}
              />
              <ToggleRow
                label="Prompt cache key"
                hint="Send a stable prompt_cache_key for OpenAI-compatible prompt caching."
                checked={Boolean(draft.openaiChatCacheKey)}
                onChange={(v) => patch({ openaiChatCacheKey: v })}
              />
            </>
          )}
          {draft.type === 'ANTHROPIC' && (
            <ToggleRow
              label="Anthropic cache breakpoints"
              hint="Add cache_control breakpoints to system prompt and recent tool results."
              checked={Boolean(draft.anthropicCacheBreakpoints)}
              onChange={(v) => patch({ anthropicCacheBreakpoints: v })}
            />
          )}
        </div>

        {!isNew && (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="flex w-full items-center justify-center gap-2 rounded-[14px] border border-[#f87171]/30 bg-[#f87171]/10 py-3 font-interface text-[14px] text-[#f87171] hover:bg-[#f87171]/18"
          >
            <Trash2 size={15} /> Delete vendor
          </button>
        )}
      </div>

      {/* Sticky save bar */}
      <div className="sticky bottom-0 z-10 -mx-4 mt-6 border-t border-[var(--vyme-border)] bg-[var(--vyme-bg)]/95 px-4 py-3 pb-safe backdrop-blur">
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onBack}
            className="flex-1 rounded-full border border-[var(--vyme-border)] bg-white/[0.04] py-2.5 font-interface text-[14px] text-[var(--vyme-text)] hover:bg-white/[0.08]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving}
            className="flex flex-[2] items-center justify-center gap-2 rounded-full bg-white py-2.5 font-interface text-[14px] font-medium text-black hover:bg-white/90 disabled:opacity-50"
          >
            {saving && <Spinner size={14} />} Save vendor
          </button>
        </div>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        title="Delete vendor"
        message={`Delete "${draft.name}"? Its API key and model list will be removed from your local config.`}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => {
          setConfirmDelete(false);
          void onDelete();
        }}
      />
    </div>
  );
}

function ToggleRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4 border-t border-[var(--vyme-border)] px-4 py-3.5 first:border-t-0">
      <div className="min-w-0">
        <div className="font-interface text-[14.5px] text-[var(--vyme-text)]">{label}</div>
        {hint && <div className="mt-0.5 font-sans-app text-[12.5px] leading-snug text-[var(--vyme-muted)]">{hint}</div>}
      </div>
      <div className="pt-0.5">
        <Toggle checked={checked} onChange={onChange} size="sm" />
      </div>
    </div>
  );
}

// Re-export for the settings shell header
export { ArrowLeft };
