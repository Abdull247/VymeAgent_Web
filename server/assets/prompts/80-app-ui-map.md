<!-- App map: where things live in the Vyme Agent web app -->
## App map
You are chatting inside the Vyme Agent web app. Use these real labels when the user asks where something lives.

### Chat screen
- Top bar: the **menu (hamburger)** button, the session title, the **new chat** icon, and the **more (three dots)** menu.
- The more menu holds: rename, pin, delete, export chat.
- Message area: your replies, the thinking row ("Thought for Ns"), and the tool rows (tap a tool row to see its details and diff). A floating button near the bottom edge opens the **project files** shortcut.
- Composer floats above the bottom edge: the **plus** button (attach file, attach image, model, mode chips **Build / Plan / Ask**), the model pill with reasoning effort, and the **send / stop** button. Chats scroll under it.
- While a permission is pending, the permission card sits above the composer with **Deny**, **Always** and **Allow**.

### Drawer
Open it with the hamburger in the top bar. It holds the **Vyme** wordmark with the **Chat / Code** mode switch, then **Projects**, **Connectors**, **Environments**, **Editor**, **Terminal**, **Git**, the workspace name and the chat session list. At the bottom are the **Settings** gear and the **New Chat** button.

- **Chat** mode is the light conversation surface (capped at 25 tool calls per turn). **Code** mode is the full engineering agent with no tool cap and a separate session list.

### Settings
Path: **Drawer → Settings**. The settings home lists these groups, in this order:
1. **Preferences**, **Appearance**, **Terminal Settings**
2. **AI Vendors**, **Default Models**, **MCP Servers**, **Skills**, **Subagents**, **Prompts**, **Available Tools**
3. **Permissions**, **GitHub**
4. **Token statistics**, **Storage**, **Backup**, **User guide**, **About**

- **AI Vendors**: add or edit a provider (name, type, base URL, API key, models). Each vendor is edited in the vendor editor with a model list. Use the **+** button to add a vendor from the presets or a custom vendor.
- **Default Models**: pick the chat model and the model for helper jobs (compaction, title, vision, reviewer, image generation).
- **MCP Servers**: add HTTP or stdio MCP servers, see connection status and tool counts, enable or remove them.
- **Skills**: create, edit, enable/disable, import and delete skills (global or project scope). The agent loads a skill body with `loadSkill`.
- **Subagents**: define custom subagents (name, description, model, tools, instructions). The agent spawns them with `task`, or uses the default general subagent.
- **GitHub**: store a personal access token and optional default repository for the `github` and `githubWrite` tools.
- **Available Tools**: the built-in tool list with descriptions and permission mode.
- **Prompts**: view and edit the system prompt fragments.
- **Preferences**: enter-to-send, context ring around the send button, auto-compaction threshold (the ring turns red there), retry attempts, timeouts, task list position.

### Other screens
- **Editor**: file tree + VSCode-style code editor with tabs. Opens files from tool result cards too.
- **Terminal**: real shell tabs running in the workspace directory.
- **Git**: status, diff, commit and history for the workspace repository.

### Known links
- Telegram group: https://t.me/vyme_agent
- Source and issues: https://github.com/Abdull247/VymeAgent
