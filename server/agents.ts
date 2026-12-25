import fs from 'node:fs';
import path from 'node:path';
import type { AgentDefinitionEntry, SkillScope } from '../shared/types.js';
import { VYME_DIR, appPathLabel, getWorkspace } from './config.js';

const AGENTS_ROOT = path.join(VYME_DIR, 'agents');
const MAX_DESC = 300;

export function agentsRoot(scope: SkillScope): string {
  return scope === 'global' ? AGENTS_ROOT : path.join(getWorkspace(), '.vyme', 'agents');
}

function unquote(v: string): string {
  return v.trim().replace(/^["']|["']$/g, '');
}

function parseList(value: string): string[] {
  return value
    .trim()
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((s) => unquote(s))
    .filter(Boolean);
}

function parseAgentText(text: string, fallbackName: string): Omit<AgentDefinitionEntry, 'scope' | 'filePath'> {
  const normalized = text.replace(/\r\n/g, '\n');
  let front = '';
  let body = normalized;
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(normalized);
  if (match) {
    front = match[1];
    body = normalized.slice(match[0].length);
  }
  let name = fallbackName;
  let description = '';
  let model: string | undefined;
  let provider: string | undefined;
  let allowedTools: string[] = [];
  let disallowedTools: string[] = [];
  let disabled = false;
  for (const line of front.split('\n')) {
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line.trim());
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2];
    if (key === 'name' && unquote(value)) name = unquote(value);
    else if (key === 'description') description = unquote(value).slice(0, MAX_DESC);
    else if (key === 'model') model = unquote(value) || undefined;
    else if (key === 'provider' || key === 'providerid' || key === 'provider_id') provider = unquote(value) || undefined;
    else if (key === 'tools' || key === 'allowed_tools' || key === 'allowedtools') allowedTools = parseList(value);
    else if (key === 'disallowed_tools' || key === 'disallowedtools' || key === 'disallowed') disallowedTools = parseList(value);
    else if (key === 'disabled' || key === 'enabled') {
      const v = unquote(value).toLowerCase();
      disabled = key === 'disabled' ? v === 'true' : v === 'false';
    }
  }
  return { name, description, model, provider, allowedTools, disallowedTools, prompt: body.trim(), disabled };
}

function q(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s*\n\s*/g, ' ').trim()}"`;
}

function serializeAgent(def: Omit<AgentDefinitionEntry, 'scope' | 'filePath'>): string {
  const lines = ['---', `name: ${q(def.name)}`, `description: ${q(def.description || '')}`];
  if (def.provider) lines.push(`provider: ${q(def.provider)}`);
  if (def.model) lines.push(`model: ${q(def.model)}`);
  if (def.allowedTools?.length) lines.push(`tools: [${def.allowedTools.join(', ')}]`);
  if (def.disallowedTools?.length) lines.push(`disallowed_tools: [${def.disallowedTools.join(', ')}]`);
  if (def.disabled) lines.push('disabled: true');
  lines.push('---');
  return `${lines.join('\n')}\n${(def.prompt || '').trim()}\n`;
}

function validName(name: string): boolean {
  return /^[a-zA-Z0-9_-]{1,64}$/.test(name);
}

function readScopeAgents(scope: SkillScope): AgentDefinitionEntry[] {
  const root = agentsRoot(scope);
  if (!fs.existsSync(root)) return [];
  const out: AgentDefinitionEntry[] = [];
  for (const f of fs.readdirSync(root, { withFileTypes: true })) {
    if (!f.isFile() || !f.name.toLowerCase().endsWith('.md')) continue;
    const file = path.join(root, f.name);
    try {
      const parsed = parseAgentText(fs.readFileSync(file, 'utf8'), f.name.replace(/\.md$/i, ''));
      out.push({ ...parsed, scope, filePath: appPathLabel(file) });
    } catch {
      /* ignore */
    }
  }
  return out;
}

/** All definitions, project overrides global with the same name. */
export function listAgentDefinitions(): AgentDefinitionEntry[] {
  const byName = new Map<string, AgentDefinitionEntry>();
  for (const d of readScopeAgents('global')) byName.set(d.name.toLowerCase(), d);
  for (const d of readScopeAgents('project')) byName.set(d.name.toLowerCase(), d);
  return Array.from(byName.values()).sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

/** Both scopes, kept separate for the settings page. */
export function listAgentDefinitionsWithDisabled(): AgentDefinitionEntry[] {
  const project = readScopeAgents('project');
  const projectNames = new Set(project.map((d) => d.name.toLowerCase()));
  const global = readScopeAgents('global').filter((d) => !projectNames.has(d.name.toLowerCase()));
  return [...project, ...global].sort((a, b) => a.scope.localeCompare(b.scope) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

export function findAgentDefinition(name: string): AgentDefinitionEntry | null {
  const lower = name.trim().toLowerCase();
  if (!lower) return null;
  return listAgentDefinitions().find((d) => d.name.toLowerCase() === lower) || null;
}

export function formatSubagentsList(): string {
  const defs = listAgentDefinitions().filter((d) => !d.disabled);
  if (defs.length === 0) return '(none installed)';
  return defs.map((d) => `- ${d.name}: ${d.description || '(no description)'}${d.model ? ` (model: ${d.model})` : ''}`).join('\n');
}

export function saveAgentDefinition(
  form: { name: string; description: string; model?: string; provider?: string; allowedTools?: string[]; disallowedTools?: string[]; prompt: string; disabled?: boolean },
  scope: SkillScope,
  originalName?: string | null,
): AgentDefinitionEntry {
  const name = form.name.trim();
  if (!validName(name)) throw new Error('INVALID_NAME: Use letters, numbers, dashes or underscores (max 64).');
  if (!form.prompt.trim()) throw new Error('EMPTY_PROMPT: Subagent instructions cannot be empty.');
  const existing = readScopeAgents(scope);
  const keeping = originalName != null && originalName.toLowerCase() === name.toLowerCase();
  if (!keeping && existing.some((d) => d.name.toLowerCase() === name.toLowerCase())) {
    throw new Error('NAME_CONFLICT: A subagent with this name already exists in this scope.');
  }
  const root = agentsRoot(scope);
  fs.mkdirSync(root, { recursive: true });
  const original = originalName ? existing.find((d) => d.name.toLowerCase() === originalName.toLowerCase()) : undefined;
  let file = original ? path.join(root, path.basename(original.filePath)) : path.join(root, `${name}.md`);
  if (!original && fs.existsSync(file)) {
    // overwrite same file only if it is not a different named definition; name conflict checked above
  }
  fs.writeFileSync(
    file,
    serializeAgent({
      name,
      description: form.description || '',
      model: form.model?.trim() || undefined,
      provider: form.provider?.trim() || undefined,
      allowedTools: form.allowedTools || [],
      disallowedTools: form.disallowedTools || [],
      prompt: form.prompt,
      disabled: Boolean(form.disabled),
    }),
    'utf8',
  );
  const entry = readScopeAgents(scope).find((d) => d.name.toLowerCase() === name.toLowerCase());
  if (!entry) throw new Error('IO_FAILED: Definition was written but could not be read back.');
  return entry;
}

export function deleteAgentDefinition(name: string, scope: SkillScope): boolean {
  const root = path.resolve(agentsRoot(scope));
  const entry = readScopeAgents(scope).find((d) => d.name.toLowerCase() === name.toLowerCase());
  if (!entry) return false;
  const abs = path.resolve(root, path.basename(entry.filePath));
  const rel = path.relative(root, abs);
  if (rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(abs)) return false;
  fs.unlinkSync(abs);
  return true;
}
