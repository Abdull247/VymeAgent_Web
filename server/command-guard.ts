import type { CommandGuardClass, CommandGuardSettings } from '../shared/types.js';

/**
 * The command guard sorts shell commands into three classes:
 * - destructive: deletes or overwrites data
 * - heavy: installs, builds, downloads or creates many files
 * - simple: read-only commands, small edits, and commands the guard does not know
 *
 * The confirmation card only shows for the classes the user turned on in
 * Settings -> Command Guard.
 */
export const DEFAULT_COMMAND_GUARD: CommandGuardSettings = {
  simple: false,
  heavy: true,
  destructive: true,
};

const DESTRUCTIVE: RegExp[] = [
  /\brm\b/,
  /\bunlink\b/,
  /\brmdir\b/,
  /\bmkfs(\.[a-z0-9]+)?\b/,
  /\bdd\b/,
  /\bshred\b/,
  /\bwipefs\b/,
  /\btruncate\b/,
  /\b(shutdown|reboot|poweroff|halt)\b/,
  /\bkill(all)?\s+-9\b/,
  /\bsudo\b/,
  /\bgit\s+reset\s+--hard\b/,
  /\bgit\s+clean\s+-[^\s]*[fdx]/,
  /\bgit\s+push\b[^\n]*(\s--force\b|\s-f\b)/,
  /\bgit\s+branch\s+-D\b/,
  /\bgit\s+checkout\s+(--\s+)?\.\s*$/,
  /\bgit\s+restore\s+\.\s*$/,
  /\b(chmod|chown)\s+-R\b/,
  /\bdocker\s+(rm|rmi|volume\s+rm|system\s+prune|image\s+prune)\b/,
  /\bnpm\s+(unpublish|publish)\b/,
  /\bdrop\s+(table|database|schema)\b/i,
  /\bdropdb\b/,
  /\bfind\b[^\n]*\s-delete\b/,
  />\s*\/dev\/(sd|nvme|hd|vd|disk)/,
];

const HEAVY: RegExp[] = [
  /\b(npm|pnpm|yarn|bun)\s+(i|install|add|ci|update|upgrade)\b/,
  /\b(npm|pnpm|yarn|bun|bunx)\s+(run\s+)?(build|watch|compile)\b/,
  /\b(pip|pip3)\s+(install|download)\b/,
  /\bpython3?\s+-m\s+pip\s+(install|download)\b/,
  /\b(apt|apt-get|yum|dnf|apk|brew|pacman|zypper|snap|winget|choco)\b[^\n]*\b(install|add|upgrade|update)\b/,
  /\b(cargo|go|gem|composer|dotnet)\s+(build|install|add|get|mod|require|publish)\b/,
  /\b(vite|webpack|tsc|rollup|esbuild|next|turbo|nx|gradle|maven)\b[^\n]*\bbuild\b/,
  /^\s*(make|cmake|ninja)\b/,
  /\bdocker\s+(build|pull|run|compose|push)\b/,
  /\bgit\s+(clone|pull|fetch|submodule)\b/,
  /\b(curl|wget)\b[^\n]*(\s-o\s|\s-O\b|--output\b)/,
  /\btar\b[^\n]*(-[a-z]*c|--create)/,
  /\b(zip|unzip|7z|gzip|gunzip|xz)\b/,
  /\bcp\s+-[a-zA-Z]*[ra]\b/,
  /\bnpx\b/,
  /\b(git\s+init|npm\s+init|pnpm\s+init)\b/,
];

function hit(patterns: RegExp[], text: string): boolean {
  return patterns.some((re) => re.test(text));
}

export function classifyCommand(command: string): CommandGuardClass {
  const text = command.trim();
  if (!text) return 'simple';
  const segments = text
    .split(/&&|\|\||[;&|\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const parts = segments.length > 0 ? segments : [text];
  if (hit(DESTRUCTIVE, text) || parts.some((p) => hit(DESTRUCTIVE, p))) return 'destructive';
  if (hit(HEAVY, text) || parts.some((p) => hit(HEAVY, p))) return 'heavy';
  return 'simple';
}

export function commandNeedsAsk(command: string, guard?: Partial<CommandGuardSettings> | null): boolean {
  const policy = { ...DEFAULT_COMMAND_GUARD, ...(guard || {}) };
  return Boolean(policy[classifyCommand(command)]);
}

/** The command string a tool call would run, or null when the call runs no command. */
export function commandOfToolCall(toolName: string, args: Record<string, unknown>): string | null {
  if (toolName === 'Bash') {
    const command = typeof args.command === 'string' ? args.command.trim() : '';
    return command || null;
  }
  if (toolName === 'terminal') {
    const action = String(args.action || 'start').toLowerCase();
    if (action !== 'start') return null;
    const command = typeof args.command === 'string' ? args.command.trim() : '';
    return command || null;
  }
  return null;
}
