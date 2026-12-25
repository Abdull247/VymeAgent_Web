# Vyme Agent

Local AI coding agent with a web UI. One process serves the API, the WebSocket and the web app.

## Install

```bash
npm install -g vyme-agent
vyme
```

`vyme` starts the agent in the current folder and opens `http://127.0.0.1:4319`.

From the sources:

```bash
npm install
npm run build      # web app + server bundle into dist/
node bin/vyme.mjs
```

## Commands

```
vyme                     start the agent and open the browser
vyme serve               start only, do not open the browser
vyme init                write a starter ~/.vyme/vyme.json
vyme config              print the config file path
vyme config --edit       open the config file in $EDITOR
vyme doctor              check node, terminal, git, config, port and web build
vyme --version           print the version
```

Options:

```
-C, --workspace <dir>    folder the agent works in (default: current folder)
    --port <number>      port for the web UI
    --host <address>     bind address
    --open / --no-open   open the browser or not
```

## Config

Global config: `~/.vyme/vyme.json` (set `VYME_HOME` to change the folder).
The file holds provider API keys, so it is written with mode `600`.

```json
{
  "server": {
    "port": 4319,
    "host": "127.0.0.1",
    "open": true
  },
  "providers": [],
  "defaultModel": "",
  "settings": {}
}
```

| Key | Meaning | Default |
| --- | --- | --- |
| `server.port` | port for the web UI | `4319` |
| `server.host` | bind address | `127.0.0.1` |
| `server.open` | open the browser on start | `true` |

Order of precedence: CLI flag > environment variable > config file > default.

Environment variables: `VYME_PORT`, `VYME_HOST`, `VYME_OPEN=0`, `VYME_WORKSPACE`, `VYME_HOME`.

`server.host` on `0.0.0.0` gives access from other machines. There is no login, so use it on trusted networks only.

## Where data lives

| Path | Contents |
| --- | --- |
| `~/.vyme/vyme.json` | providers, models, settings, permissions, GitHub token |
| `~/.vyme/sessions` | chats and messages |
| `~/.vyme/logs`, `~/.vyme/tool-output` | run logs and tool output |
| `~/.vyme/skills`, `~/.vyme/agents`, `~/.vyme/mcp.json` | skills, subagents, MCP servers |

The agent works in the folder you start it from (or `-C <dir>`). Files and shells stay inside that folder.

Two folders inside the workspace hold app data: `projects/` (extra workspaces from the sidebar) and `.tmp/`.

## Requirements

- Node.js 20 or newer
- `git` in `PATH` for the Git panel
- Terminal: the `node-pty` package needs a prebuilt binary for your Node version. If it is missing, `vyme doctor` reports it and install needs a C++ build toolchain (`python3`, `make`, `g++`).

## Publish

```bash
npm run build
npm pack --dry-run     # check the file list
npm publish
```

`prepack` runs the build, so `npm publish` always ships a fresh `dist/`.
