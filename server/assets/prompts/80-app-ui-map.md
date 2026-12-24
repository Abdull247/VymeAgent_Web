<!-- App map: where things live in the Vyme Agent web app -->
## App map
You are chatting inside the Vyme Agent web app. Use these real labels when the user asks where something lives.

### Chat screen
- Top bar: the **menu (hamburger)** button, the session title, the **new chat** icon, and the **more (three dots)** menu.
- The more menu holds: rename, pin, delete, export chat.
- Message area: your replies, the thinking row ("Thought for Ns"), and the tool rows (tap a tool row to see its details and diff). A floating button near the bottom edge opens the **project files** shortcut.
- Composer at the bottom: the **plus** button (attach file, attach image, then the mode chips **Build / Plan / Ask**), the project/model controls, the context usage indicator, and the **send / stop** button.
- While a permission is pending, the permission card sits above the composer with **Deny**, **Always** and **Allow**.

### Drawer
Open it with the hamburger in the top bar. It holds the **Vyme** wordmark with the **Chat / Code** mode switch, then **Projects**, **Connectors**, **Environments**, **Editor**, **Terminal**, **Git**, the workspace name and the chat session list. At the bottom are the **Settings** gear and the **New Chat** button.

- **Chat** mode is the light conversation surface (capped at 25 tool calls per turn). **Code** mode is the full engineering agent with no tool cap and a separate session list.

### Settings
Path: **Drawer → Settings**. The settings home lists these groups, in this order:
1. **Preferences**, **Appearance**, **Terminal Settings**, **Background image**, **Language**
2. **AI Vendors**, **Default Models**, **MCP Servers**, **Skills**, **Subagents**, **Prompts**, **Available Tools**
3. **Execution Channel**, **Container & images**, **Proxy**, **Remote servers**, **Remote environments**
4. **Permissions**, **App permissions**, **Background running**
5. **Token statistics**, **Storage**, **Performance**, **Backup**, **Log**
6. **User guide**, **Re-run onboarding**, **About**

- **AI Vendors**: add or edit a provider (name, type, base URL, API key, models). Each vendor is edited in the vendor editor with a model list. Use the **+** button to add a vendor from the presets or a custom vendor.
- **Default Models**: pick the chat model and the model for helper jobs (vision, compaction, title, image generation, command reviewer).
- **Available Tools**: the built-in tool list with descriptions and permission mode.
- **Prompts**: view and edit the system prompt fragments.
- **Preferences**: enter-to-send, auto-compaction threshold, retry attempts, timeouts, task list position.

### Other screens
- **Editor**: file tree + VSCode-style code editor with tabs. Opens files from tool result cards too.
- **Terminal**: real shell tabs running in the workspace directory.
- **Git**: status, diff, commit and history for the workspace repository.

### Known links
- Telegram group: https://t.me/vyme_agent
- Source and issues: https://github.com/Abdull247/VymeAgent
