#!/usr/bin/env node
/**
 * Vyme Agent CLI.
 *
 * Starts the local agent server (API, WebSocket and the built web app on one port)
 * and opens the browser. Machine settings live in ~/.vyme/vyme.json.
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_ENTRY = path.join(PKG_ROOT, 'dist', 'server', 'index.js');
const WEB_DIR = path.join(PKG_ROOT, 'dist', 'web');

const DEFAULT_PORT = 4319;
const DEFAULT_HOST = '127.0.0.1';

const HELP = `Vyme Agent - local AI coding agent with a web UI

Usage
  vyme                     Start the agent and open the browser
  vyme serve               Start the agent without opening a browser
  vyme init                Create ~/.vyme/vyme.json with default settings
  vyme config              Print the config file path
  vyme config --edit       Open the config file in $EDITOR
  vyme doctor              Check node, terminal, git, config and web build
  vyme --version           Print the version
  vyme --help              Print this help

Options
  -C, --workspace <dir>    Folder the agent works in (default: current folder)
      --port <number>      Port for the web UI (default: from config, else ${DEFAULT_PORT})
      --host <address>     Bind address (default: ${DEFAULT_HOST})
      --open               Open the browser (default)
      --no-open            Do not open the browser

Examples
  cd ~/projects/my-app && vyme
  vyme --port 4400 --no-open
  vyme init && vyme
`;

function fail(message) {
  console.error(`vyme: ${message}`);
  process.exit(1);
}

function readVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8')).version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function vymeHome() {
  return path.resolve(process.env.VYME_HOME || path.join(os.homedir(), '.vyme'));
}

function configPath() {
  return path.join(vymeHome(), 'vyme.json');
}

function readConfigFile() {
  try {
    return JSON.parse(fs.readFileSync(configPath(), 'utf8'));
  } catch {
    return null;
  }
}

function parseArgs(argv) {
  const opts = {
    command: 'start',
    workspace: null,
    port: null,
    host: null,
    open: null,
    help: false,
    version: false,
  };
  const commands = new Set(['start', 'serve', 'init', 'config', 'doctor']);
  const queue = [...argv];

  while (queue.length > 0) {
    const arg = queue.shift();
    if (arg === '-h' || arg === '--help') opts.help = true;
    else if (arg === '-v' || arg === '--version') opts.version = true;
    else if (arg === '--open') opts.open = true;
    else if (arg === '--no-open') opts.open = false;
    else if (arg === '--edit') opts.edit = true;
    else if (arg === '-C' || arg === '--workspace') {
      const value = queue.shift();
      if (!value) fail(`${arg} needs a folder`);
      opts.workspace = value;
    } else if (arg.startsWith('--workspace=')) opts.workspace = arg.slice('--workspace='.length);
    else if (arg === '-p' || arg === '--port') {
      const value = queue.shift();
      if (!value) fail('--port needs a number');
      opts.port = value;
    } else if (arg.startsWith('--port=')) opts.port = arg.slice('--port='.length);
    else if (arg === '--host') {
      const value = queue.shift();
      if (!value) fail('--host needs an address');
      opts.host = value;
    } else if (arg.startsWith('--host=')) opts.host = arg.slice('--host='.length);
    else if (!arg.startsWith('-') && commands.has(arg)) opts.command = arg;
    else fail(`unknown option "${arg}". Run vyme --help.`);
  }
  return opts;
}

// ---------------- commands ----------------

function commandInit() {
  const file = configPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file)) {
    console.log(`Config already exists: ${file}`);
    return;
  }
  const template = {
    server: { port: DEFAULT_PORT, host: DEFAULT_HOST, open: true },
    providers: [],
    defaultProviderId: '',
    defaultModel: '',
    helperModels: {},
    settings: {},
    permissions: { allow: [], deny: [] },
    customPrompts: {},
    github: { token: '', defaultRepo: '' },
  };
  fs.writeFileSync(file, `${JSON.stringify(template, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  console.log(`Created ${file}`);
  console.log('Add a model provider in the web UI, or edit the file. The file holds API keys, so keep it private.');
}

function commandConfig(opts) {
  const file = configPath();
  if (opts.edit) {
    const editor = process.env.VISUAL || process.env.EDITOR || (process.platform === 'win32' ? 'notepad' : 'vi');
    const child = spawn(editor, [file], { stdio: 'inherit' });
    child.on('exit', (code) => process.exit(code ?? 0));
    return;
  }
  console.log(file);
  if (!fs.existsSync(file)) console.log('The file does not exist yet. Run `vyme init`, or start the agent once.');
}

function commandDoctor(opts) {
  const fileConfig = readConfigFile() || {};
  const port = Number(opts.port ?? fileConfig.server?.port ?? DEFAULT_PORT);
  const lines = [];
  const add = (state, label, value) => lines.push(`  ${state.padEnd(4)}  ${label}: ${value}`);

  const major = Number(process.versions.node.split('.')[0]);
  if (major >= 20) add('ok', 'node', process.versions.node);
  else add('fail', 'node', `${process.versions.node} (needs 20 or newer)`);

  add('ok', 'platform', `${process.platform} ${process.arch}`);

  try {
    const require = createRequire(import.meta.url);
    require.resolve('node-pty');
    add('ok', 'terminal', 'node-pty is installed');
  } catch (error) {
    add('fail', 'terminal', `node-pty is missing (${error.message})`);
  }

  try {
    add('ok', 'git', execFileSync('git', ['--version'], { encoding: 'utf8' }).trim());
  } catch {
    add('fail', 'git', 'not found in PATH (the git panel needs it)');
  }

  const configFile = configPath();
  if (!fs.existsSync(configFile)) {
    add('warn', 'config', `${configFile} does not exist yet`);
  } else {
    try {
      JSON.parse(fs.readFileSync(configFile, 'utf8'));
      add('ok', 'config', `${configFile} (port ${port})`);
    } catch (error) {
      add('fail', 'config', `${configFile} is not valid JSON: ${error.message}`);
    }
  }

  if (fs.existsSync(path.join(WEB_DIR, 'index.html'))) add('ok', 'web app', WEB_DIR);
  else add('fail', 'web app', 'not built (dist/web/index.html is missing)');

  console.log(lines.join('\n'));
  checkPort(port, opts.host || fileConfig.server?.host || DEFAULT_HOST).then((free) => {
    console.log(`  ${free ? 'ok  ' : 'warn'}  port: ${port} ${free ? 'is free' : 'is in use'}`);
  });
}

function checkPort(port, host) {
  return new Promise((resolve) => {
    if (!port) return resolve(true);
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.once('listening', () => probe.close(() => resolve(true)));
    probe.listen(port, host === '0.0.0.0' || host === '::' ? undefined : host);
  });
}

function displayHost(host) {
  return host === '0.0.0.0' || host === '::' ? 'localhost' : host;
}

function waitForServer(port, host) {
  const target = `http://${displayHost(host)}:${port}/api/health`;
  const deadline = Date.now() + 20000;
  return new Promise((resolve) => {
    const tick = async () => {
      try {
        const res = await fetch(target, { signal: AbortSignal.timeout(1500) });
        if (res.ok) return resolve(true);
      } catch {
        /* the server is still starting */
      }
      if (Date.now() > deadline) return resolve(false);
      setTimeout(tick, 300);
    };
    void tick();
  });
}

function openUrl(url) {
  const commands = {
    darwin: ['open', [url]],
    win32: ['cmd', ['/c', 'start', '', url]],
    linux: ['xdg-open', [url]],
  };
  const entry = commands[process.platform] || commands.linux;
  try {
    const child = spawn(entry[0], entry[1], { stdio: 'ignore', detached: true });
    child.on('error', () => console.log(`Open ${url} in your browser.`));
    child.unref();
  } catch {
    console.log(`Open ${url} in your browser.`);
  }
}

function commandStart(opts, openBrowser) {
  if (!fs.existsSync(SERVER_ENTRY)) fail('the server build is missing. Run `npm run build` in the Vyme Agent folder.');

  const workspace = path.resolve(opts.workspace || process.cwd());
  if (!fs.existsSync(workspace) || !fs.statSync(workspace).isDirectory()) fail(`workspace folder not found: ${workspace}`);

  const fileConfig = readConfigFile() || {};
  const configured = fileConfig.server || {};
  const port = opts.port !== null ? Number(opts.port) : Number(configured.port ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 0 || port > 65535) fail(`invalid port "${opts.port}"`);
  const host = opts.host || configured.host || DEFAULT_HOST;
  const shouldOpen = opts.open !== null ? opts.open : configured.open !== false;

  process.env.NODE_ENV = 'production';
  process.env.VYME_PORT = String(port);
  process.env.VYME_HOST = host;
  process.env.VYME_WORKSPACE = workspace;
  process.env.VYME_OPEN = shouldOpen ? '1' : '0';

  if (openBrowser && shouldOpen && port !== 0) {
    void waitForServer(port, host).then((ready) => {
      if (ready) openUrl(`http://${displayHost(host)}:${port}`);
    });
  }

  import(pathToFileURL(SERVER_ENTRY).href).catch((error) => {
    console.error(`vyme: could not start the server: ${error?.message || error}`);
    process.exit(1);
  });
}

// ---------------- main ----------------

const opts = parseArgs(process.argv.slice(2));

if (opts.help) {
  console.log(HELP);
  process.exit(0);
} else if (opts.version) {
  console.log(readVersion());
  process.exit(0);
} else if (opts.command === 'init') {
  commandInit();
} else if (opts.command === 'config') {
  commandConfig(opts);
} else if (opts.command === 'doctor') {
  commandDoctor(opts);
} else if (opts.command === 'serve') {
  commandStart(opts, false);
} else {
  commandStart(opts, true);
}
