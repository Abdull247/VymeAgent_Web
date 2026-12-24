import fs from 'node:fs';
import path from 'node:path';
import type { AgentMode, AppMode } from '../shared/types.js';
import { ASSETS_DIR, CUSTOM_PROMPTS_DIR, MEMORY_DIR, SKILLS_DIR, VYME_DIR, getWorkspace } from './config.js';

const PROMPTS_DIR = path.join(ASSETS_DIR, 'prompts');

function safeName(name: string): string {
  if (!/^[a-zA-Z0-9_.\-/]+$/.test(name) || name.includes('..')) throw new Error('Invalid prompt name');
  return name;
}

export function resolvePrompt(name: string): string {
  const rel = safeName(name);
  const custom = path.join(CUSTOM_PROMPTS_DIR, rel);
  if (fs.existsSync(custom) && fs.statSync(custom).isFile()) return fs.readFileSync(custom, 'utf8');
  const builtin = path.join(PROMPTS_DIR, rel);
  if (fs.existsSync(builtin)) return fs.readFileSync(builtin, 'utf8');
  return '';
}

export function writeCustomPrompt(name: string, content: string): void {
  const rel = safeName(name);
  const custom = path.join(CUSTOM_PROMPTS_DIR, rel);
  fs.mkdirSync(path.dirname(custom), { recursive: true });
  fs.writeFileSync(custom, content, 'utf8');
}

export function deleteCustomPrompt(name: string): void {
  const rel = safeName(name);
  const custom = path.join(CUSTOM_PROMPTS_DIR, rel);
  if (fs.existsSync(custom)) fs.unlinkSync(custom);
}

export interface PromptFragment {
  name: string;
  title: string;
  source: 'builtin' | 'custom';
  overridden: boolean;
  content: string;
}

export function listPromptFragments(): PromptFragment[] {
  const names = new Set<string>();
  const walk = (dir: string, prefix = '') => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(dir, entry.name), `${prefix}${entry.name}/`);
      else if (entry.name.endsWith('.md')) names.add(`${prefix}${entry.name}`);
    }
  };
  walk(PROMPTS_DIR);
  walk(CUSTOM_PROMPTS_DIR);
  return Array.from(names)
    .sort()
    .map((name) => {
      const customPath = path.join(CUSTOM_PROMPTS_DIR, name);
      const builtinPath = path.join(PROMPTS_DIR, name);
      const overridden = fs.existsSync(customPath);
      return {
        name,
        title: name.replace(/\.md$/, ''),
        source: overridden ? 'custom' : 'builtin',
        overridden,
        content: overridden ? fs.readFileSync(customPath, 'utf8') : fs.existsSync(builtinPath) ? fs.readFileSync(builtinPath, 'utf8') : '',
      };
    });
}

function stripLeadingComment(text: string): string {
  return text.replace(/^\s*<!--[\s\S]*?-->\s*/, '').trim();
}

const LEADING_COMMENT = /^\s*<!--[\s\S]*?-->\s*/;

function listSkillFiles(): { name: string; description: string; body: string; path: string }[] {
  const roots = [path.join(SKILLS_DIR), path.join(getWorkspace(), '.vyme', 'skills')];
  const results: { name: string; description: string; body: string; path: string }[] = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const skillFile = path.join(root, entry.name, 'SKILL.md');
      if (!fs.existsSync(skillFile)) continue;
      try {
        const raw = fs.readFileSync(skillFile, 'utf8');
        const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
        let name = entry.name;
        let description = '';
        let body = raw;
        if (match) {
          const fm = match[1];
          const nameMatch = /^name:\s*(.+)$/m.exec(fm);
          const descMatch = /^description:\s*(.+)$/m.exec(fm);
          if (nameMatch) name = nameMatch[1].trim().replace(/^["']|["']$/g, '');
          if (descMatch) description = descMatch[1].trim().replace(/^["']|["']$/g, '');
          body = raw.slice(match[0].length).trim();
        }
        results.push({ name, description, body, path: skillFile });
      } catch {
        /* ignore */
      }
    }
  }
  return results;
}

export function getSkill(name: string): { name: string; description: string; body: string; path: string } | null {
  if (!name) return null;
  const lower = name.toLowerCase();
  const all = listSkillFiles();
  return (
    all.find((s) => s.name.toLowerCase() === lower) ||
    all.find((s) => s.name.toLowerCase().includes(lower) || lower.includes(s.name.toLowerCase())) ||
    null
  );
}

function formatSkills(): string {
  const skills = listSkillFiles();
  if (skills.length === 0) return '(none installed)';
  return skills.map((s) => `- ${s.name}: ${s.description || '(no description)'}`).join('\n');
}

function readProjectRules(): string | null {
  for (const file of ['AGENTS.md', 'CLAUDE.md']) {
    const p = path.join(getWorkspace(), file);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) {
      try {
        const text = fs.readFileSync(p, 'utf8');
        if (text.trim()) {
          return text.length > 32000 ? `${text.slice(0, 32000)}\n… (${file} too long, truncated)` : text.trim();
        }
      } catch {
        /* ignore */
      }
    }
  }
  return null;
}

function readMemory(): { global: string; project: string } {
  const read = (file: string) => {
    try {
      if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
    } catch {
      /* ignore */
    }
    return '';
  };
  return {
    global: read(path.join(MEMORY_DIR, 'global.md')),
    project: read(path.join(getWorkspace(), '.vyme', 'memory.md')) || read(path.join(MEMORY_DIR, 'project.md')),
  };
}

export interface PromptContext {
  appMode: AppMode;
  mode: AgentMode;
}

export function buildSystemPrompt(ctx: PromptContext): string {
  const topLevel = fs
    .readdirSync(PROMPTS_DIR)
    .filter((f) => /^\d+-.*\.md$/.test(f))
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10));

  let raw = topLevel.map((f) => resolvePrompt(f)).join('\n\n');
  const memories = readMemory();
  const rules = readProjectRules();

  raw = raw
    .replace(/\{\{VYME_SKILLS\}\}/g, formatSkills())
    .replace(/\{\{VYME_SUBAGENTS\}\}/g, '(none installed)')
    .replace(/\{\{VYME_MEMORY_GLOBAL\}\}/g, memories.global || '(empty)')
    .replace(/\{\{VYME_MEMORY_PROJECT\}\}/g, memories.project || '(empty)')
    .replace(/\{\{VYME_PROJECT_RULES\}\}/g, rules || '(no AGENTS.md or CLAUDE.md in this workspace)')
    .replace(/\{\{VYME_WORKSPACE\}\}/g, `~/workspace (local path: ${getWorkspace()})`)
    .replace(/\{\{VYME_ENVIRONMENT\}\}/g, 'local machine shell (bash), accessed through the Vyme Agent web server')
    .replace(/\{\{VYME_DATE\}\}/g, new Date().toISOString().slice(0, 10));

  const personalityFile = ctx.appMode === 'CHAT' ? 'agent/chat-mode.md' : 'agent/code-mode.md';
  let personality = stripLeadingComment(resolvePrompt(personalityFile));
  // The web build runs in a local workspace, not on Android. Adjust the greeting text.
  personality = personality
    .replace(/running inside the \*\*Vyme Agent\*\* Android app with a Linux sandbox on the phone, so you can read and change their project/g, 'running as the **Vyme Agent** web app on their computer, so you can read and change their project');

  const personalMemoryFile = 'agent/personal-memory.md';
  let personal = '';
  const memoryPath = path.join(MEMORY_DIR, 'profile.md');
  if (fs.existsSync(memoryPath)) {
    try {
      const profile = fs.readFileSync(memoryPath, 'utf8').trim();
      if (profile) {
        personal = stripLeadingComment(resolvePrompt(personalMemoryFile)).replace(/\{\{VYME_PERSONAL_MEMORY\}\}/g, profile);
      }
    } catch {
      /* ignore */
    }
  }

  return [raw, personality, personal]
    .filter((s) => s && s.trim())
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function getModeReminder(mode: AgentMode): string | null {
  if (mode === 'PLAN') return stripLeadingComment(resolvePrompt('agent/plan-mode.md'));
  if (mode === 'ASK') return stripLeadingComment(resolvePrompt('agent/ask-mode.md'));
  return null;
}

export function getTitlePrompt(): string {
  return stripLeadingComment(resolvePrompt('agent/title-generator.md'));
}

export function getInitPrompt(args: string): string {
  return resolvePrompt('agent/init.md').replace(/\$ARGUMENTS/g, args || '(none)');
}

export function getCompactionPrompt(instruction: string): string {
  return resolvePrompt('agent/compact-summary.md').replace(/\{\{INSTRUCTION\}\}/g, instruction);
}

export const VYME_HOME_LABEL = '~/.vyme';
export { VYME_DIR };
