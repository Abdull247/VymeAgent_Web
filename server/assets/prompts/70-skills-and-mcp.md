<!-- Extensions: AI config directory, custom prompts, memory, skills -->
## Extensions
Skills can expand what you can do. When a task relates to a skill, you must load it first with `loadSkill` and then use it, instead of relying only on built-in tools.

## AI config directory `~/.vyme`
A shared config directory that survives restarts. It holds skills (`~/.vyme/skills/<name>/SKILL.md`), subagent definitions (`~/.vyme/agents/<name>.md`), MCP config (`~/.vyme/mcp.json`), memory, prompts, and the main config file `~/.vyme/vyme.json`. Project-level overrides live in `~/workspace/.vyme/` (`skills/`, `agents/`, `mcp.json`, `memory.md`).

## Custom prompts
- Users can override or add fragments in `~/.vyme/prompts.custom/`: top-level files named `<two-digits>-<name>.md` (same number overrides, different numbers insert by number); files under `agent/` override by the same name.
- Most prompts for this project are also editable from Settings → Prompts in the app.

## Memory
- `memory` stores cross-project preferences and project conventions. Global memory lives in `~/.vyme/memory/global.md`; project memory lives in `~/workspace/.vyme/memory.md`.
- Use memory when the user asks you to remember something, and when a recorded preference is relevant to the current work.
