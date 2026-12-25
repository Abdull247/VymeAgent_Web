import fs from 'node:fs';
import path from 'node:path';
import type { SkillEntry, SkillScope } from '../shared/types.js';
import { SKILLS_DIR, VYME_DIR, appPathLabel, getWorkspace } from './config.js';

const CONFIG_FILE = path.join(VYME_DIR, 'skills.json');
const MAX_DESC = 250;

interface SkillConfigFile {
  disabled: { global: string[]; project: string[] };
}

function loadConfig(): SkillConfigFile {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')) as Partial<SkillConfigFile>;
      return {
        disabled: {
          global: Array.isArray(raw.disabled?.global) ? raw.disabled.global.map((s) => String(s).toLowerCase()) : [],
          project: Array.isArray(raw.disabled?.project) ? raw.disabled.project.map((s) => String(s).toLowerCase()) : [],
        },
      };
    }
  } catch {
    /* ignore */
  }
  return { disabled: { global: [], project: [] } };
}

function saveConfig(cfg: SkillConfigFile): void {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
}

export function skillsRoot(scope: SkillScope): string {
  return scope === 'global' ? SKILLS_DIR : path.join(getWorkspace(), '.vyme', 'skills');
}

function unquote(v: string): string {
  return v.trim().replace(/^["']|["']$/g, '');
}

export interface ParsedSkillFile {
  name: string;
  description: string;
  requiredTools: string[];
  instructions: string;
}

export function parseSkillText(text: string, fallbackName: string): ParsedSkillFile {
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
  let requiredTools: string[] = [];
  for (const line of front.split('\n')) {
    const m = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line.trim());
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2];
    if (key === 'name' && unquote(value)) name = unquote(value);
    else if (key === 'description') description = unquote(value).slice(0, MAX_DESC);
    else if (key === 'required_tools') {
      const inner = value.trim().replace(/^\[|\]$/g, '');
      requiredTools = inner
        .split(',')
        .map((s) => unquote(s))
        .filter(Boolean);
    }
  }
  return { name, description, requiredTools, instructions: body.trim() };
}

function quoteYaml(value: string): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\s*\n\s*/g, ' ').trim();
  return `"${escaped}"`;
}

export function serializeSkill(skill: { name: string; description: string; requiredTools?: string[]; instructions: string }): string {
  const lines = ['---', `name: ${quoteYaml(skill.name)}`, `description: ${quoteYaml(skill.description)}`];
  if (skill.requiredTools && skill.requiredTools.length) lines.push(`required_tools: [${skill.requiredTools.join(', ')}]`);
  lines.push('---');
  return `${lines.join('\n')}\n${skill.instructions.trim()}\n`;
}

function readScopeSkills(scope: SkillScope): SkillEntry[] {
  const root = skillsRoot(scope);
  if (!fs.existsSync(root)) return [];
  const disabled = loadConfig().disabled[scope];
  const result: SkillEntry[] = [];
  let dirs: fs.Dirent[];
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of dirs) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    let file: string | null = null;
    try {
      const files = fs.readdirSync(dir);
      const fname = files.find((f) => f.toLowerCase() === 'skill.md') || files.find((f) => f.toLowerCase() === 'claude.md');
      if (fname) file = path.join(dir, fname);
    } catch {
      continue;
    }
    if (!file) continue;
    try {
      const parsed = parseSkillText(fs.readFileSync(file, 'utf8'), entry.name);
      result.push({
        ...parsed,
        scope,
        disabled: disabled.includes(parsed.name.toLowerCase()),
        dirPath: appPathLabel(dir),
      });
    } catch {
      /* ignore unreadable skill */
    }
  }
  return result;
}

/** All skills from both scopes; project skills override global ones with the same name. */
export function listSkills(): SkillEntry[] {
  const byName = new Map<string, SkillEntry>();
  for (const s of readScopeSkills('global')) byName.set(s.name.toLowerCase(), s);
  for (const s of readScopeSkills('project')) byName.set(s.name.toLowerCase(), s);
  return Array.from(byName.values()).sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

export function listSkillsWithDisabled(): SkillEntry[] {
  // Same as listSkills, but keep both scopes visible for the settings page.
  const byKey = new Map<string, SkillEntry>();
  for (const s of readScopeSkills('global')) byKey.set(`global:${s.name.toLowerCase()}`, s);
  for (const s of readScopeSkills('project')) byKey.set(`project:${s.name.toLowerCase()}`, s);
  for (const s of readScopeSkills('global')) {
    const overridden = byKey.has(`project:${s.name.toLowerCase()}`);
    if (overridden) byKey.delete(`global:${s.name.toLowerCase()}`);
  }
  return Array.from(byKey.values()).sort((a, b) => a.scope.localeCompare(b.scope) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

export function getSkill(name: string): SkillEntry | null {
  if (!name) return null;
  const lower = name.toLowerCase();
  const all = listSkills();
  return all.find((s) => s.name.toLowerCase() === lower) || all.find((s) => s.name.toLowerCase() === lower.replace(/\s+/g, '-')) || null;
}

/** Instructions for enabled skills only (used by loadSkill). */
export function loadSkillInstructions(name: string): { name: string; description: string; content: string } | null {
  const skill = getSkill(name);
  if (!skill || skill.disabled) return null;
  return { name: skill.name, description: skill.description, content: skill.instructions };
}

export function formatSkillsList(): string {
  const skills = listSkills().filter((s) => !s.disabled);
  if (skills.length === 0) return '(none installed)';
  return skills.map((s) => `- ${s.name}: ${s.description || '(no description)'}`).join('\n');
}

export function isValidSkillName(name: string): boolean {
  if (!name || name.length > 64 || name === '.' || name === '..') return false;
  return !/[\\/:*?"<>|]/.test(name) && !/[\u0000-\u001f]/.test(name);
}

export function saveSkill(
  form: { name: string; description: string; instructions: string; requiredTools?: string[] },
  scope: SkillScope,
  originalName?: string | null,
): SkillEntry {
  const name = form.name.trim();
  if (!isValidSkillName(name)) throw new Error('INVALID_NAME: Skill name is empty, too long, or contains invalid characters.');
  if (!form.instructions.trim()) throw new Error('EMPTY_INSTRUCTIONS: Skill instructions cannot be empty.');
  const all = listSkillsWithDisabled();
  const sameScope = all.filter((s) => s.scope === scope);
  const keeping = originalName != null && originalName.toLowerCase() === name.toLowerCase();
  if (!keeping && sameScope.some((s) => s.name.toLowerCase() === name.toLowerCase())) {
    throw new Error('NAME_CONFLICT: A skill with this name already exists in this scope.');
  }
  const existingDirEntry = originalName ? sameScope.find((s) => s.name.toLowerCase() === originalName.toLowerCase()) : undefined;
  const root = skillsRoot(scope);
  let dir = existingDirEntry ? path.join(root, path.basename(existingDirEntry.dirPath)) : path.join(root, name);
  if (!existingDirEntry && fs.existsSync(dir)) {
    // Directory exists without a skill file; reuse it.
  }
  fs.mkdirSync(dir, { recursive: true });
  let target = path.join(dir, 'SKILL.md');
  for (const f of fs.readdirSync(dir)) {
    if (f.toLowerCase() === 'skill.md' || f.toLowerCase() === 'claude.md') {
      target = path.join(dir, f);
      break;
    }
  }
  fs.writeFileSync(target, serializeSkill({ ...form, name }), 'utf8');
  const entry = listSkillsWithDisabled().find((s) => s.scope === scope && s.name.toLowerCase() === name.toLowerCase());
  if (!entry) throw new Error('IO_FAILED: Skill was written but could not be read back.');
  return entry;
}

export function setSkillDisabled(name: string, scope: SkillScope, disabled: boolean): void {
  const cfg = loadConfig();
  const list = cfg.disabled[scope];
  const lower = name.toLowerCase();
  const rest = list.filter((n) => n !== lower);
  if (disabled) rest.push(lower);
  cfg.disabled[scope] = rest;
  saveConfig(cfg);
}

export function deleteSkill(name: string, scope: SkillScope): boolean {
  const root = path.resolve(skillsRoot(scope));
  const entry = readScopeSkills(scope).find((s) => s.name.toLowerCase() === name.toLowerCase());
  if (!entry) return false;
  const absEntryDir = path.resolve(root, path.basename(entry.dirPath));
  const rel = path.relative(root, absEntryDir);
  if (rel.startsWith('..') || path.isAbsolute(rel) || !fs.existsSync(absEntryDir)) return false;
  const hasInstruction = fs
    .readdirSync(absEntryDir)
    .some((f) => f.toLowerCase() === 'skill.md' || f.toLowerCase() === 'claude.md');
  if (!hasInstruction) return false;
  fs.rmSync(absEntryDir, { recursive: true, force: true });
  setSkillDisabled(name, scope, false);
  return true;
}
