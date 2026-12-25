import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { McpScope, McpServerConfig, McpServerEntry, McpServerStatus } from '../shared/types.js';
import type { ToolDef } from './tools.js';
import { VYME_DIR, getWorkspace, getWorkspaceName } from './config.js';
import { broadcast } from './hub.js';

const GLOBAL_FILE = path.join(VYME_DIR, 'mcp.json');
const NAME_RE = /^[a-zA-Z0-9_-]+$/;

type ToolRegistrar = (tools: ToolDef[]) => void;
let toolRegistrar: ToolRegistrar | null = null;

export function setMcpToolRegistrar(fn: ToolRegistrar): void {
  toolRegistrar = fn;
}

interface McpConfigFile {
  mcpServers?: Record<string, McpServerConfig>;
}

interface RemoteTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

class McpClient {
  name: string;
  cfg: McpServerConfig;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private stdoutBuf = '';
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private sessionId: string | null = null;
  tools: RemoteTool[] = [];

  constructor(name: string, cfg: McpServerConfig) {
    this.name = name;
    this.cfg = cfg;
  }

  private isStdio(): boolean {
    return Boolean(this.cfg.command && this.cfg.command.trim());
  }

  async connect(): Promise<void> {
    if (this.isStdio()) this.startStdio();
    await this.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'vyme-agent-web', version: '0.1.0' },
    }, 20000);
    this.notify('notifications/initialized', {});
    const result = await this.request('tools/list', {}, 20000);
    this.tools = Array.isArray(result?.tools)
      ? (result.tools as RemoteTool[]).filter((t) => t && typeof t.name === 'string')
      : [];
  }

  private startStdio(): void {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v != null) env[k] = v;
    for (const [k, v] of Object.entries(this.cfg.env || {})) env[k] = String(v);
    const proc = spawn(this.cfg.command!.trim(), (this.cfg.args || []).map(String), {
      cwd: getWorkspace(),
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });
    this.proc = proc;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => this.onStdout(chunk));
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', () => {
      /* ignore stderr noise */
    });
    proc.on('error', (err) => this.failAll(new Error(`Failed to start MCP server: ${err.message}`)));
    proc.on('exit', (code) => {
      this.failAll(new Error(`MCP server exited${code != null ? ` with code ${code}` : ''}`));
    });
  }

  private onStdout(chunk: string): void {
    this.stdoutBuf += chunk;
    // Content-Length framed messages (older MCP stdio transport).
    while (true) {
      const trimmedStart = this.stdoutBuf.replace(/^\s+/, '');
      if (trimmedStart.toLowerCase().startsWith('content-length:')) {
        const headerEnd = trimmedStart.indexOf('\r\n\r\n');
        const altEnd = trimmedStart.indexOf('\n\n');
        const sepLen = headerEnd >= 0 ? 4 : altEnd >= 0 ? 2 : -1;
        const sepIdx = headerEnd >= 0 ? headerEnd : altEnd;
        if (sepIdx < 0) return;
        const header = trimmedStart.slice(0, sepIdx);
        const lenMatch = /content-length:\s*(\d+)/i.exec(header);
        if (!lenMatch) {
          this.stdoutBuf = trimmedStart.slice(sepIdx + sepLen);
          continue;
        }
        const len = Number(lenMatch[1]);
        const bodyStart = sepIdx + sepLen;
        if (trimmedStart.length < bodyStart + len) {
          this.stdoutBuf = trimmedStart;
          return;
        }
        const body = trimmedStart.slice(bodyStart, bodyStart + len);
        this.stdoutBuf = trimmedStart.slice(bodyStart + len);
        this.handleMessage(body);
        continue;
      }
      const nl = this.stdoutBuf.indexOf('\n');
      if (nl < 0) return;
      const line = this.stdoutBuf.slice(0, nl).trim();
      this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
      if (line) this.handleMessage(line);
    }
  }

  private handleMessage(raw: string): void {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (msg && typeof msg.id === 'number' && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id)!;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
      else p.resolve(msg.result);
    }
  }

  private failAll(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }

  private writeJson(payload: unknown): void {
    if (!this.proc || this.proc.killed || !this.proc.stdin.writable) throw new Error('MCP stdio transport is closed');
    this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  private async postHttp(payload: unknown, timeoutMs: number): Promise<any> {
    if (!this.cfg.url) throw new Error('MCP server URL is missing');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('MCP request timed out')), timeoutMs);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...(this.cfg.headers || {}),
      };
      if (this.sessionId) headers['mcp-session-id'] = this.sessionId;
      const res = await fetch(this.cfg.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const sid = res.headers.get('mcp-session-id');
      if (sid) this.sessionId = sid;
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}${text ? `: ${text.slice(0, 300)}` : ''}`);
      if (!text.trim()) return null;
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('text/event-stream')) {
        let last: any = null;
        for (const line of text.split(/\r?\n/)) {
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (!data) continue;
          try {
            last = JSON.parse(data);
          } catch {
            /* ignore */
          }
        }
        return last;
      }
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private async request(method: string, params: Record<string, unknown>, timeoutMs = 30000): Promise<any> {
    if (!this.isStdio()) {
      const id = this.nextId++;
      const resp = await this.postHttp({ jsonrpc: '2.0', id, method, params }, timeoutMs);
      if (resp && resp.error) throw new Error(resp.error.message || JSON.stringify(resp.error));
      return resp?.result;
    }
    const id = this.nextId++;
    const result = await new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.writeJson({ jsonrpc: '2.0', id, method, params });
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e as Error);
      }
    });
    return result;
  }

  private notify(method: string, params: Record<string, unknown>): void {
    if (this.isStdio()) {
      try {
        this.writeJson({ jsonrpc: '2.0', method, params });
      } catch {
        /* ignore */
      }
    } else {
      void this.postHttp({ jsonrpc: '2.0', method, params }, 10000).catch(() => {
        /* ignore */
      });
    }
  }

  async callTool(remoteName: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    const result = await this.request('tools/call', { name: remoteName, arguments: args }, 180000);
    const content = Array.isArray(result?.content) ? result.content : [];
    const parts: string[] = [];
    for (const part of content) {
      if (part?.type === 'text' && typeof part.text === 'string') parts.push(part.text);
      else if (part?.type === 'resource' && typeof part?.resource?.text === 'string') parts.push(part.resource.text);
      else if (part) parts.push(JSON.stringify(part));
    }
    const text = parts.join('\n') || (typeof result === 'string' ? result : JSON.stringify(result ?? null));
    return { text, isError: Boolean(result?.isError) };
  }

  close(): void {
    this.failAll(new Error('MCP client closed'));
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        /* ignore */
      }
      this.proc = null;
    }
  }
}

// ---------------- config files ----------------

function scopeFile(scope: McpScope): string {
  return scope === 'global' ? GLOBAL_FILE : path.join(getWorkspace(), '.vyme', 'mcp.json');
}

function readScope(scope: McpScope): Record<string, McpServerConfig> {
  const file = scopeFile(scope);
  try {
    if (!fs.existsSync(file)) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as McpConfigFile;
    const servers = parsed?.mcpServers;
    if (!servers || typeof servers !== 'object') return {};
    const out: Record<string, McpServerConfig> = {};
    for (const [name, cfg] of Object.entries(servers)) {
      if (!cfg || typeof cfg !== 'object') continue;
      out[name] = {
        url: cfg.url ? String(cfg.url) : undefined,
        headers: cfg.headers && typeof cfg.headers === 'object' ? Object.fromEntries(Object.entries(cfg.headers).map(([k, v]) => [k, String(v)])) : undefined,
        command: cfg.command ? String(cfg.command) : undefined,
        args: Array.isArray(cfg.args) ? cfg.args.map(String) : undefined,
        env: cfg.env && typeof cfg.env === 'object' ? Object.fromEntries(Object.entries(cfg.env).map(([k, v]) => [k, String(v)])) : undefined,
        enabled: cfg.enabled !== false,
        disabledTools: Array.isArray(cfg.disabledTools) ? cfg.disabledTools.map(String) : undefined,
      };
    }
    return out;
  } catch {
    return {};
  }
}

function writeScope(scope: McpScope, servers: Record<string, McpServerConfig>): void {
  const file = scopeFile(scope);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ mcpServers: servers }, null, 2), 'utf8');
}

/** Effective servers: project overrides global on matching names. */
export function listMcpServers(): McpServerEntry[] {
  const byName = new Map<string, McpServerEntry>();
  for (const [name, config] of Object.entries(readScope('global'))) byName.set(name, { name, scope: 'global', config });
  for (const [name, config] of Object.entries(readScope('project'))) byName.set(name, { name, scope: 'project', config });
  return Array.from(byName.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export function saveMcpServer(nameInput: string, scope: McpScope, config: McpServerConfig): void {
  const name = nameInput.trim();
  if (!NAME_RE.test(name)) throw new Error('Server name must use ASCII letters, numbers, underscores or hyphens only.');
  const isStdio = Boolean(config.command && config.command.trim());
  if (!isStdio && !(config.url && /^https?:\/\//i.test(config.url.trim()))) {
    throw new Error('Add a command (stdio) or an http(s) URL.');
  }
  const servers = readScope(scope);
  servers[name] = {
    ...config,
    url: config.url?.trim() || undefined,
    command: config.command?.trim() || undefined,
    enabled: config.enabled !== false,
  };
  writeScope(scope, servers);
}

export function removeMcpServer(name: string, scope: McpScope): boolean {
  const servers = readScope(scope);
  if (!(name in servers)) return false;
  delete servers[name];
  writeScope(scope, servers);
  return true;
}

// ---------------- runtime ----------------

const activeClients = new Map<string, McpClient>();
let statuses: McpServerStatus[] = [];
let reloadPromise: Promise<void> = Promise.resolve();

export function getMcpStatuses(): McpServerStatus[] {
  return statuses;
}

export function getMcpState(): { servers: (McpServerEntry & { status: McpServerStatus })[]; statuses: McpServerStatus[] } {
  const entries = listMcpServers();
  const byName = new Map(statuses.map((s) => [s.name, s]));
  return {
    servers: entries.map((e) => ({
      ...e,
      status:
        byName.get(e.name) ||
        ({ name: e.name, scope: e.scope, state: e.config.enabled === false ? 'disabled' : 'failed', toolCount: 0, tools: [], error: 'Not connected' } as McpServerStatus),
    })),
    statuses,
  };
}

function publishStatuses(): void {
  broadcast({ type: 'mcp_status', statuses });
}

function teardown(): void {
  for (const [, client] of activeClients) client.close();
  activeClients.clear();
  toolRegistrar?.([]);
}

function buildToolDefsFor(name: string, client: McpClient, cfg: McpServerConfig): ToolDef[] {
  const disabled = new Set((cfg.disabledTools || []).map((t) => t.toLowerCase()));
  const defs: ToolDef[] = [];
  for (const tool of client.tools) {
    if (disabled.has(tool.name.toLowerCase())) continue;
    const safeTool = tool.name.replace(/[^a-zA-Z0-9_-]/g, '_');
    const toolName = `mcp__${name}__${safeTool}`;
    defs.push({
      name: toolName,
      description: `${tool.description || `MCP tool ${tool.name} from server ${name}.`} (MCP server: ${name})`,
      parameters: tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object', properties: {} },
      permission: 'ask',
      readOnlySafe: false,
      buildPermission: (args) => ({
        title: `Confirm MCP tool ${tool.name}`,
        summary: `AI requests MCP tool "${tool.name}" from server ${name}`,
        details: JSON.stringify(args, null, 2).slice(0, 1500),
        argsPreview: JSON.stringify(args, null, 2).slice(0, 1500),
        patterns: [toolName],
        rememberable: true,
      }),
      execute: async (args) => {
        const c = activeClients.get(name);
        if (!c) {
          return {
            result: JSON.stringify({ status: 'error', message: `MCP server "${name}" is not connected.`, code: 'MCP_NOT_CONNECTED' }),
            isError: true,
          };
        }
        try {
          const out = await c.callTool(tool.name, args);
          if (out.isError) {
            return { result: JSON.stringify({ status: 'error', message: out.text, code: 'MCP_TOOL_ERROR' }), isError: true };
          }
          return { result: JSON.stringify({ status: 'success', data: { output: out.text } }) };
        } catch (e) {
          return { result: JSON.stringify({ status: 'error', message: `MCP tool failed: ${(e as Error).message}`, code: 'MCP_CALL_FAILED' }), isError: true };
        }
      },
    });
  }
  return defs;
}

async function reloadInternal(): Promise<void> {
  const key = `${getWorkspaceName()}|${getWorkspace()}`;
  void key;
  const entries = listMcpServers();
  teardown();
  statuses = entries.map((e) => ({
    name: e.name,
    scope: e.scope,
    state: e.config.enabled === false ? 'disabled' : 'connecting',
    toolCount: 0,
    tools: [],
  }));
  publishStatuses();
  const results = await Promise.all(
    entries.map(async (entry): Promise<{ status: McpServerStatus; client?: McpClient }> => {
      if (entry.config.enabled === false) {
        return { status: { name: entry.name, scope: entry.scope, state: 'disabled', toolCount: 0, tools: [] } };
      }
      const client = new McpClient(entry.name, entry.config);
      try {
        await client.connect();
        activeClients.set(entry.name, client);
        const disabled = new Set((entry.config.disabledTools || []).map((t) => t.toLowerCase()));
        const enabled = client.tools.filter((t) => !disabled.has(t.name.toLowerCase()));
        return {
          status: {
            name: entry.name,
            scope: entry.scope,
            state: 'connected',
            toolCount: enabled.length,
            tools: enabled.map((t) => t.name),
          },
          client,
        };
      } catch (e) {
        client.close();
        return {
          status: {
            name: entry.name,
            scope: entry.scope,
            state: 'failed',
            toolCount: 0,
            tools: [],
            error: (e as Error).message || 'Connection failed',
          },
        };
      }
    }),
  );
  statuses = results.map((r) => r.status);
  const toolDefs: ToolDef[] = [];
  for (const entry of entries) {
    const client = activeClients.get(entry.name);
    if (client) toolDefs.push(...buildToolDefsFor(entry.name, client, entry.config));
  }
  toolRegistrar?.(toolDefs);
  publishStatuses();
}

/** Reconnect all enabled MCP servers for the active workspace. */
export function reloadMcp(): Promise<void> {
  reloadPromise = reloadPromise.then(reloadInternal, reloadInternal);
  return reloadPromise;
}

export function shutdownMcp(): void {
  teardown();
  statuses = [];
}
