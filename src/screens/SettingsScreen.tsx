import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Book,
  BookOpen,
  Box,
  Cloud,
  Cpu,
  Download,
  FileText,
  Github,
  Info,
  Lock,
  MessageSquare,
  Moon,
  PieChart,
  RefreshCw,
  Save,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Terminal as TerminalIcon,
  Upload,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import type { HelperModelRef, TokenUsage, VymeConfig, VymeSettings } from '@shared/types';
import { useStore } from '../store';
import { getJson, putJson, deleteJson } from '../lib/api';
import { BackButton, ConfirmDialog, Segmented, Sheet, Spinner, Toggle } from '../components/ui';
import { ProvidersSection } from './settings/ProvidersSection';
import { SkillsScreen } from './SkillsScreen';
import { SubAgentsSection } from './settings/SubAgentsSection';
import { McpSection } from './settings/McpSection';
import { GitHubSection } from './settings/GitHubSection';
import { CommandGuardSection } from './settings/CommandGuardSection';
import { ServersScreen } from './ServersScreen';
import { StorageSection } from './settings/StorageSection';
import { useServers } from '../lib/servers';
import { goBackOr, navDepthValue } from '../lib/router';
import { readCache, writeCache } from '../lib/cache';
import {
  THEME_MODE_LABELS,
  THEME_PRESETS,
  TERMINAL_THEMES,
  applyTheme,
  presetLabel,
  terminalThemeLabel,
} from '../lib/themes';
import { cn, formatTokenCount } from '../lib/utils';

interface PromptFragment {
  name: string;
  title: string;
  source: 'builtin' | 'custom';
  overridden: boolean;
  content: string;
}

interface ToolParam {
  name: string;
  type?: string;
  required?: boolean;
  description?: string;
}

interface ToolCatalogItem {
  name: string;
  title?: string;
  description?: string;
  category?: string;
  permission?: string;
  parameters?: ToolParam[];
  available: boolean;
}

interface MenuItemDef {
  id: string;
  label: string;
  icon: React.ReactNode;
  trailing?: string;
}

interface SettingsScreenProps {}

export function SettingsScreen(_props: SettingsScreenProps) {
  const open = useStore((s) => s.settingsOpen);
  const section = useStore((s) => s.settingsSection);
  const openSettings = useStore((s) => s.openSettings);
  const closeSettings = useStore((s) => s.closeSettings);
  const config = useStore((s) => s.config);
  const saveConfig = useStore((s) => s.saveConfig);
  const showToast = useStore((s) => s.showToast);
  const health = useStore((s) => s.health);
  const { active: activeServer } = useServers();

  const [providerTitle, setProviderTitle] = useState('AI Vendors');
  const scrollRef = useRef<HTMLDivElement>(null);
  // Keep the screen mounted briefly after closing so the exit animation can play.
  const [rendered, setRendered] = useState(open);
  useEffect(() => {
    if (open) {
      setRendered(true);
      return;
    }
    if (!rendered) return;
    const timer = window.setTimeout(() => setRendered(false), 240);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Keep the scroll position of each Settings page, so Back does not jump to the top.
  // Save right before a page switch: after the switch the list is clamped back to 0.
  const scrollPositions = useRef<Record<string, number>>({});
  const saveScroll = () => {
    const el = scrollRef.current;
    if (el) scrollPositions.current[section] = el.scrollTop;
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const saved = scrollPositions.current[section] ?? 0;
    const frame = requestAnimationFrame(() => {
      el.scrollTop = saved;
    });
    return () => cancelAnimationFrame(frame);
  }, [section]);

  if (!open && !rendered) return null;

  const settings = config?.settings;
  const commitSettings = async (patch: Partial<VymeSettings>) => {
    if (!config) return;
    try {
      await saveConfig({ ...config, settings: { ...config.settings, ...patch } });
    } catch {
      /* toast in store */
    }
  };

  const isMenu = section === 'menu';
  // Native-like back: return to the last screen (sub-page -> Settings list -> previous screen).
  const back = () => {
    saveScroll();
    if (!isMenu) {
      goBackOr(() => openSettings('menu'));
      return;
    }
    if (navDepthValue() > 0) {
      window.history.back();
      return;
    }
    closeSettings();
  };

  const groups: MenuItemDef[][] = [
    [
      {
        id: 'servers',
        label: 'Servers',
        icon: <Server size={21} strokeWidth={1.7} />,
        trailing: activeServer?.name || 'Not connected',
      },
      { id: 'preferences', label: 'Preferences', icon: <SlidersHorizontal size={21} strokeWidth={1.7} /> },
      {
        id: 'appearance',
        label: 'Appearance',
        icon: <Moon size={21} strokeWidth={1.7} />,
        trailing: `${THEME_MODE_LABELS[settings?.theme || 'auto']} · ${presetLabel(settings?.themePreset)}`,
      },
      {
        id: 'terminal',
        label: 'Terminal Settings',
        icon: <TerminalIcon size={21} strokeWidth={1.7} />,
        trailing: terminalThemeLabel(settings?.terminalTheme),
      },
    ],
    [
      { id: 'providers', label: 'AI Vendors', icon: <Cloud size={21} strokeWidth={1.7} /> },
      { id: 'defaultModels', label: 'Default Models', icon: <Cpu size={21} strokeWidth={1.7} /> },
      { id: 'mcp', label: 'MCP Servers', icon: <Box size={21} strokeWidth={1.7} /> },
      { id: 'skills', label: 'Skills', icon: <Book size={21} strokeWidth={1.7} /> },
      { id: 'subagents', label: 'Subagents', icon: <Users size={21} strokeWidth={1.7} /> },
      { id: 'prompts', label: 'Prompts', icon: <MessageSquare size={21} strokeWidth={1.7} /> },
      { id: 'tools', label: 'Available Tools', icon: <Wrench size={21} strokeWidth={1.7} /> },
    ],
    [
      { id: 'commandGuard', label: 'Command Guard', icon: <ShieldCheck size={21} strokeWidth={1.7} /> },
      { id: 'permissions', label: 'Permissions', icon: <Lock size={21} strokeWidth={1.7} /> },
      { id: 'github', label: 'GitHub', icon: <Github size={21} strokeWidth={1.7} /> },
    ],
    [
      { id: 'tokenStats', label: 'Token statistics', icon: <BarChart3 size={21} strokeWidth={1.7} /> },
      { id: 'storage', label: 'Storage', icon: <PieChart size={21} strokeWidth={1.7} /> },
      { id: 'backup', label: 'Backup', icon: <Save size={21} strokeWidth={1.7} /> },
      { id: 'userGuide', label: 'User guide', icon: <BookOpen size={21} strokeWidth={1.7} /> },
      { id: 'about', label: 'About', icon: <Info size={21} strokeWidth={1.7} /> },
    ],
  ];

  return (
    <div
      ref={scrollRef}
      className={cn(
        'settings-screen absolute inset-0 z-40 overflow-y-auto overscroll-contain bg-[var(--vyme-bg)]',
        !open && 'settings-screen-closing pointer-events-none',
      )}
      aria-hidden={!open}
    >
      <div className="mx-auto min-h-full w-full max-w-[680px] px-4 pt-3 pb-16">
        {/* Top bar */}
        <div className="flex items-center gap-1">
          <BackButton onClick={back} />
          {isMenu && <h1 className="font-serif-app text-[29px] font-semibold leading-none tracking-tight">Settings</h1>}
        </div>

        <div key={section} className="settings-page">
        {isMenu && (
          <div className="mt-7 space-y-5">
            {groups.map((group, gi) => (
              <div key={gi} className="space-y-[3px]">
                {group.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      saveScroll();
                      openSettings(item.id);
                    }}
                    className="settings-item flex h-[56px] w-full items-center gap-4 rounded-[16px] bg-[var(--vyme-surface)] px-4 text-left hover:bg-[var(--vyme-surface-2)]"
                  >
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center text-[var(--vyme-text)]">{item.icon}</span>
                    <span className="min-w-0 flex-1 truncate font-sans-app text-[17px] text-[var(--vyme-text)]">{item.label}</span>
                    {item.trailing && <span className="shrink-0 font-sans-app text-[14px] text-[var(--vyme-muted)]">{item.trailing}</span>}
                  </button>
                ))}
              </div>
            ))}
          </div>
        )}

        {section === 'servers' && <ServersScreen />}

        {section === 'providers' && <ProvidersSection onTitleChange={setProviderTitle} />}

        {section === 'preferences' && settings && (
          <PreferencesSection settings={settings} onCommit={commitSettings} />
        )}

        {section === 'appearance' && settings && config && (
          <AppearanceSection
            settings={settings}
            onCommit={commitSettings}
          />
        )}

        {section === 'terminal' && settings && (
          <TerminalSection settings={settings} onCommit={commitSettings} />
        )}

        {section === 'defaultModels' && config && (
          <DefaultModelsSection config={config} />
        )}

        {section === 'mcp' && <McpSection />}

        {section === 'skills' && (
          <SkillsScreen
            onBack={() => {
              saveScroll();
              goBackOr(() => openSettings('menu'));
            }}
          />
        )}

        {section === 'subagents' && <SubAgentsSection />}

        {section === 'prompts' && <PromptsSection />}

        {section === 'tools' && <ToolsSection />}

        {section === 'github' && config && <GitHubSection config={config} />}

        {section === 'commandGuard' && config && <CommandGuardSection config={config} />}

        {section === 'permissions' && config && (
          <PermissionsSection config={config} />
        )}

        {section === 'tokenStats' && <TokenStatsSection />}

        {section === 'storage' && <StorageSection />}

        {section === 'backup' && config && <BackupSection config={config} />}

        {section === 'userGuide' && <UserGuideSection />}

        {section === 'about' && <AboutSection />}

        {section === 'permissions' && !config && <LoadingBlock />}
        {section === 'commandGuard' && !config && <LoadingBlock />}

        {section === 'providers' && !config && <LoadingBlock />}
        </div>
      </div>
    </div>
  );
}

// ---------------- shared bits ----------------

function SectionTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="mb-6 mt-6">
      <h1 className="font-serif-app text-[32px] font-semibold leading-tight text-[var(--vyme-text)]">{title}</h1>
      {subtitle && <p className="mt-1.5 font-sans-app text-[13.5px] leading-relaxed text-[var(--vyme-muted)]">{subtitle}</p>}
    </div>
  );
}

function Card({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={cn('overflow-hidden rounded-[18px] bg-[var(--vyme-surface)]', className)}>{children}</div>;
}

function LoadingBlock() {
  return (
    <div className="flex justify-center py-10 text-[var(--vyme-muted)]">
      <Spinner size={20} />
    </div>
  );
}

const inputCls =
  'w-full rounded-[12px] border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-2.5 font-sans-app text-[15px] text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)] focus:border-white/30';

function Row({
  title,
  description,
  children,
  border = true,
}: {
  title: string;
  description?: string;
  children?: React.ReactNode;
  border?: boolean;
}) {
  return (
    <div className={cn('flex items-start justify-between gap-4 px-4 py-3.5', border && 'border-t border-[var(--vyme-border)]')}>
      <div className="min-w-0 flex-1">
        <div className="font-interface text-[14.5px] text-[var(--vyme-text)]">{title}</div>
        {description && <div className="mt-0.5 font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">{description}</div>}
      </div>
      {children && <div className="shrink-0 pt-0.5">{children}</div>}
    </div>
  );
}

function NumberField({
  value,
  onCommit,
  min,
  max,
  step = 1,
  suffix,
}: {
  value: number;
  onCommit: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    let n = Number(text);
    if (!Number.isFinite(n)) n = value;
    if (min != null) n = Math.max(min, n);
    if (max != null) n = Math.min(max, n);
    n = Math.round(n / step) * step;
    setText(String(n));
    if (n !== value) onCommit(n);
  };
  return (
    <div className="flex items-center gap-1.5">
      <input
        type="number"
        inputMode="numeric"
        value={text}
        min={min}
        max={max}
        step={step}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        }}
        className="w-[86px] rounded-[10px] border border-[var(--vyme-border)] bg-white/[0.04] px-2.5 py-1.5 text-right font-mono-app text-[13px] text-[var(--vyme-text)] outline-none focus:border-white/30"
      />
      {suffix && <span className="font-interface text-[12.5px] text-[var(--vyme-muted)]">{suffix}</span>}
    </div>
  );
}

function RangeField({
  value,
  onCommit,
  min,
  max,
  step = 1,
  suffix,
}: {
  value: number;
  onCommit: (v: number) => void;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
}) {
  const [local, setLocal] = useState(value);
  useEffect(() => setLocal(value), [value]);
  return (
    <div className="flex items-center gap-3">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={local}
        onChange={(e) => setLocal(Number(e.target.value))}
        onPointerUp={() => local !== value && onCommit(local)}
        onTouchEnd={() => local !== value && onCommit(local)}
        onKeyUp={() => local !== value && onCommit(local)}
        className="h-1.5 w-[170px] cursor-pointer"
      />
      <span className="w-10 text-right font-mono-app text-[13px] text-[var(--vyme-text-2)]">
        {local}
        {suffix || ''}
      </span>
    </div>
  );
}

// ---------------- Preferences ----------------

function PreferencesSection({ settings, onCommit }: { settings: VymeSettings; onCommit: (p: Partial<VymeSettings>) => Promise<void> }) {
  return (
    <div>
      <SectionTitle title="Preferences" subtitle="Global behavior of the agent and chat composer." />
      <div className="space-y-4">
        <Card>
          <Row title="Enter to send" description={settings.enterToSend ? 'Enter sends the message, Shift+Enter adds a new line.' : 'Enter adds a new line, Ctrl/Cmd+Enter sends.'}>
            <Toggle checked={settings.enterToSend} onChange={(v) => void onCommit({ enterToSend: v })} size="sm" />
          </Row>
          <Row title="Show reasoning" description="Show model thinking traces as a collapsible row in the chat.">
            <Toggle checked={settings.showReasoning} onChange={(v) => void onCommit({ showReasoning: v })} size="sm" />
          </Row>
          <Row title="Context ring" description="Draw a ring around the send button. It fills as the context window is used and turns amber, then red, at the auto-compaction point.">
            <Toggle checked={settings.showContextRing !== false} onChange={(v) => void onCommit({ showContextRing: v })} size="sm" />
          </Row>
          <Row title="Task bar position" description="Where the live task list (todo bar) is shown.">
            <div className="w-[230px] max-w-[52vw]">
              <Segmented
                value={settings.todoDisplayPosition}
                onChange={(v) => void onCommit({ todoDisplayPosition: v as VymeSettings['todoDisplayPosition'] })}
                options={[
                  { value: 'below_title', label: 'Top' },
                  { value: 'above_input', label: 'Bottom' },
                  { value: 'off', label: 'Off' },
                ]}
              />
            </div>
          </Row>
        </Card>

        <Card>
          <Row title="Compaction threshold" description="Compact the session automatically when estimated context usage passes this share of the window. The context ring turns red at this point.">
            <RangeField value={settings.compactionThreshold} min={10} max={95} suffix="%" onCommit={(v) => void onCommit({ compactionThreshold: v })} />
          </Row>
          <Row title="Context window override" description="0 = automatic from model name. Set a value (tokens) to override context budget and compaction math.">
            <NumberField value={settings.contextWindowOverride || 0} min={0} max={4000000} step={1000} onCommit={(v) => void onCommit({ contextWindowOverride: v })} />
          </Row>
        </Card>

        <Card>
          <Row title="Max network retries" description="How many times to retry a failed model request (rate limits, 5xx, network drops).">
            <NumberField value={settings.maxNetworkRetries} min={0} max={10} onCommit={(v) => void onCommit({ maxNetworkRetries: v })} />
          </Row>
          <Row title="First byte timeout" description="Give up on a request if the provider sends nothing for this long.">
            <NumberField value={settings.firstByteTimeoutSec} min={5} max={600} suffix="s" onCommit={(v) => void onCommit({ firstByteTimeoutSec: v })} />
          </Row>
          <Row title="Stream idle timeout" description="Abort the stream if no new data arrives for this long. 0 turns it off.">
            <NumberField value={settings.streamIdleTimeoutSec} min={0} max={600} suffix="s" onCommit={(v) => void onCommit({ streamIdleTimeoutSec: v })} />
          </Row>
        </Card>
      </div>
    </div>
  );
}

// ---------------- Appearance ----------------

function AppearanceSection({
  settings,
  onCommit,
}: {
  settings: VymeSettings;
  onCommit: (p: Partial<VymeSettings>) => Promise<void>;
}) {
  return (
    <div>
      <SectionTitle title="Appearance" subtitle="Theme mode and color preset for the whole app." />
      <div className="space-y-5">
        <Card>
          <div className="px-4 py-3.5">
            <div className="mb-2.5 font-interface text-[14.5px]">Theme mode</div>
            <Segmented
              value={settings.theme}
              onChange={(v) => {
                const mode = v as VymeSettings['theme'];
                applyTheme({ theme: mode, themePreset: settings.themePreset });
                void onCommit({ theme: mode });
              }}
              options={[
                { value: 'auto', label: 'Auto' },
                { value: 'dark', label: 'Dark' },
                { value: 'light', label: 'Light' },
              ]}
            />
            <div className="mt-2 font-sans-app text-[12.5px] text-[var(--vyme-muted)]">Auto follows your system light/dark setting.</div>
          </div>
        </Card>

        <div>
          <div className="mb-3 px-1 font-interface text-[12px] font-semibold uppercase tracking-wider text-[var(--vyme-muted)]">Color preset</div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {THEME_PRESETS.map((preset) => {
              const active = settings.themePreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => {
                    applyTheme({ theme: settings.theme, themePreset: preset.id });
                    void onCommit({ themePreset: preset.id });
                  }}
                  className={cn(
                    'overflow-hidden rounded-[16px] border bg-[var(--vyme-surface)] p-3 text-left transition',
                    active ? 'border-white/60 ring-1 ring-white/25' : 'border-[var(--vyme-border)] hover:border-white/25',
                  )}
                >
                  <div className="flex h-12 overflow-hidden rounded-[10px]">
                    {preset.swatches.map((c) => (
                      <div key={c} className="flex-1" style={{ background: c }} />
                    ))}
                  </div>
                  <div className="mt-2.5 flex items-center justify-between">
                    <span className="font-interface text-[14px] text-[var(--vyme-text)]">{preset.label}</span>
                    {active && <span className="h-2 w-2 rounded-full bg-[#4ade80]" />}
                  </div>
                </button>
              );
            })}
          </div>
          <div className="mt-3 px-1 font-sans-app text-[12.5px] text-[var(--vyme-muted)]">Light mode uses a warm off-white surface on top of the selected preset.</div>
        </div>
      </div>
    </div>
  );
}

// ---------------- Terminal ----------------

function TerminalSection({ settings, onCommit }: { settings: VymeSettings; onCommit: (p: Partial<VymeSettings>) => Promise<void> }) {
  return (
    <div>
      <SectionTitle title="Terminal Settings" subtitle="Appearance and behavior of the integrated Terminal screen." />
      <Card>
        <div className="px-4 py-3.5">
          <div className="mb-1.5 font-interface text-[14.5px]">Terminal theme</div>
          <select
            value={settings.terminalTheme || 'termius_dark'}
            onChange={(e) => void onCommit({ terminalTheme: e.target.value })}
            className={cn(inputCls)}
          >
            {Object.entries(TERMINAL_THEMES).map(([id, theme]) => (
              <option key={id} value={id} className="bg-[#1a1a1a]">
                {theme.label}
              </option>
            ))}
          </select>
          <div className="mt-2 font-sans-app text-[12.5px] text-[var(--vyme-muted)]">Applies to new and open terminal tabs.</div>
        </div>
      </Card>
    </div>
  );
}

// ---------------- Default Models ----------------

function DefaultModelsSection({ config }: { config: VymeConfig }) {
  const saveConfig = useStore((s) => s.saveConfig);
  const showToast = useStore((s) => s.showToast);
  const providers = config.providers.filter((p) => p.isEnabled && p.models.length > 0);
  const defaultProvider = providers.find((p) => p.id === config.defaultProviderId) || providers[0];

  const update = async (next: VymeConfig) => {
    try {
      await saveConfig(next);
      showToast('Default models saved');
    } catch {
      /* ignore */
    }
  };

  const helperDefs: { key: 'compaction' | 'title' | 'vision' | 'reviewer' | 'image'; label: string; description: string }[] = [
    { key: 'compaction', label: 'Compaction model', description: 'Summarizes old context when the session gets long. Falls back to the main model.' },
    { key: 'title', label: 'Title & prompts model', description: 'Generates chat titles and refines system prompts. Falls back to the main model.' },
    { key: 'vision', label: 'Vision model', description: 'Analyzes images for the viewImage tool. Falls back to the main model.' },
    { key: 'reviewer', label: 'AI reviewer model', description: 'Optional safety review for high-risk commands before permission prompts.' },
    { key: 'image', label: 'Image generation model', description: 'Used by the generateImage tool (for example gpt-image-1 or a Gemini image model). No fallback: set it to enable image generation.' },
  ];

  return (
    <div>
      <SectionTitle title="Default Models" subtitle="Used for new chats. Each chat can still override its model from the composer menu." />
      {providers.length === 0 ? (
        <div className="rounded-[18px] border border-dashed border-[var(--vyme-border)] px-5 py-8 text-center font-sans-app text-[14px] text-[var(--vyme-muted)]">
          No enabled vendor with models yet. Add one under AI Vendors first.
        </div>
      ) : (
        <div className="space-y-4">
          <Card>
            <div className="space-y-3 p-4">
              <div className="font-interface text-[12px] font-semibold uppercase tracking-wider text-[var(--vyme-muted)]">Main model</div>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1.5 block font-interface text-[12.5px] text-[var(--vyme-text-2)]">Vendor</span>
                  <select
                    value={defaultProvider?.id || ''}
                    onChange={(e) => {
                      const p = providers.find((x) => x.id === e.target.value);
                      if (!p) return;
                      void update({ ...config, defaultProviderId: p.id, defaultModel: p.selectedModel || p.defaultModel || p.models[0] });
                    }}
                    className={inputCls}
                  >
                    {providers.map((p) => (
                      <option key={p.id} value={p.id} className="bg-[#1a1a1a]">
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1.5 block font-interface text-[12.5px] text-[var(--vyme-text-2)]">Model</span>
                  <select
                    value={config.defaultModel || defaultProvider.models[0]}
                    onChange={(e) => void update({ ...config, defaultProviderId: defaultProvider.id, defaultModel: e.target.value })}
                    className={cn(inputCls, 'font-mono-app text-[13px]')}
                  >
                    {defaultProvider.models.map((m) => (
                      <option key={m} value={m} className="bg-[#1a1a1a]">
                        {m}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </div>
          </Card>

          <Card>
            <div className="px-4 pb-1 pt-3.5 font-interface text-[12px] font-semibold uppercase tracking-wider text-[var(--vyme-muted)]">Helper models</div>
            {helperDefs.map((h) => {
              const current: HelperModelRef | undefined = config.helperModels?.[h.key];
              const value = current ? `${current.providerId}::${current.model}` : '';
              return (
                <Row key={h.key} title={h.label} description={h.description}>
                  <select
                    value={value}
                    onChange={(e) => {
                      const v = e.target.value;
                      let ref: HelperModelRef | undefined;
                      if (v) {
                        const idx = v.indexOf('::');
                        ref = { providerId: v.slice(0, idx), model: v.slice(idx + 2) };
                      }
                      void update({ ...config, helperModels: { ...config.helperModels, [h.key]: ref } });
                    }}
                    className="w-[200px] max-w-[48vw] rounded-[10px] border border-[var(--vyme-border)] bg-white/[0.04] px-2.5 py-1.5 font-mono-app text-[12px] text-[var(--vyme-text)] outline-none focus:border-white/30"
                  >
                    <option value="" className="bg-[#1a1a1a]">
                      Same as main model
                    </option>
                    {providers.flatMap((p) =>
                      p.models.map((m) => (
                        <option key={`${p.id}::${m}`} value={`${p.id}::${m}`} className="bg-[#1a1a1a]">
                          {p.name} · {m}
                        </option>
                      )),
                    )}
                  </select>
                </Row>
              );
            })}
          </Card>
        </div>
      )}
    </div>
  );
}

// ---------------- Prompts ----------------

function PromptsSection() {
  const showToast = useStore((s) => s.showToast);
  const [list, setList] = useState<PromptFragment[]>(() => readCache<PromptFragment[]>('prompts') || []);
  const [loading, setLoading] = useState(() => !readCache<PromptFragment[]>('prompts'));
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [saving, setSaving] = useState(false);

  const load = async (keepSelection?: string | null) => {
    setLoading(true);
    try {
      const res = await getJson<PromptFragment[]>('/api/prompts');
      const listRes = Array.isArray(res) ? res : [];
      setList(listRes);
      writeCache('prompts', listRes);
      const pick = keepSelection && listRes.some((f) => f.name === keepSelection) ? keepSelection : null;
      if (pick) {
        const f = listRes.find((x) => x.name === pick)!;
        setSelected(pick);
        setContent(f.content);
      }
    } catch (e) {
      showToast(`Could not load prompts: ${(e as Error).message}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const selectedFragment = selected ? list.find((f) => f.name === selected) : null;

  const pick = (f: PromptFragment) => {
    setSelected(f.name);
    setContent(f.content);
  };

  const save = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      await putJson(`/api/prompts/${encodeURIComponent(selected)}`, { content });
      showToast('Prompt saved');
      await load(selected);
    } catch (e) {
      showToast(`Save failed: ${(e as Error).message}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const reset = async () => {
    if (!selected) return;
    setSaving(true);
    try {
      await deleteJson(`/api/prompts/${encodeURIComponent(selected)}`);
      showToast('Reset to built-in prompt');
      await load(selected);
    } catch (e) {
      showToast(`Reset failed: ${(e as Error).message}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <SectionTitle
        title="Prompts"
        subtitle="System prompt fragments. Edits are saved as custom overrides under ~/.vyme/prompts.custom and take effect on the next message."
      />
      {loading && list.length === 0 ? (
        <LoadingBlock />
      ) : selected ? (
        <div>
          <div className="mb-3 flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setSelected(null);
                void load();
              }}
              className="flex items-center gap-1.5 rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-2 font-interface text-[13px] text-[var(--vyme-text)] hover:bg-white/[0.08]"
            >
              ← All prompts
            </button>
            <span className="min-w-0 flex-1 truncate font-mono-app text-[12.5px] text-[var(--vyme-muted)]">{selected}</span>
            {selectedFragment?.overridden && (
              <span className="rounded-full bg-[#6aabf1]/15 px-2.5 py-1 font-interface text-[11px] text-[#6aabf1]">Customized</span>
            )}
          </div>
          <textarea
            value={content}
            onChange={(e) => setContent(e.target.value)}
            spellCheck={false}
            className="h-[52vh] w-full resize-y rounded-[16px] border border-[var(--vyme-border)] bg-[#121212] p-4 font-mono-app text-[12.5px] leading-relaxed text-[var(--vyme-text)] outline-none focus:border-white/30"
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-full bg-white px-4 py-2 font-interface text-[13.5px] font-medium text-black hover:bg-white/90 disabled:opacity-50"
            >
              {saving ? <Spinner size={13} /> : <Save size={14} />} Save override
            </button>
            {selectedFragment?.overridden && (
              <button
                type="button"
                onClick={() => void reset()}
                disabled={saving}
                className="inline-flex items-center gap-2 rounded-full border border-[var(--vyme-border)] bg-white/[0.04] px-4 py-2 font-interface text-[13.5px] text-[var(--vyme-text)] hover:bg-white/[0.08] disabled:opacity-50"
              >
                <RefreshCw size={14} /> Reset to built-in
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          {list.map((f) => (
            <button
              key={f.name}
              type="button"
              onClick={() => pick(f)}
              className="flex w-full items-center gap-3 rounded-[14px] bg-[var(--vyme-surface)] px-4 py-3 text-left transition hover:bg-[var(--vyme-surface-2)]"
            >
              <FileText size={17} className="shrink-0 text-[var(--vyme-muted)]" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-interface text-[14.5px] text-[var(--vyme-text)]">{f.name}</span>
                <span className="mt-0.5 block truncate font-sans-app text-[12px] text-[var(--vyme-muted)]">
                  {f.content.replace(/\s+/g, ' ').slice(0, 110)}
                </span>
              </span>
              {f.overridden ? (
                <span className="shrink-0 rounded-full bg-[#6aabf1]/15 px-2.5 py-1 font-interface text-[11px] text-[#6aabf1]">Customized</span>
              ) : (
                <span className="shrink-0 rounded-full bg-white/[0.07] px-2.5 py-1 font-interface text-[11px] text-[var(--vyme-muted)]">Built-in</span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------- Tools ----------------

function ToolsSection() {
  const [items, setItems] = useState<ToolCatalogItem[]>(() => readCache<ToolCatalogItem[]>('tools') || []);
  const [loading, setLoading] = useState(() => !readCache<ToolCatalogItem[]>('tools'));
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('all');
  const [selected, setSelected] = useState<ToolCatalogItem | null>(null);

  useEffect(() => {
    getJson<ToolCatalogItem[]>('/api/tools')
      .then((res) => {
        const list = Array.isArray(res) ? res : [];
        setItems(list);
        writeCache('tools', list);
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, []);

  const categories = useMemo(() => {
    const seen: string[] = [];
    for (const tool of items) {
      const value = tool.category || 'other';
      if (!seen.includes(value)) seen.push(value);
    }
    return ['all', ...seen];
  }, [items]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((t) => {
      if (category !== 'all' && (t.category || 'other') !== category) return false;
      if (!q) return true;
      return (
        t.name.toLowerCase().includes(q) ||
        (t.title || '').toLowerCase().includes(q) ||
        (t.description || '').toLowerCase().includes(q) ||
        (t.parameters || []).some((p) => p.name.toLowerCase().includes(q))
      );
    });
  }, [items, query, category]);

  const availableCount = items.filter((t) => t.available).length;
  const groups = useMemo(() => {
    const map = new Map<string, ToolCatalogItem[]>();
    for (const tool of filtered) {
      const key = tool.category || 'other';
      const list = map.get(key) || [];
      list.push(tool);
      map.set(key, list);
    }
    return [...map.entries()];
  }, [filtered]);

  return (
    <div>
      <SectionTitle title="Available Tools" subtitle={`${availableCount} of ${items.length} catalog tools are active. Tap a tool to see its parameters.`} />
      {loading ? (
        <LoadingBlock />
      ) : error ? (
        <div className="rounded-[18px] bg-[var(--vyme-surface)] px-5 py-6 text-center">
          <div className="font-interface text-[15px] text-[var(--vyme-text)]">Could not load the tool catalog</div>
          <p className="mt-1 font-sans-app text-[13px] text-[var(--vyme-muted)]">{error}</p>
        </div>
      ) : (
        <>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search tools" className={cn(inputCls, 'mb-3')} />
          <div className="mb-3 flex flex-wrap gap-1.5">
            {categories.map((value) => (
              <button
                key={value}
                type="button"
                onClick={() => setCategory(value)}
                className={cn(
                  'rounded-full px-3 py-1.5 font-interface text-[12.5px] capitalize transition-colors',
                  category === value
                    ? 'bg-[var(--vyme-text)] font-medium text-[var(--vyme-bg)]'
                    : 'bg-white/[0.06] text-[var(--vyme-muted)] hover:text-[var(--vyme-text)]',
                )}
              >
                {value === 'all' ? `All (${items.length})` : `${value} (${items.filter((t) => (t.category || 'other') === value).length})`}
              </button>
            ))}
          </div>

          <div className="space-y-5">
            {groups.map(([groupName, list]) => (
              <div key={groupName}>
                <div className="mb-2 px-1 font-interface text-[12px] font-semibold uppercase tracking-wider text-[var(--vyme-muted)]">{groupName}</div>
                <div className="space-y-[3px]">
                  {list.map((t) => (
                    <button
                      key={t.name}
                      type="button"
                      onClick={() => setSelected(t)}
                      className={cn(
                        'settings-item flex w-full items-center gap-3 rounded-[16px] bg-[var(--vyme-surface)] px-4 py-3 text-left transition hover:bg-[var(--vyme-surface-2)]',
                        !t.available && 'opacity-55',
                      )}
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-white/[0.07] text-[var(--vyme-text-2)]">
                        <Wrench size={17} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-2">
                          <span className="truncate font-mono-app text-[13px] text-[var(--vyme-text)]">{t.name}</span>
                          {t.permission && (
                            <span className="shrink-0 rounded-full bg-white/[0.07] px-2 py-0.5 font-interface text-[10.5px] text-[var(--vyme-muted)]">{t.permission}</span>
                          )}
                        </span>
                        <span className="mt-0.5 block truncate font-sans-app text-[12.5px] text-[var(--vyme-muted)]">{t.title || t.description}</span>
                      </span>
                      {t.available ? (
                        <span className="shrink-0 rounded-full bg-[#4ade80]/15 px-2.5 py-0.5 font-interface text-[11px] text-[#4ade80]">Available</span>
                      ) : (
                        <span className="shrink-0 rounded-full bg-white/[0.07] px-2.5 py-0.5 font-interface text-[11px] text-[var(--vyme-muted)]">Off</span>
                      )}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            {filtered.length === 0 && <div className="py-8 text-center font-sans-app text-[13px] text-[var(--vyme-muted)]">No tools match.</div>}
          </div>
        </>
      )}

      <Sheet open={Boolean(selected)} onClose={() => setSelected(null)} title={selected ? selected.title || selected.name : undefined}>
        {selected && (
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono-app text-[13.5px] text-[var(--vyme-text)]">{selected.name}</span>
              {selected.category && (
                <span className="rounded-full bg-white/[0.07] px-2 py-0.5 font-interface text-[11px] text-[var(--vyme-text-2)]">{selected.category}</span>
              )}
              {selected.permission && (
                <span className="rounded-full bg-white/[0.07] px-2 py-0.5 font-interface text-[11px] text-[var(--vyme-muted)]">Asks first: {selected.permission}</span>
              )}
              <span className="flex-1" />
              {selected.available ? (
                <span className="rounded-full bg-[#4ade80]/15 px-2.5 py-0.5 font-interface text-[11px] text-[#4ade80]">Available</span>
              ) : (
                <span className="rounded-full bg-white/[0.07] px-2.5 py-0.5 font-interface text-[11px] text-[var(--vyme-muted)]">Not in web v1</span>
              )}
            </div>
            {selected.description && (
              <p className="mt-3 font-sans-app text-[13.5px] leading-relaxed text-[var(--vyme-text-2)]">{selected.description}</p>
            )}

            <div className="mt-4">
              <div className="mb-2 font-interface text-[12px] font-semibold uppercase tracking-wider text-[var(--vyme-muted)]">
                Parameters{(selected.parameters || []).length > 0 ? ` (${(selected.parameters || []).length})` : ''}
              </div>
              {(selected.parameters || []).length === 0 ? (
                <div className="rounded-[14px] border border-dashed border-[var(--vyme-border)] px-4 py-3 font-sans-app text-[13px] text-[var(--vyme-muted)]">
                  This tool takes no parameters.
                </div>
              ) : (
                <div className="space-y-1.5">
                  {(selected.parameters || []).map((param) => (
                    <div key={param.name} className="rounded-[14px] bg-white/[0.04] px-3.5 py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono-app text-[12.5px] text-[var(--vyme-text)]">{param.name}</span>
                        <span className="rounded-full bg-white/[0.07] px-2 py-0.5 font-interface text-[10.5px] text-[var(--vyme-muted)]">{param.type || 'any'}</span>
                        {param.required ? (
                          <span className="rounded-full bg-[#fbbf24]/15 px-2 py-0.5 font-interface text-[10.5px] text-[#fbbf24]">Required</span>
                        ) : (
                          <span className="rounded-full bg-white/[0.05] px-2 py-0.5 font-interface text-[10.5px] text-[var(--vyme-subtle)]">Optional</span>
                        )}
                      </div>
                      {param.description && (
                        <div className="mt-1 font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">{param.description}</div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Sheet>
    </div>
  );
}

// ---------------- Permissions ----------------

function PermissionsSection({ config }: { config: VymeConfig }) {
  const saveConfig = useStore((s) => s.saveConfig);
  const showToast = useStore((s) => s.showToast);

  const commit = async (next: VymeConfig['permissions']) => {
    try {
      await saveConfig({ ...config, permissions: next });
    } catch {
      /* ignore */
    }
  };

  return (
    <div>
      <SectionTitle
        title="Permissions"
        subtitle='Tool permission rules. "Always" choices from the confirmation card add allow rules here; deny rules block matching calls immediately. Use Command Guard to choose which shell command classes ask first.'
      />
      <div className="space-y-4">
        {(['allow', 'deny'] as const).map((kind) => (
          <Card key={kind}>
            <div className="flex items-center justify-between px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="font-interface text-[14.5px]">{kind === 'allow' ? 'Allow rules' : 'Deny rules'}</span>
                <span className="rounded-full bg-white/[0.07] px-2 py-0.5 font-mono-app text-[11px] text-[var(--vyme-muted)]">{config.permissions[kind].length}</span>
              </div>
              {(config.permissions[kind].length > 0) && (
                <button
                  type="button"
                  onClick={() => {
                    void commit({ ...config.permissions, [kind]: [] });
                    showToast(`${kind === 'allow' ? 'Allow' : 'Deny'} rules cleared`);
                  }}
                  className="font-interface text-[12.5px] text-[#f87171] hover:underline"
                >
                  Clear all
                </button>
              )}
            </div>
            <div className="border-t border-[var(--vyme-border)]">
              {config.permissions[kind].length === 0 ? (
                <div className="px-4 py-3.5 font-sans-app text-[13px] text-[var(--vyme-muted)]">{kind === 'allow' ? 'No allow rules yet.' : 'No deny rules yet.'}</div>
              ) : (
                config.permissions[kind].map((rule, i) => (
                  <div key={`${rule}_${i}`} className={cn('flex items-center gap-2 px-4 py-2.5', i > 0 && 'border-t border-[var(--vyme-border)]')}>
                    <span className="min-w-0 flex-1 break-all font-mono-app text-[12px] text-[var(--vyme-text-2)]">{rule}</span>
                    <button
                      type="button"
                      aria-label="Remove rule"
                      onClick={() => void commit({ ...config.permissions, [kind]: config.permissions[kind].filter((_, j) => j !== i) })}
                      className="rounded-full p-1.5 text-[var(--vyme-muted)] hover:bg-white/10 hover:text-[#f87171]"
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))
              )}
            </div>
          </Card>
        ))}
        <p className="px-1 font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">
          Note: destructive shell commands (for example rm -rf /, mkfs, dd to a device) are always guarded by the server and can never be auto-approved.
        </p>
      </div>
    </div>
  );
}

// ---------------- Token statistics ----------------

function TokenStatsSection() {
  const [usage, setUsage] = useState<TokenUsage | null>(() => readCache<TokenUsage>('usage'));
  const [loading, setLoading] = useState(() => !readCache<TokenUsage>('usage'));

  useEffect(() => {
    getJson<TokenUsage>('/api/usage')
      .then((u) => {
        setUsage(u);
        writeCache('usage', u);
      })
      .catch(() => {
        if (!readCache<TokenUsage>('usage')) setUsage(null);
      })
      .finally(() => setLoading(false));
  }, []);

  const todayKey = useMemo(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }, []);

  if (loading) {
    return (
      <div>
        <SectionTitle title="Token statistics" />
        <LoadingBlock />
      </div>
    );
  }
  if (!usage) {
    return <SimpleSection title="Token statistics" icon={<BarChart3 size={20} />} description="Could not load usage statistics from the server." />;
  }

  const today = usage.byDay?.[todayKey] || { inputTokens: 0, outputTokens: 0, calls: 0 };
  const days = Object.entries(usage.byDay || {})
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .slice(0, 14);
  const models = Object.entries(usage.byModel || {}).sort((a, b) => b[1].inputTokens + b[1].outputTokens - (a[1].inputTokens + a[1].outputTokens));

  return (
    <div>
      <SectionTitle title="Token statistics" subtitle="Recorded locally in ~/.vyme/usage.json every time a model call finishes." />
      <div className="grid grid-cols-2 gap-3">
        <StatCard label="Today · calls" value={String(today.calls)} />
        <StatCard label="Today · tokens" value={formatTokenCount(today.inputTokens + today.outputTokens)} />
        <StatCard label="All time · calls" value={String(usage.calls)} />
        <StatCard label="All time · tokens" value={formatTokenCount(usage.inputTokens + usage.outputTokens)} />
      </div>

      <div className="mt-4">
        <Card>
          <KVRow label="All-time input tokens" value={usage.inputTokens.toLocaleString()} mono />
          <KVRow label="All-time output tokens" value={usage.outputTokens.toLocaleString()} mono />
          <KVRow label="Cached input tokens" value={usage.cachedInputTokens.toLocaleString()} mono />
          <KVRow label="Estimated cost" value="Depends on vendor pricing — not calculated in web v1" last />
        </Card>
      </div>

      <div className="mt-6 mb-2.5 px-1 font-interface text-[12px] font-semibold uppercase tracking-wider text-[var(--vyme-muted)]">By model</div>
      {models.length === 0 ? (
        <div className="rounded-[16px] bg-[var(--vyme-surface)] px-4 py-5 text-center font-sans-app text-[13px] text-[var(--vyme-muted)]">No model calls recorded yet.</div>
      ) : (
        <Card>
          {models.map(([model, m], i) => (
            <div key={model} className={cn('flex items-center gap-3 px-4 py-3', i > 0 && 'border-t border-[var(--vyme-border)]')}>
              <span className="min-w-0 flex-1 truncate font-mono-app text-[12.5px] text-[var(--vyme-text)]">{model}</span>
              <span className="shrink-0 text-right font-mono-app text-[11.5px] text-[var(--vyme-muted)]">
                {m.calls} calls · ↑{formatTokenCount(m.inputTokens)} ↓{formatTokenCount(m.outputTokens)}
              </span>
            </div>
          ))}
        </Card>
      )}

      {days.length > 0 && (
        <>
          <div className="mt-6 mb-2.5 px-1 font-interface text-[12px] font-semibold uppercase tracking-wider text-[var(--vyme-muted)]">Recent days</div>
          <Card>
            {days.map(([day, d], i) => (
              <div key={day} className={cn('flex items-center gap-3 px-4 py-2.5', i > 0 && 'border-t border-[var(--vyme-border)]')}>
                <span className="flex-1 font-mono-app text-[12.5px] text-[var(--vyme-text-2)]">{day}{day === todayKey ? ' · today' : ''}</span>
                <span className="font-mono-app text-[11.5px] text-[var(--vyme-muted)]">
                  {d.calls} calls · ↑{formatTokenCount(d.inputTokens)} ↓{formatTokenCount(d.outputTokens)}
                </span>
              </div>
            ))}
          </Card>
        </>
      )}
    </div>
  );
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[18px] bg-[var(--vyme-surface)] px-4 py-4">
      <div className="font-interface text-[12px] text-[var(--vyme-muted)]">{label}</div>
      <div className="mt-1 font-serif-app text-[28px] font-semibold leading-none text-[var(--vyme-text)]">{value}</div>
    </div>
  );
}

function KVRow({ label, value, mono, last }: { label: string; value: string; mono?: boolean; last?: boolean }) {
  return (
    <div className={cn('flex items-start justify-between gap-4 px-4 py-3', !last && 'border-b border-[var(--vyme-border)]')}>
      <span className="font-sans-app text-[13.5px] text-[var(--vyme-text-2)]">{label}</span>
      <span className={cn('max-w-[62%] break-all text-right text-[12.5px] text-[var(--vyme-muted)]', mono ? 'font-mono-app' : 'font-sans-app')}>{value}</span>
    </div>
  );
}

// ---------------- Backup ----------------

function BackupSection({ config }: { config: VymeConfig }) {
  const saveConfig = useStore((s) => s.saveConfig);
  const showToast = useStore((s) => s.showToast);
  const importRef = useRef<HTMLInputElement>(null);

  const download = (name: string, data: unknown) => {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportAll = async () => {
    try {
      const sessions = await getJson<{ id: string }[]>('/api/sessions');
      const details = [];
      for (const s of sessions) {
        try {
          const res = await getJson<{ detail: unknown }>(`/api/sessions/${s.id}`);
          details.push(res.detail);
        } catch {
          /* skip */
        }
      }
      download(`vyme-backup-${new Date().toISOString().slice(0, 10)}.json`, { exportedAt: Date.now(), config, sessions: details });
      showToast('Backup downloaded');
    } catch (e) {
      showToast(`Backup failed: ${(e as Error).message}`, 'error');
    }
  };

  const importConfig = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const incoming = (parsed.config || parsed) as VymeConfig;
      if (!incoming || !Array.isArray(incoming.providers)) throw new Error('Not a valid Vyme config file');
      await saveConfig({ ...config, ...incoming, settings: { ...config.settings, ...incoming.settings } });
      showToast('Config imported');
    } catch (e) {
      showToast(`Import failed: ${(e as Error).message}`, 'error');
    }
  };

  return (
    <div>
      <SectionTitle title="Backup" subtitle="Everything lives in local files under ~/.vyme. Export copies as JSON." />
      <div className="space-y-3">
        <button
          type="button"
          onClick={() => {
            download('vyme-config.json', config);
            showToast('Config downloaded');
          }}
          className="flex w-full items-center gap-3 rounded-[16px] bg-[var(--vyme-surface)] px-4 py-3.5 text-left transition hover:bg-[var(--vyme-surface-2)]"
        >
          <Download size={18} className="text-[var(--vyme-text-2)]" />
          <span className="flex-1">
            <span className="block font-interface text-[14.5px]">Export config</span>
            <span className="block font-sans-app text-[12.5px] text-[var(--vyme-muted)]">Vendors, keys, default models and settings.</span>
          </span>
        </button>
        <button
          type="button"
          onClick={() => void exportAll()}
          className="flex w-full items-center gap-3 rounded-[16px] bg-[var(--vyme-surface)] px-4 py-3.5 text-left transition hover:bg-[var(--vyme-surface-2)]"
        >
          <Download size={18} className="text-[var(--vyme-text-2)]" />
          <span className="flex-1">
            <span className="block font-interface text-[14.5px]">Export config and all sessions</span>
            <span className="block font-sans-app text-[12.5px] text-[var(--vyme-muted)]">Full backup including every chat and message.</span>
          </span>
        </button>
        <button
          type="button"
          onClick={() => importRef.current?.click()}
          className="flex w-full items-center gap-3 rounded-[16px] bg-[var(--vyme-surface)] px-4 py-3.5 text-left transition hover:bg-[var(--vyme-surface-2)]"
        >
          <Upload size={18} className="text-[var(--vyme-text-2)]" />
          <span className="flex-1">
            <span className="block font-interface text-[14.5px]">Import config</span>
            <span className="block font-sans-app text-[12.5px] text-[var(--vyme-muted)]">Replace vendors and settings from a vyme-config.json file.</span>
          </span>
        </button>
        <input
          ref={importRef}
          type="file"
          accept="application/json,.json"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void importConfig(f);
            e.target.value = '';
          }}
        />
      </div>
    </div>
  );
}

// ---------------- User guide ----------------

function UserGuideSection() {
  return (
    <div>
      <SectionTitle title="User guide" subtitle="Quick tour of the web version." />
      <div className="space-y-3 font-sans-app text-[14px] leading-relaxed text-[var(--vyme-text-2)]">
        <GuideCard title="1 · Connect a model">
          Open <b>AI Vendors</b>, tap +, pick a preset or Custom provider, paste your API key, fetch or add models, then Save. Set your main model under <b>Default Models</b>.
        </GuideCard>
        <GuideCard title="2 · Chat and agent modes">
          Type in the composer and press Enter. Use the + menu to pick a model, switch between Build / Plan / Ask, or attach files and images. Build can read, write, run commands and use the terminal; Plan and Ask are read-only.
        </GuideCard>
        <GuideCard title="3 · Permissions">
          Destructive and large shell commands ask first, plus file writes, edits and terminal sessions. Choose Deny, Always (remember for this project) or Allow once. Simple commands run without a card. Pick which command classes ask under Settings → Command Guard; Allow/Deny rules are editable under Settings → Permissions.
        </GuideCard>
        <GuideCard title="4 · Workspace">
          The agent and editor work inside the folder where the server was started. Files outside that folder (except ~/.vyme) are rejected. Open the project files with the floating button above the composer or from the drawer.
        </GuideCard>
        <GuideCard title="5 · Skills, MCP, subagents, GitHub">
          Add instruction playbooks under <b>Skills</b> and Model Context Protocol servers under <b>MCP Servers</b>. The agent can spawn subagents with the task tool, generate images with generateImage (set the image model in Default Models) and read GitHub issues and pull requests with the GitHub tools (set your token in GitHub).
        </GuideCard>
        <GuideCard title="6 · Slash commands">
          <span className="font-mono-app text-[12.5px]">/compress</span> compacts the session context, <span className="font-mono-app text-[12.5px]">/init</span> analyzes the workspace and updates AGENTS.md, <span className="font-mono-app text-[12.5px]">/usage</span> shows token usage in the chat.
        </GuideCard>
        <GuideCard title="7 · Drawer, editor, terminal, git">
          The drawer switches Chat / Code lists, opens the Monaco-based editor, a real shell terminal in the workspace, and Git status, diff, log and commit.
        </GuideCard>
        <GuideCard title="8 · Config files">
          Everything is plain JSON under <span className="font-mono-app text-[12.5px]">~/.vyme</span>: <span className="font-mono-app text-[12.5px]">vyme.json</span>, <span className="font-mono-app text-[12.5px]">sessions/</span>, <span className="font-mono-app text-[12.5px]">usage.json</span>, custom prompts, memory and skills.
        </GuideCard>
      </div>
    </div>
  );
}

function GuideCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-[16px] bg-[var(--vyme-surface)] px-4 py-3.5">
      <div className="mb-1 font-interface text-[14px] font-medium text-[var(--vyme-text)]">{title}</div>
      <div>{children}</div>
    </div>
  );
}

// ---------------- About ----------------

function AboutSection() {
  const health = useStore((s) => s.health);
  return (
    <div>
      <SectionTitle title="About" />
      <div className="mb-5 flex items-center gap-4 rounded-[20px] bg-[var(--vyme-surface)] p-4">
        <div className="flex h-14 w-14 items-center justify-center rounded-[16px] bg-white/[0.07] font-display text-[28px] leading-none text-[var(--vyme-text)]">V</div>
        <div>
          <div className="font-serif-app text-[21px] font-semibold leading-tight">Vyme Agent Web</div>
          <div className="mt-0.5 font-interface text-[12.5px] text-[var(--vyme-muted)]">Version {health?.version || '0.1.0'} · web recreation of the Vyme Android agent</div>
        </div>
      </div>
      <Card>
        <KVRow label="Workspace folder" value={health?.workspace || '…'} mono />
        <KVRow label="Config folder" value={health?.configDir || '~/.vyme'} mono />
        <KVRow label="Server" value="Node.js + Express + WebSocket, port 8787" />
        <KVRow label="Web UI" value="React 19, Vite, Tailwind CSS v4" />
        <KVRow label="Editor / Terminal" value="Monaco Editor, xterm.js, node-pty" last />
      </Card>
      <p className="mt-4 px-1 font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">
        Original Android app by Abdull247 (github.com/Abdull247/VymeAgent). This web version reimplements the chat, agent loop, settings, editor, terminal and git surfaces for local desktop use.
      </p>
    </div>
  );
}

function SimpleSection({
  title,
  icon,
  description,
  action,
}: {
  title: string;
  icon: React.ReactNode;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div>
      <SectionTitle title={title} />
      <div className="rounded-[20px] bg-[var(--vyme-surface)] p-5">
        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-white/[0.07] text-[var(--vyme-text-2)]">{icon}</div>
        <p className="font-sans-app text-[14.5px] leading-relaxed text-[var(--vyme-text-2)]">{description}</p>
        {action && <div className="mt-4">{action}</div>}
      </div>
    </div>
  );
}

