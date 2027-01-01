import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ProviderConfig, ServerSettings, VymeConfig, WorkspaceInfo } from '../shared/types.js';
import { DEFAULT_COMMAND_GUARD } from './command-guard.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Folder that holds the app code (the package root). It is found by walking up from this file
 * until a package.json appears, so it works from the sources (server/) and from the bundled
 * build (dist/server/).
 */
function findAppRoot(start: string): string {
  let dir = start;
  for (let depth = 0; depth < 8; depth += 1) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(start, '..');
}

export const APP_ROOT = findAppRoot(__dirname);

/** Bundled assets live in dist/assets, the sources keep them in server/assets. */
export const ASSETS_DIR = (() => {
  const bundled = path.join(APP_ROOT, 'dist', 'assets');
  return fs.existsSync(bundled) ? bundled : path.join(APP_ROOT, 'server', 'assets');
})();

/** Built web app: dist/web in the package, dist in the sources after `npm run build`. */
export const WEB_DIST = (() => {
  const packaged = path.join(APP_ROOT, 'dist', 'web');
  if (fs.existsSync(path.join(packaged, 'index.html'))) return packaged;
  const local = path.join(APP_ROOT, 'dist');
  if (fs.existsSync(path.join(local, 'index.html'))) return local;
  return packaged;
})();

/** Directory the server was started from. Every workspace stays inside this directory. */
export const ROOT_WORKSPACE = path.resolve(process.env.VYME_WORKSPACE || process.cwd());

/** Global Vyme home directory (config, sessions, logs, skills). */
export const VYME_DIR = path.resolve(process.env.VYME_HOME || path.join(os.homedir(), '.vyme'));
export const CONFIG_FILE = path.join(VYME_DIR, 'vyme.json');
export const SESSIONS_DIR = path.join(VYME_DIR, 'sessions');
export const LOGS_DIR = path.join(VYME_DIR, 'logs');
export const TOOL_OUTPUT_DIR = path.join(VYME_DIR, 'tool-output');
export const MEMORY_DIR = path.join(VYME_DIR, 'memory');
export const SESSION_MEMORY_DIR = path.join(VYME_DIR, 'session-memory');
export const SKILLS_DIR = path.join(VYME_DIR, 'skills');
export const CUSTOM_PROMPTS_DIR = path.join(VYME_DIR, 'prompts.custom');
export const ATTACHMENTS_DIR = path.join(VYME_DIR, 'attachments');

for (const dir of [VYME_DIR, SESSIONS_DIR, LOGS_DIR, TOOL_OUTPUT_DIR, MEMORY_DIR, SESSION_MEMORY_DIR, SKILLS_DIR, CUSTOM_PROMPTS_DIR, ATTACHMENTS_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

// ---------------- project workspaces ----------------
// "default" is the run directory. Other workspaces live inside <root>/projects/<name>,
// so every file and shell tool stays inside the directory the server was started from.

export const PROJECTS_DIR = path.join(ROOT_WORKSPACE, 'projects');
const WORKSPACES_STATE_FILE = path.join(VYME_DIR, 'workspaces.json');

function isValidWorkspaceName(name: string): boolean {
  return name === 'default' || (/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) && !name.includes('..'));
}

function workspacePathFor(name: string): string {
  if (name === 'default') return ROOT_WORKSPACE;
  if (!isValidWorkspaceName(name)) throw new Error('Invalid workspace name');
  const target = path.join(PROJECTS_DIR, name);
  const rel = path.relative(ROOT_WORKSPACE, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Invalid workspace name');
  return target;
}

function saveActiveWorkspace(): void {
  try {
    fs.writeFileSync(WORKSPACES_STATE_FILE, JSON.stringify({ active: activeWorkspaceName }, null, 2), 'utf8');
  } catch {
    /* ignore */
  }
}

let activeWorkspaceName = 'default';
try {
  if (fs.existsSync(WORKSPACES_STATE_FILE)) {
    const saved = JSON.parse(fs.readFileSync(WORKSPACES_STATE_FILE, 'utf8')) as { active?: string };
    const name = String(saved.active || 'default');
    if (name === 'default' || (isValidWorkspaceName(name) && fs.existsSync(workspacePathFor(name)))) activeWorkspaceName = name;
  }
} catch {
  activeWorkspaceName = 'default';
}

export function getWorkspaceName(): string {
  return activeWorkspaceName;
}

/** Active workspace directory. All tools resolve paths against this folder. */
export function getWorkspace(): string {
  return workspacePathFor(activeWorkspaceName);
}

export function listWorkspaces(): WorkspaceInfo[] {
  const items: WorkspaceInfo[] = [
    { name: 'default', path: ROOT_WORKSPACE, relPath: '~/workspace', isDefault: true, active: activeWorkspaceName === 'default' },
  ];
  try {
    if (fs.existsSync(PROJECTS_DIR)) {
      const dirs = fs
        .readdirSync(PROJECTS_DIR, { withFileTypes: true })
        .filter((e) => e.isDirectory() && isValidWorkspaceName(e.name) && e.name !== 'default')
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b));
      for (const name of dirs) {
        items.push({ name, path: path.join(PROJECTS_DIR, name), relPath: `projects/${name}`, isDefault: false, active: activeWorkspaceName === name });
      }
    }
  } catch {
    /* ignore */
  }
  return items;
}

export function setActiveWorkspace(name: string): WorkspaceInfo {
  const target = workspacePathFor(name);
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) throw new Error('Workspace not found');
  activeWorkspaceName = name;
  saveActiveWorkspace();
  return listWorkspaces().find((w) => w.name === name)!;
}

export function createWorkspace(nameInput: string): WorkspaceInfo {
  const name = nameInput.trim();
  if (!name || name === 'default' || !isValidWorkspaceName(name)) {
    throw new Error('Use letters, numbers, dots, dashes or underscores (not "default").');
  }
  const target = workspacePathFor(name);
  if (fs.existsSync(target)) throw new Error('A workspace with this name already exists');
  fs.mkdirSync(target, { recursive: true });
  return listWorkspaces().find((w) => w.name === name)!;
}

export function deleteWorkspace(name: string): void {
  if (name === 'default') throw new Error('The default workspace cannot be deleted.');
  const target = workspacePathFor(name);
  if (!fs.existsSync(target)) throw new Error('Workspace not found');
  fs.rmSync(target, { recursive: true, force: true });
  try {
    const remaining = fs.readdirSync(PROJECTS_DIR);
    if (remaining.length === 0) fs.rmdirSync(PROJECTS_DIR);
  } catch {
    /* ignore */
  }
  if (activeWorkspaceName === name) {
    activeWorkspaceName = 'default';
    saveActiveWorkspace();
  }
}

export const DEFAULT_SETTINGS: VymeConfig['settings'] = {
  theme: 'dark',
  themePreset: 'charcoal',
  enterToSend: true,
  showReasoning: true,
  showContextRing: true,
  compactionThreshold: 90,
  maxNetworkRetries: 3,
  firstByteTimeoutSec: 300,
  streamIdleTimeoutSec: 0,
  todoDisplayPosition: 'above_input',
  language: 'en',
  terminalTheme: 'Termius Dark',
  contextWindowOverride: 0,
};

export const DEFAULT_SERVER: ServerSettings = { port: 4319, host: '127.0.0.1', open: true };

function normalizeServer(raw: Partial<ServerSettings> | undefined): ServerSettings {
  const port = Number(raw?.port);
  const host = String(raw?.host ?? '').trim();
  return {
    port: Number.isFinite(port) && port >= 0 && port <= 65535 ? Math.trunc(port) : DEFAULT_SERVER.port,
    host: host || DEFAULT_SERVER.host,
    open: raw?.open !== false,
  };
}

/**
 * Port, host and browser flag for this run.
 * Order: VYME_PORT / VYME_HOST env (set by the CLI flags) > config file > defaults.
 * Development keeps port 8787, because the Vite dev server proxies to it.
 */
export function resolveServer(): ServerSettings {
  const fromFile = loadConfig().server ?? DEFAULT_SERVER;
  const envPort = Number(process.env.VYME_PORT);
  const envHost = String(process.env.VYME_HOST || '').trim();
  const dev = process.env.NODE_ENV !== 'production';
  const port = Number.isFinite(envPort) && envPort > 0 ? Math.trunc(envPort) : dev ? 8787 : fromFile.port;
  return {
    port,
    host: envHost || fromFile.host,
    open: process.env.VYME_OPEN === '0' ? false : fromFile.open,
  };
}

export function defaultConfig(): VymeConfig {
  return {
    server: { ...DEFAULT_SERVER },
    providers: [],
    defaultProviderId: '',
    defaultModel: '',
    helperModels: {},
    settings: { ...DEFAULT_SETTINGS },
    permissions: { allow: [], deny: [], commandGuard: { ...DEFAULT_COMMAND_GUARD } },
    customPrompts: {},
    github: { token: '', defaultRepo: '' },
  };
}

export function effectiveKeys(p: ProviderConfig): string[] {
  const keys: string[] = [];
  if (p.multiKeyEnabled && p.apiKeys?.length) {
    for (const k of p.apiKeys) if (k.value) keys.push(k.value);
  }
  if (keys.length === 0 && p.apiKey) keys.push(p.apiKey);
  return keys;
}

function sanitizeHeaders(h: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (h && typeof h === 'object') {
    for (const [k, v] of Object.entries(h as Record<string, unknown>)) {
      const key = String(k).trim();
      if (key) out[key] = String(v ?? '').trim();
    }
  }
  return out;
}

export function normalizeProvider(p: Partial<ProviderConfig>): ProviderConfig {
  const type = p.type === 'ANTHROPIC' || p.type === 'GEMINI' ? p.type : 'OPENAI';
  const models = Array.from(new Set((p.models || []).map((m) => String(m).trim()).filter(Boolean)));
  const defaultModel = String(p.defaultModel || '').trim() || models[0] || '';
  return {
    id: String(p.id || crypto.randomUUID()),
    name: String(p.name || 'Custom Vendor').trim(),
    type,
    baseUrl: String(p.baseUrl || '').trim(),
    apiKey: String(p.apiKey || '').replace(/\s+/g, ''),
    multiKeyEnabled: Boolean(p.multiKeyEnabled),
    apiKeys: Array.isArray(p.apiKeys) ? p.apiKeys.filter((k) => k && k.value) : [],
    keyRotationStrategy: p.keyRotationStrategy === 'ROUND_ROBIN' ? 'ROUND_ROBIN' : 'SEQUENTIAL',
    keyCooldownMinutes: Number.isFinite(Number(p.keyCooldownMinutes)) ? Number(p.keyCooldownMinutes) : 5,
    models,
    defaultModel,
    selectedModel: String(p.selectedModel || '').trim() || defaultModel,
    isEnabled: p.isEnabled !== false,
    useFullUrl: Boolean(p.useFullUrl),
    useResponseApi: Boolean(p.useResponseApi),
    anthropicCacheBreakpoints: p.anthropicCacheBreakpoints !== false,
    openaiChatCacheKey: Boolean(p.openaiChatCacheKey),
    customHeaders: sanitizeHeaders(p.customHeaders),
    createdAt: p.createdAt || Date.now(),
    updatedAt: p.updatedAt || Date.now(),
  };
}

function normalizeConfig(raw: Partial<VymeConfig> | null | undefined): VymeConfig {
  const base = defaultConfig();
  if (!raw || typeof raw !== 'object') return base;
  const providers = Array.isArray(raw.providers) ? raw.providers.map((p) => normalizeProvider(p)) : [];
  const migrations = raw.migrations && typeof raw.migrations === 'object' ? { ...raw.migrations } : {};
  const settings = { ...base.settings, ...(raw.settings || {}) };
  // Configs saved before the context ring used 80 as the auto-compaction point. Move that old
  // default once, so auto-compaction happens at 90 like the mobile app. Explicit choices stay.
  if (!migrations.compactionThreshold90 && settings.compactionThreshold === 80) {
    settings.compactionThreshold = DEFAULT_SETTINGS.compactionThreshold;
  }
  migrations.compactionThreshold90 = true;
  return {
    server: normalizeServer(raw.server),
    providers,
    defaultProviderId: String(raw.defaultProviderId || ''),
    defaultModel: String(raw.defaultModel || ''),
    helperModels: raw.helperModels && typeof raw.helperModels === 'object' ? raw.helperModels : {},
    settings,
    permissions: {
      allow: Array.isArray(raw.permissions?.allow) ? raw.permissions!.allow.map(String) : [],
      deny: Array.isArray(raw.permissions?.deny) ? raw.permissions!.deny.map(String) : [],
      commandGuard: {
        simple: raw.permissions?.commandGuard?.simple === true,
        heavy: raw.permissions?.commandGuard?.heavy !== false,
        destructive: raw.permissions?.commandGuard?.destructive !== false,
      },
    },
    customPrompts: raw.customPrompts && typeof raw.customPrompts === 'object' ? raw.customPrompts : {},
    github: {
      token: String(raw.github?.token || '').trim(),
      defaultRepo: String(raw.github?.defaultRepo || '').trim(),
    },
    migrations,
  };
}

let cached: VymeConfig | null = null;

export function loadConfig(): VymeConfig {
  if (cached) return cached;
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const text = fs.readFileSync(CONFIG_FILE, 'utf8');
      cached = normalizeConfig(JSON.parse(text));
    } else {
      cached = defaultConfig();
      saveConfig(cached);
    }
  } catch {
    cached = defaultConfig();
  }
  return cached;
}

export function saveConfig(next: VymeConfig): VymeConfig {
  // The web app saves providers and settings. Keep the server block when it is not sent.
  const withServer: VymeConfig = next.server ? next : { ...next, server: loadConfig().server ?? { ...DEFAULT_SERVER } };
  const normalized = normalizeConfig(withServer);
  cached = normalized;
  const tmp = `${CONFIG_FILE}.tmp`;
  // The file holds provider API keys, so keep it readable only by the current user.
  fs.writeFileSync(tmp, JSON.stringify(normalized, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, CONFIG_FILE);
  return normalized;
}

export function updateConfig(mutator: (config: VymeConfig) => void): VymeConfig {
  const config = structuredClone(loadConfig());
  mutator(config);
  return saveConfig(config);
}

export function providerDisplayModel(p: ProviderConfig): string {
  return p.selectedModel || p.defaultModel || p.models[0] || '';
}

/** Resolve the effective provider/model for a session. */
export function resolveProvider(
  config: VymeConfig,
  session?: { providerId?: string | null; model?: string | null } | null,
): { provider: ProviderConfig; model: string } | null {
  if (session?.providerId) {
    const p = config.providers.find((x) => x.id === session.providerId);
    if (p && p.isEnabled && effectiveKeys(p).length > 0) {
      const bound = session.model && p.models.includes(session.model) ? session.model : providerDisplayModel(p);
      return { provider: p, model: bound };
    }
  }
  if (config.defaultProviderId && config.defaultModel) {
    const p = config.providers.find((x) => x.id === config.defaultProviderId);
    if (p && p.isEnabled && effectiveKeys(p).length > 0 && p.models.includes(config.defaultModel)) {
      return { provider: p, model: config.defaultModel };
    }
  }
  const enabled = config.providers.find((p) => p.isEnabled && effectiveKeys(p).length > 0 && providerDisplayModel(p));
  if (enabled) return { provider: enabled, model: providerDisplayModel(enabled) };
  return null;
}

/** Resolve a provider/model by explicit ref (helper models), falling back to the session provider. */
export function resolveRef(
  config: VymeConfig,
  ref?: { providerId?: string; model?: string } | null,
): { provider: ProviderConfig; model: string } | null {
  if (!ref?.providerId || !ref.model) return null;
  const p = config.providers.find((x) => x.id === ref.providerId);
  if (!p || !p.isEnabled || effectiveKeys(p).length === 0) return null;
  return { provider: p, model: ref.model };
}

export function joinUrl(baseUrl: string, apiPath: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  const clean = apiPath.trim().replace(/^\/+/, '');
  if (!base) return clean;
  const segments = base.split('/');
  const lastSegment = segments[segments.length - 1] || '';
  if (lastSegment && clean.toLowerCase().startsWith(`${lastSegment.toLowerCase()}/`)) {
    return `${base}/${clean.substring(lastSegment.length + 1)}`;
  }
  if (/^v\d+.*$/i.test(lastSegment)) {
    const first = clean.split('/')[0];
    if (/^v\d+.*$/i.test(first)) {
      const rest = clean.substring(first.length + 1);
      return rest ? `${base}/${rest}` : base;
    }
  }
  return `${base}/${clean}`;
}

export function appPathLabel(absPath: string): string {
  const workspace = getWorkspace();
  const target = path.resolve(absPath);
  const rel = path.relative(workspace, target);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    const joined = rel.split(path.sep).join('/');
    return joined ? `~/workspace/${joined}` : '~/workspace';
  }
  if (target === VYME_DIR || target.startsWith(VYME_DIR + path.sep)) {
    const joined = path.relative(VYME_DIR, target).split(path.sep).join('/');
    return joined ? `~/.vyme/${joined}` : '~/.vyme';
  }
  return target;
}

/** Resolve a model-supplied path to an absolute path. */
export function resolveToolPath(input: string): string {
  let p = String(input || '').trim();
  if (!p) p = '.';
  // Absolute paths are used as given, so the agent can work on any part of the machine
  // when the server runs from a root folder. Never glue them under the workspace.
  if (path.isAbsolute(p)) return path.resolve(p);
  if (p === '~') p = '';
  if (p === '~/workspace' || p.startsWith('~/workspace/')) {
    p = p.slice('~/workspace'.length);
  } else if (p === '~/.vyme' || p.startsWith('~/.vyme/')) {
    return path.resolve(VYME_DIR, p.slice('~/.vyme'.length).replace(/^\/+/, ''));
  } else if (p.startsWith('~/')) {
    p = p.slice(2);
  }
  p = p.replace(/^\/+/, '');
  const workspace = getWorkspace();
  const abs = path.resolve(workspace, p || '.');
  const rel = path.relative(workspace, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Path is outside the workspace: ${input}`);
  }
  return abs;
}

export function isInsideWorkspace(abs: string): boolean {
  const rel = path.relative(getWorkspace(), path.resolve(abs));
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}
