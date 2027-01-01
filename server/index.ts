import express from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ClientEvent, FileNode, ServerEvent, VymeConfig } from '../shared/types.js';
import {
  ASSETS_DIR,
  ATTACHMENTS_DIR,
  PROJECTS_DIR,
  ROOT_WORKSPACE,
  VYME_DIR,
  WEB_DIST,
  appPathLabel,
  createWorkspace as createWorkspaceDir,
  deleteWorkspace as deleteWorkspaceDir,
  getWorkspace,
  getWorkspaceName,
  isInsideWorkspace,
  listWorkspaces,
  loadConfig,
  normalizeProvider,
  resolveServer,
  resolveToolPath,
  saveConfig,
  setActiveWorkspace,
  updateConfig,
} from './config.js';
import {
  createSession,
  deleteSession,
  deleteSessionsByWorkspace,
  getSessionDetail,
  listSessions,
  loadUsage,
  patchSession,
  persistSession,
  touchSession,
  updateMessage,
} from './sessions.js';
import {
  abortAllRuns,
  abortRun,
  compactSession,
  getRunSnapshot,
  isRunning,
  resolvePermissionChoice,
  resolvePlanApproval,
  resolveQuestionAnswers,
  runTurn,
  setSessionMode,
} from './agent.js';
import { broadcast, onServerEvent } from './hub.js';
import { fetchOpenAIModels } from './providers/index.js';
import { catalogWithAvailability } from './tools.js';
import { deleteCustomPrompt, listPromptFragments, resolvePrompt, writeCustomPrompt } from './prompts.js';
import {
  deleteSkill,
  listSkillsWithDisabled,
  parseSkillText,
  saveSkill,
  setSkillDisabled,
} from './skills.js';
import {
  deleteAgentDefinition,
  listAgentDefinitionsWithDisabled,
  saveAgentDefinition,
} from './agents.js';
import {
  getMcpState,
  reloadMcp,
  removeMcpServer,
  saveMcpServer,
} from './mcp.js';
import {
  clearConnectorSession,
  getConnectorState,
  publicConnectorSession,
  refreshConnectorState,
  saveConnectorSession,
} from './connectors.js';
import { closeTerminalSession, createTerminalSession, terminalSessions } from './terminal.js';

const execFileAsync = promisify(execFile);

// Production serves the built web app, API and WebSocket on one port.
// The port comes from the CLI flag, the environment, or ~/.vyme/vyme.json (see resolveServer).
const { port: PORT, host: HOST } = resolveServer();
const app = express();

// The Android app (and the web app pointed at another server) calls this server
// from a different origin, so answer CORS preflight and allow the custom headers.
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', req.headers['access-control-request-headers'] || 'Content-Type, Accept, x-web-token');
    res.setHeader('Access-Control-Max-Age', '600');
    if (req.headers['access-control-request-private-network'] === 'true') {
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
  }
  next();
});

app.use(express.json({ limit: '40mb' }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

function sendTo(ws: WebSocket, event: ServerEvent): void {
  if (ws.readyState === 1) ws.send(JSON.stringify(event));
}

onServerEvent((event) => {
  const payload = JSON.stringify(event);
  for (const client of wss.clients) {
    if (client.readyState === 1) client.send(payload);
  }
});

// ---------------- basic ----------------

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    name: 'Vyme Agent Web',
    version: '0.1.0',
    workspace: getWorkspace(),
    workspaceName: getWorkspaceName(),
    root: ROOT_WORKSPACE,
    configDir: VYME_DIR,
    configFile: path.join(VYME_DIR, 'vyme.json'),
  });
});

// Connector sign-in started from the Android app returns here from the hosted
// backend (which only accepts http/https return URLs). This page forwards the
// result to the app with the vyme:// deep link.
app.get('/api/oauth/return', (req, res) => {
  const params = new URLSearchParams();
  for (const key of ['youtube', 'gmail', 'code', 'message']) {
    const value = req.query[key];
    if (typeof value === 'string' && value) params.set(key, value);
  }
  const query = params.toString();
  const deepLink = `vyme://oauth${query ? `?${query}` : ''}`;
  const escapedLink = deepLink.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const jsLink = JSON.stringify(deepLink).replace(/</g, '\\u003c');
  res.type('html').send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#151515">
<title>Return to Vyme Agent</title>
<style>
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#151515;color:#f5f5f3;font-family:system-ui,-apple-system,sans-serif}
  .card{max-width:360px;margin:24px;padding:28px 24px;border-radius:22px;background:#1c1c1c;border:1px solid #2c2c2c;text-align:center}
  h1{font-size:20px;margin:0}
  p{color:#a3a19a;font-size:14px;line-height:1.55;margin:8px 0 0}
  a.btn{display:inline-block;margin-top:18px;padding:12px 22px;border-radius:999px;background:#f5f5f3;color:#151515;font-weight:600;text-decoration:none}
</style>
</head>
<body>
<div class="card">
  <h1>Sign-in finished</h1>
  <p>Vyme Agent is opening again. If the app does not open by itself, tap the button below.</p>
  <a class="btn" href="${escapedLink}">Open Vyme Agent</a>
</div>
<script>window.location.replace(${jsLink});</script>
</body>
</html>`);
});

// ---------------- project workspaces ----------------

function workspaceState() {
  return { workspaces: listWorkspaces(), active: getWorkspaceName(), workspace: getWorkspace(), workspaceName: getWorkspaceName() };
}

function notifyWorkspaceChanged(): void {
  broadcast({ type: 'workspace_changed', ...workspaceState() });
  void reloadMcp();
}

function stopWorkspaceActivity(): void {
  abortAllRuns();
  for (const id of Array.from(terminalSessions.keys())) closeTerminalSession(id);
}

app.get('/api/workspaces', (_req, res) => {
  res.json(workspaceState());
});

app.post('/api/workspaces', (req, res) => {
  try {
    const created = createWorkspaceDir(String(req.body?.name || ''));
    stopWorkspaceActivity();
    setActiveWorkspace(created.name);
    notifyWorkspaceChanged();
    res.json({ ...workspaceState(), created });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.post('/api/workspaces/switch', (req, res) => {
  try {
    const name = String(req.body?.name || 'default');
    if (name !== getWorkspaceName()) {
      stopWorkspaceActivity();
      setActiveWorkspace(name);
      notifyWorkspaceChanged();
    }
    res.json(workspaceState());
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.delete('/api/workspaces/:name', (req, res) => {
  try {
    const name = String(req.params.name || '');
    if (name === 'default') return res.status(400).json({ error: 'The default workspace cannot be deleted.' });
    stopWorkspaceActivity();
    deleteWorkspaceDir(name);
    deleteSessionsByWorkspace(name);
    notifyWorkspaceChanged();
    res.json(workspaceState());
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.get('/api/config', (_req, res) => {
  res.json(loadConfig());
});

app.put('/api/config', (req, res) => {
  try {
    const incoming = req.body as VymeConfig;
    const saved = saveConfig(incoming);
    broadcast({ type: 'config_updated' });
    res.json(saved);
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.get('/api/presets', (_req, res) => {
  try {
    const text = fs.readFileSync(path.join(ASSETS_DIR, 'providers.json'), 'utf8');
    res.type('json').send(text);
  } catch {
    res.json([]);
  }
});

app.post('/api/providers/fetch-models', async (req, res) => {
  try {
    const body = req.body as Partial<VymeConfig['providers'][number]>;
    const provider = normalizeProvider({ ...body, name: body.name || 'temp' });
    const key = provider.apiKey || provider.apiKeys?.[0]?.value || '';
    if (!provider.baseUrl) return res.status(400).json({ error: 'Base URL is required.' });
    const models = await fetchOpenAIModels(provider.baseUrl, key, provider.type, provider.customHeaders);
    res.json({ models });
  } catch (e) {
    res.status(502).json({ error: (e as Error).message });
  }
});

app.post('/api/providers/test', async (req, res) => {
  try {
    const body = req.body as Partial<VymeConfig['providers'][number]>;
    const provider = normalizeProvider({ ...body, name: body.name || 'temp' });
    const key = provider.apiKey || provider.apiKeys?.[0]?.value || '';
    if (!provider.baseUrl) return res.status(400).json({ error: 'Base URL is required.' });
    const models = await fetchOpenAIModels(provider.baseUrl, key, provider.type, provider.customHeaders);
    res.json({ ok: true, models_count: models.length, models: models.slice(0, 200), message: `Connected. Found ${models.length} models.` });
  } catch (e) {
    res.status(502).json({ ok: false, error: (e as Error).message });
  }
});

// ---------------- sessions ----------------

app.get('/api/sessions', (req, res) => {
  const appMode = req.query.appMode as string | undefined;
  const sessions = listSessions().filter((s) => !appMode || s.appMode === appMode);
  res.json(sessions);
});

app.post('/api/sessions', (req, res) => {
  const appMode = req.body?.appMode === 'CHAT' ? 'CHAT' : 'CODE';
  res.json(createSession(appMode));
});

app.get('/api/sessions/:id', (req, res) => {
  const detail = getSessionDetail(req.params.id);
  if (!detail) return res.status(404).json({ error: 'Session not found' });
  res.json({ detail, running: isRunning(req.params.id) });
});

app.patch('/api/sessions/:id', (req, res) => {
  const id = req.params.id;
  const body = req.body as Record<string, unknown>;
  if (!getSessionDetail(id)) return res.status(404).json({ error: 'Session not found' });
  if (typeof body.mode === 'string' && ['BUILD', 'PLAN', 'ASK'].includes(body.mode)) {
    const session = setSessionMode(id, body.mode as 'BUILD' | 'PLAN' | 'ASK');
    if (session) return res.json(session);
  }
  const patch: Record<string, unknown> = {};
  for (const key of ['title', 'appMode', 'reasoningEffort', 'providerId', 'model', 'isPinned', 'modeBeforePlan', 'todos']) {
    if (key in body) patch[key] = body[key];
  }
  const session = patchSession(id, patch);
  if (!session) return res.status(404).json({ error: 'Session not found' });
  broadcast({ type: 'session_updated', session });
  res.json(session);
});

app.delete('/api/sessions/:id', (req, res) => {
  const id = req.params.id;
  if (isRunning(id)) abortRun(id);
  deleteSession(id);
  broadcast({ type: 'session_deleted', sessionId: id });
  res.json({ ok: true });
});

app.patch('/api/sessions/:id/messages/:messageId', (req, res) => {
  const sessionId = req.params.id;
  const messageId = req.params.messageId;
  const detail = getSessionDetail(sessionId);
  if (!detail) return res.status(404).json({ error: 'Session not found' });
  const existing = detail.messages.find((m) => m.id === messageId);
  if (!existing) return res.status(404).json({ error: 'Message not found' });
  const content = typeof req.body?.content === 'string' ? req.body.content : null;
  if (content === null) return res.status(400).json({ error: 'content is required' });
  const updated = updateMessage(sessionId, messageId, { content });
  if (!updated) return res.status(404).json({ error: 'Message not found' });
  touchSession(sessionId);
  persistSession(sessionId);
  broadcast({ type: 'message_updated', sessionId, message: updated });
  broadcast({ type: 'session_updated', session: detail.session });
  res.json({ message: updated });
});

app.delete('/api/sessions/:id/messages/:messageId', (req, res) => {
  const sessionId = req.params.id;
  const messageId = req.params.messageId;
  const detail = getSessionDetail(sessionId);
  if (!detail) return res.status(404).json({ error: 'Session not found' });
  const idx = detail.messages.findIndex((m) => m.id === messageId);
  if (idx < 0) return res.status(404).json({ error: 'Message not found' });
  const target = detail.messages[idx];
  // Deleting a user message removes it and everything after it, the same as the mobile app.
  const removed = target.role === 'user' ? detail.messages.slice(idx) : [target];
  const removedIds = new Set(removed.map((m) => m.id));
  detail.messages = detail.messages.filter((m) => !removedIds.has(m.id));
  touchSession(sessionId);
  persistSession(sessionId);
  broadcast({ type: 'messages_deleted', sessionId, messageIds: [...removedIds] });
  broadcast({ type: 'session_updated', session: detail.session });
  res.json({ ok: true, messageIds: [...removedIds] });
});

app.post('/api/sessions/:id/compact', async (req, res) => {
  try {
    const compacted = await compactSession(req.params.id, true);
    res.json({ compacted });
  } catch (e) {
    res.status(500).json({ error: (e as Error).message });
  }
});

app.get('/api/usage', (_req, res) => {
  res.json(loadUsage());
});

// ---------------- tools / prompts ----------------

app.get('/api/tools', (_req, res) => {
  res.json(catalogWithAvailability());
});

// ---------------- connectors (session shared by the browser) ----------------

app.get('/api/connectors/session', async (_req, res) => {
  const state = await refreshConnectorState(true);
  res.json({ ...state, session: publicConnectorSession() });
});

app.post('/api/connectors/session', async (req, res) => {
  try {
    saveConnectorSession((req.body || {}) as Record<string, unknown>);
    const state = await refreshConnectorState(true);
    res.json({ ...state, session: publicConnectorSession() });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.delete('/api/connectors/session', (_req, res) => {
  clearConnectorSession();
  res.json({ ...getConnectorState(), session: publicConnectorSession() });
});

// ---------------- skills ----------------

app.get('/api/skills', (_req, res) => {
  res.json({ skills: listSkillsWithDisabled() });
});

app.post('/api/skills', (req, res) => {
  try {
    const body = req.body as { name?: string; description?: string; instructions?: string; scope?: string; originalName?: string | null; requiredTools?: string[] };
    const scope = body.scope === 'project' ? 'project' : 'global';
    const entry = saveSkill(
      {
        name: String(body.name || ''),
        description: String(body.description || ''),
        instructions: String(body.instructions || ''),
        requiredTools: Array.isArray(body.requiredTools) ? body.requiredTools.map(String) : [],
      },
      scope,
      body.originalName || null,
    );
    res.json(entry);
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.post('/api/skills/import', (req, res) => {
  try {
    const body = req.body as { text?: string; fallbackName?: string; scope?: string };
    const scope = body.scope === 'project' ? 'project' : 'global';
    const text = String(body.text || '');
    if (!text.trim()) return res.status(400).json({ error: 'Skill file is empty.' });
    const parsed = parseSkillText(text, String(body.fallbackName || 'imported-skill').replace(/^.*\//, '').replace(/\.md$/i, ''));
    const entry = saveSkill({ name: parsed.name, description: parsed.description, instructions: parsed.instructions, requiredTools: parsed.requiredTools }, scope, null);
    res.json(entry);
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.post('/api/skills/disabled', (req, res) => {
  try {
    const body = req.body as { name?: string; scope?: string; disabled?: boolean };
    if (!body.name) return res.status(400).json({ error: 'name is required' });
    setSkillDisabled(String(body.name), body.scope === 'project' ? 'project' : 'global', Boolean(body.disabled));
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.delete('/api/skills/:scope/:name', (req, res) => {
  const scope = req.params.scope === 'project' ? 'project' : 'global';
  res.json({ ok: deleteSkill(decodeURIComponent(req.params.name), scope) });
});

// ---------------- subagent definitions ----------------

app.get('/api/agents', (_req, res) => {
  res.json({ agents: listAgentDefinitionsWithDisabled() });
});

app.post('/api/agents', (req, res) => {
  try {
    const body = req.body as {
      name?: string;
      description?: string;
      model?: string;
      provider?: string;
      allowedTools?: string[];
      disallowedTools?: string[];
      prompt?: string;
      disabled?: boolean;
      scope?: string;
      originalName?: string | null;
    };
    const scope = body.scope === 'project' ? 'project' : 'global';
    const entry = saveAgentDefinition(
      {
        name: String(body.name || ''),
        description: String(body.description || ''),
        model: body.model ? String(body.model) : undefined,
        provider: body.provider ? String(body.provider) : undefined,
        allowedTools: Array.isArray(body.allowedTools) ? body.allowedTools.map(String) : [],
        disallowedTools: Array.isArray(body.disallowedTools) ? body.disallowedTools.map(String) : [],
        prompt: String(body.prompt || ''),
        disabled: Boolean(body.disabled),
      },
      scope,
      body.originalName || null,
    );
    res.json(entry);
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.delete('/api/agents/:scope/:name', (req, res) => {
  const scope = req.params.scope === 'project' ? 'project' : 'global';
  res.json({ ok: deleteAgentDefinition(decodeURIComponent(req.params.name), scope) });
});

// ---------------- MCP ----------------

app.get('/api/mcp', (_req, res) => {
  res.json(getMcpState());
});

app.put('/api/mcp/servers', async (req, res) => {
  try {
    const body = req.body as { name?: string; scope?: string; config?: Record<string, unknown> };
    const scope = body.scope === 'project' ? 'project' : 'global';
    const cfg = (body.config || {}) as Record<string, unknown>;
    const headers: Record<string, string> = {};
    if (cfg.headers && typeof cfg.headers === 'object') {
      for (const [k, v] of Object.entries(cfg.headers as Record<string, unknown>)) if (k) headers[k] = String(v);
    }
    const env: Record<string, string> = {};
    if (cfg.env && typeof cfg.env === 'object') {
      for (const [k, v] of Object.entries(cfg.env as Record<string, unknown>)) if (k) env[k] = String(v);
    }
    saveMcpServer(String(body.name || ''), scope, {
      url: cfg.url ? String(cfg.url) : undefined,
      headers: Object.keys(headers).length ? headers : undefined,
      command: cfg.command ? String(cfg.command) : undefined,
      args: Array.isArray(cfg.args) ? cfg.args.map(String) : undefined,
      env: Object.keys(env).length ? env : undefined,
      enabled: cfg.enabled !== false,
      disabledTools: Array.isArray(cfg.disabledTools) ? cfg.disabledTools.map(String) : undefined,
    });
    await reloadMcp();
    res.json(getMcpState());
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.delete('/api/mcp/servers/:name', async (req, res) => {
  const scope = req.query.scope === 'project' ? 'project' : 'global';
  const removed = removeMcpServer(decodeURIComponent(req.params.name), scope);
  await reloadMcp();
  res.json({ ok: removed, ...getMcpState() });
});

app.post('/api/mcp/reload', async (_req, res) => {
  await reloadMcp();
  res.json(getMcpState());
});

// ---------------- GitHub ----------------

app.post('/api/github/test', async (req, res) => {
  try {
    const body = req.body as { token?: string; repo?: string };
    const token = String(body.token || loadConfig().github?.token || process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim();
    if (!token) return res.status(400).json({ ok: false, error: 'Add a GitHub token first.' });
    const userRes = await fetch('https://api.github.com/user', {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'vyme-agent-web' },
      signal: AbortSignal.timeout(15000),
    });
    if (!userRes.ok) return res.status(400).json({ ok: false, error: `GitHub rejected the token (HTTP ${userRes.status}).` });
    const user = (await userRes.json()) as { login?: string };
    let repoInfo = '';
    const repo = String(body.repo || loadConfig().github?.defaultRepo || '').trim();
    if (repo) {
      const slug = repo.replace(/^https?:\/\/github\.com\//i, '').replace(/^git@github\.com:/i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
      if (/^[^/]+\/[^/]+$/.test(slug)) {
        const repoRes = await fetch(`https://api.github.com/repos/${slug}`, {
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'vyme-agent-web' },
          signal: AbortSignal.timeout(15000),
        });
        repoInfo = repoRes.ok ? ` Repository ${slug} is accessible.` : ` Repository ${slug} returned HTTP ${repoRes.status}.`;
      }
    }
    res.json({ ok: true, login: user.login || '', message: `Connected as ${user.login || 'GitHub user'}.${repoInfo}` });
  } catch (e) {
    res.status(502).json({ ok: false, error: (e as Error).message });
  }
});

app.get('/api/prompts', (_req, res) => {
  res.json(listPromptFragments());
});

app.get('/api/prompts/:name(*)', (req, res) => {
  try {
    const name = decodeURIComponent((req.params as unknown as { name: string }).name);
    res.json({ name, content: resolvePrompt(name) });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.put('/api/prompts/:name(*)', (req, res) => {
  try {
    const name = decodeURIComponent((req.params as unknown as { name: string }).name);
    writeCustomPrompt(name, String(req.body?.content ?? ''));
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.delete('/api/prompts/:name(*)', (req, res) => {
  try {
    deleteCustomPrompt(decodeURIComponent((req.params as unknown as { name: string }).name));
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

// ---------------- attachments ----------------

app.post('/api/attachments', (req, res) => {
  try {
    const { name, mimeType, dataUrl } = req.body as { name?: string; mimeType?: string; dataUrl?: string };
    if (!dataUrl) return res.status(400).json({ error: 'dataUrl is required' });
    const m = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl);
    if (!m) return res.status(400).json({ error: 'Invalid data URL' });
    const mime = mimeType || m[1];
    const buf = Buffer.from(m[2], 'base64');
    if (buf.length > 25 * 1024 * 1024) return res.status(413).json({ error: 'File is larger than 25MB' });
    const original = (name || 'attachment').replace(/[^\w.\-() ]+/g, '_').slice(0, 100);
    const fileName = `${Date.now()}_${crypto.randomUUID().slice(0, 6)}_${original}`;
    const abs = path.join(ATTACHMENTS_DIR, fileName);
    fs.writeFileSync(abs, buf);
    res.json({
      id: crypto.randomUUID(),
      name: original,
      path: appPathLabel(abs),
      absPath: abs,
      mimeType: mime,
      sizeBytes: buf.length,
      isImage: mime.startsWith('image/'),
      dataUrl: mime.startsWith('image/') ? dataUrl : undefined,
    });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.get('/api/attachments/raw', (req, res) => {
  try {
    const p = String(req.query.path || '');
    const abs = p.startsWith('/') ? p : resolveToolPath(p);
    // Absolute paths may point anywhere the agent can read (it can work outside the
    // workspace root), so only relative paths are checked against the workspace.
    if (!p.startsWith('/') && !abs.startsWith(VYME_DIR + path.sep) && !isInsideWorkspace(abs)) return res.status(403).end();
    if (!fs.existsSync(abs)) return res.status(404).end();
    // ?download=1 makes the browser save the file instead of showing it.
    if (req.query.download) {
      res.download(abs, path.basename(abs));
      return;
    }
    res.sendFile(abs);
  } catch {
    res.status(400).end();
  }
});

// ---------------- filesystem ----------------

const SKIP_NAMES = new Set(['.git', 'node_modules', 'dist', '.reference', '.next', 'coverage', '.turbo', '.venv', '__pycache__']);

function buildTree(absDir: string, relBase: string, depth: number): FileNode {
  const name = relBase ? path.basename(relBase) : path.basename(getWorkspace());
  const node: FileNode = { name, path: relBase, type: 'dir', children: [] };
  if (depth <= 0) return node;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(absDir, { withFileTypes: true });
  } catch {
    return node;
  }
  const sorted = entries
    .filter((e) => !SKIP_NAMES.has(e.name))
    .sort((a, b) => {
      const ad = a.isDirectory() ? 0 : 1;
      const bd = b.isDirectory() ? 0 : 1;
      if (ad !== bd) return ad - bd;
      return a.name.localeCompare(b.name);
    });
  for (const entry of sorted) {
    if (node.children!.length >= 400) break;
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    const full = path.join(absDir, entry.name);
    if (entry.isDirectory()) {
      node.children!.push(buildTree(full, rel, depth - 1));
    } else if (entry.isFile()) {
      let size = 0;
      try {
        size = fs.statSync(full).size;
      } catch {
        /* ignore */
      }
      node.children!.push({ name: entry.name, path: rel, type: 'file', size });
    }
  }
  return node;
}

app.get('/api/fs/tree', (req, res) => {
  try {
    const rel = String(req.query.path || '').replace(/^\/+/, '');
    const abs = rel ? resolveToolPath(rel) : getWorkspace();
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) return res.status(404).json({ error: 'Directory not found' });
    res.json(buildTree(abs, rel, rel ? 4 : 3));
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

function isProbablyBinary(buf: Buffer): boolean {
  const len = Math.min(buf.length, 8000);
  for (let i = 0; i < len; i++) if (buf[i] === 0) return true;
  return false;
}

app.get('/api/fs/file', (req, res) => {
  try {
    const rel = String(req.query.path || '');
    if (!rel) return res.status(400).json({ error: 'path is required' });
    const abs = resolveToolPath(rel);
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return res.status(404).json({ error: 'File not found' });
    const stat = fs.statSync(abs);
    if (stat.size > 3 * 1024 * 1024) return res.status(413).json({ error: 'File is too large to open in the editor (>3MB)' });
    const buf = fs.readFileSync(abs);
    if (isProbablyBinary(buf)) return res.status(415).json({ error: 'Binary file cannot be opened in the text editor' });
    res.json({ path: rel, absPath: abs, label: appPathLabel(abs), content: buf.toString('utf8'), size: stat.size, mtime: stat.mtimeMs });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.put('/api/fs/file', (req, res) => {
  try {
    const rel = String(req.body?.path || '');
    if (!rel) return res.status(400).json({ error: 'path is required' });
    const abs = resolveToolPath(rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, String(req.body?.content ?? ''), 'utf8');
    res.json({ ok: true, path: rel, label: appPathLabel(abs) });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.post('/api/fs/create', (req, res) => {
  try {
    const rel = String(req.body?.path || '');
    const type = req.body?.type === 'dir' ? 'dir' : 'file';
    if (!rel) return res.status(400).json({ error: 'path is required' });
    const abs = resolveToolPath(rel);
    if (fs.existsSync(abs)) return res.status(409).json({ error: 'It already exists' });
    if (type === 'dir') fs.mkdirSync(abs, { recursive: true });
    else {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, String(req.body?.content ?? ''), 'utf8');
    }
    res.json({ ok: true, path: rel });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.post('/api/fs/rename', (req, res) => {
  try {
    const from = resolveToolPath(String(req.body?.from || ''));
    const to = resolveToolPath(String(req.body?.to || ''));
    if (!fs.existsSync(from)) return res.status(404).json({ error: 'Source not found' });
    if (fs.existsSync(to)) return res.status(409).json({ error: 'Target already exists' });
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.renameSync(from, to);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

app.delete('/api/fs/file', (req, res) => {
  try {
    const abs = resolveToolPath(String(req.query.path || ''));
    if (!fs.existsSync(abs)) return res.status(404).json({ error: 'Not found' });
    fs.rmSync(abs, { recursive: true, force: true });
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: (e as Error).message });
  }
});

// ---------------- git ----------------

async function git(args: string[], timeout = 20000): Promise<{ stdout: string; stderr: string }> {
  const res = await execFileAsync('git', args, { cwd: getWorkspace(), timeout, maxBuffer: 8 * 1024 * 1024 });
  return { stdout: String(res.stdout || ''), stderr: String(res.stderr || '') };
}

async function isGitRepo(): Promise<boolean> {
  try {
    const r = await git(['rev-parse', '--is-inside-work-tree']);
    return r.stdout.trim() === 'true';
  } catch {
    return false;
  }
}

app.get('/api/git/status', async (_req, res) => {
  try {
    if (!(await isGitRepo())) return res.json({ isRepo: false });
    const [statusRes, branchRes] = await Promise.all([
      git(['status', '--porcelain=v1', '-b']),
      git(['branch', '--show-current']).catch(() => ({ stdout: '', stderr: '' })),
    ]);
    const lines = statusRes.stdout.split('\n').filter(Boolean);
    let branch = branchRes.stdout.trim();
    let ahead = 0;
    let behind = 0;
    const files: { path: string; status: string; staged: boolean }[] = [];
    for (const line of lines) {
      if (line.startsWith('##')) {
        const m = /^## ([^.\s]+)/.exec(line);
        if (!branch && m) branch = m[1];
        const am = /ahead (\d+)/.exec(line);
        const bm = /behind (\d+)/.exec(line);
        if (am) ahead = Number(am[1]);
        if (bm) behind = Number(bm[1]);
        continue;
      }
      const index = line[0];
      const worktree = line[1];
      let filePath = line.slice(3).trim();
      if (filePath.includes(' -> ')) filePath = filePath.split(' -> ')[1];
      if (filePath.startsWith('"') && filePath.endsWith('"')) filePath = filePath.slice(1, -1);
      const staged = index !== ' ' && index !== '?';
      const code = worktree !== ' ' ? worktree : index;
      files.push({ path: filePath, status: code, staged });
    }
    // merge staged/unstaged entries for same path: show both? keep distinct but combine if same status.
    const unique = new Map<string, { path: string; status: string; staged: boolean }>();
    for (const f of files) {
      const existing = unique.get(f.path);
      if (existing) existing.staged = existing.staged || f.staged;
      else unique.set(f.path, f);
    }
    res.json({ isRepo: true, branch, ahead, behind, files: Array.from(unique.values()) });
  } catch (e) {
    res.json({ isRepo: false, error: (e as Error).message });
  }
});

app.get('/api/git/diff', async (req, res) => {
  try {
    if (!(await isGitRepo())) return res.json({ diff: '' });
    const file = req.query.path ? String(req.query.path) : undefined;
    const staged = req.query.staged === '1';
    const args = ['diff', '--no-color'];
    if (staged) args.push('--cached');
    if (file) args.push('--', file);
    else args.push('--', '.');
    const r = await git(args);
    res.json({ diff: r.stdout });
  } catch (e) {
    res.json({ diff: '', error: (e as Error).message });
  }
});

app.get('/api/git/log', async (req, res) => {
  try {
    if (!(await isGitRepo())) return res.json({ commits: [] });
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 30));
    const r = await git(['log', `-n${limit}`, '--pretty=format:%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1f%D%x1e']);
    const commits = r.stdout
      .split('\x1e')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((line) => {
        const [hash, shortHash, author, date, message, refs] = line.split('\x1f');
        return { hash, shortHash, author, date, message, refs: refs || '' };
      });
    res.json({ commits });
  } catch (e) {
    res.json({ commits: [], error: (e as Error).message });
  }
});

app.get('/api/git/branches', async (_req, res) => {
  try {
    if (!(await isGitRepo())) return res.json({ current: '', branches: [] });
    const cur = await git(['branch', '--show-current']);
    const all = await git(['branch', '--format=%(refname:short)']);
    res.json({ current: cur.stdout.trim(), branches: all.stdout.split('\n').map((s) => s.trim()).filter(Boolean) });
  } catch (e) {
    res.json({ current: '', branches: [], error: (e as Error).message });
  }
});

app.post('/api/git/commit', async (req, res) => {
  try {
    if (!(await isGitRepo())) return res.status(400).json({ error: 'Not a git repository' });
    const message = String(req.body?.message || '').trim();
    if (!message) return res.status(400).json({ error: 'Commit message is required' });
    await git(['add', '-A']);
    const r = await git(['commit', '-m', message]);
    res.json({ ok: true, output: `${r.stdout}\n${r.stderr}`.trim() });
  } catch (e) {
    const err = e as Error & { stdout?: string; stderr?: string };
    res.status(400).json({ error: `${err.stderr || err.stdout || err.message}`.trim() });
  }
});

app.post('/api/git/checkout', async (req, res) => {
  try {
    const branch = String(req.body?.branch || '').trim();
    if (!branch) return res.status(400).json({ error: 'Branch is required' });
    const r = await git(['checkout', branch]);
    res.json({ ok: true, output: `${r.stdout}\n${r.stderr}`.trim() });
  } catch (e) {
    const err = e as Error & { stderr?: string };
    res.status(400).json({ error: (err.stderr || err.message).trim() });
  }
});

// ---------------- websocket ----------------

wss.on('connection', (ws) => {
  sendTo(ws, { type: 'hello', workspace: getWorkspace(), workspaceName: getWorkspaceName(), configDir: VYME_DIR });
  // Every new or reconnected client gets the live run state so it can resume watching turns
  // that kept running on the server while the browser was disconnected.
  sendTo(ws, { type: 'sync', snapshot: getRunSnapshot() });
  const ownedTerminals = new Set<string>();

  ws.on('message', (raw) => {
    let event: ClientEvent;
    try {
      event = JSON.parse(String(raw)) as ClientEvent;
    } catch {
      return;
    }
    if (!event || typeof event.type !== 'string') return;
    switch (event.type) {
      case 'sync_request': {
        sendTo(ws, { type: 'sync', snapshot: getRunSnapshot() });
        break;
      }
      case 'chat_send': {
        runTurn(event.sessionId, event.text, event.attachments || []).catch((e) => {
          const message = (e as Error).message || 'Agent run failed';
          sendTo(ws, { type: 'agent_done', sessionId: event.sessionId, turnId: '', durationMs: 0, error: message });
        });
        break;
      }
      case 'abort': {
        abortRun(event.sessionId);
        break;
      }
      case 'permission_response': {
        resolvePermissionChoice(event.sessionId, event.requestId, event.choice);
        break;
      }
      case 'question_response': {
        resolveQuestionAnswers(event.sessionId, event.requestId, event.answers);
        break;
      }
      case 'plan_response': {
        resolvePlanApproval(event.sessionId, event.requestId, event.approved);
        break;
      }
      case 'terminal_create': {
        ownedTerminals.add(event.id);
        if (terminalSessions.has(event.id)) {
          const s = terminalSessions.get(event.id)!;
          s.dataHandler = (data) => sendTo(ws, { type: 'terminal_data', id: event.id, data });
          s.exitHandler = (code) => sendTo(ws, { type: 'terminal_exit', id: event.id, code });
          if (s.buffer) sendTo(ws, { type: 'terminal_data', id: event.id, data: s.buffer });
        } else {
          createTerminalSession(event.id, event.cols || 100, event.rows || 30, {
            cwd: event.cwd || getWorkspace(),
            onData: (data) => sendTo(ws, { type: 'terminal_data', id: event.id, data }),
            onExit: (code) => sendTo(ws, { type: 'terminal_exit', id: event.id, code }),
          }).catch((e) => {
            sendTo(ws, { type: 'terminal_data', id: event.id, data: `\r\nFailed to start shell: ${(e as Error).message}\r\n` });
            sendTo(ws, { type: 'terminal_exit', id: event.id, code: 1 });
          });
        }
        break;
      }
      case 'terminal_input': {
        const s = terminalSessions.get(event.id);
        s?.write(event.data);
        break;
      }
      case 'terminal_resize': {
        const s = terminalSessions.get(event.id);
        s?.resize(event.cols, event.rows);
        break;
      }
      case 'terminal_close': {
        ownedTerminals.delete(event.id);
        closeTerminalSession(event.id);
        break;
      }
    }
  });

  ws.on('close', () => {
    for (const id of ownedTerminals) closeTerminalSession(id);
    ownedTerminals.clear();
  });
});

// ---------------- static web ----------------

if (fs.existsSync(path.join(WEB_DIST, 'index.html'))) {
  app.use(express.static(WEB_DIST));
  app.get(/^\/(?!api|ws).*/, (_req, res) => {
    res.sendFile(path.join(WEB_DIST, 'index.html'));
  });
} else if (process.env.NODE_ENV === 'production') {
  console.log('No web build found. Run npm run build, then start the server again.');
}

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Start with another port: vyme --port ${PORT + 1}`);
  } else {
    console.error(`Server error: ${error.message}`);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const shownHost = HOST === '0.0.0.0' || HOST === '::' ? 'localhost' : HOST;
  console.log(`Vyme Agent: http://${shownHost}:${PORT}`);
  if (HOST === '0.0.0.0' || HOST === '::') console.log(`Listening on all interfaces (${HOST}). There is no login, so use this on trusted networks only.`);
  console.log(`Workspace: ${getWorkspace()}${getWorkspaceName() === 'default' ? '' : ` (${getWorkspaceName()})`}`);
  console.log(`Config: ${path.join(VYME_DIR, 'vyme.json')}`);
  // Connect enabled MCP servers for the active workspace in the background.
  void reloadMcp();
});

let shuttingDown = false;
function shutdown(signal: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\nStopping Vyme Agent (${signal})...`);
  try {
    abortAllRuns();
    for (const id of Array.from(terminalSessions.keys())) closeTerminalSession(id);
  } catch {
    /* ignore */
  }
  wss.close();
  server.close(() => process.exit(0));
  // Do not wait forever for open sockets.
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', () => shutdown('Ctrl+C'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

export { updateConfig };
