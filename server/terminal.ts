import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import os from 'node:os';
import { getWorkspace } from './config.js';

export interface TermSession {
  id: string;
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  kill: () => void;
  buffer: string;
  dataHandler?: (data: string) => void;
  exitHandler?: (code: number) => void;
  exited: boolean;
}

const MAX_BUFFER = 200_000;

function appendBuffer(session: TermSession, data: string): void {
  session.buffer += data;
  if (session.buffer.length > MAX_BUFFER) {
    session.buffer = session.buffer.slice(session.buffer.length - MAX_BUFFER);
  }
}

let ptyModule: any = null;
let ptyTried = false;
async function loadPty(): Promise<any> {
  if (ptyTried) return ptyModule;
  ptyTried = true;
  try {
    const mod = await import('node-pty');
    ptyModule = mod.default || mod;
  } catch {
    ptyModule = null;
  }
  return ptyModule;
}

export const terminalSessions = new Map<string, TermSession>();

export async function createTerminalSession(
  id: string,
  cols = 100,
  rows = 30,
  options: { cwd?: string; onData?: (data: string) => void; onExit?: (code: number) => void } = {},
): Promise<TermSession> {
  const existing = terminalSessions.get(id);
  if (existing && !existing.exited) {
    existing.dataHandler = options.onData;
    existing.exitHandler = options.onExit;
    return existing;
  }
  const cwd = options.cwd || getWorkspace();
  const shell = process.env.SHELL || '/bin/bash';
  const env = {
    ...process.env,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    VYME: '1',
    WORKSPACE: cwd,
  } as Record<string, string>;

  let session: TermSession;
  const pty = await loadPty();
  if (pty && typeof pty.spawn === 'function') {
    const proc = pty.spawn(shell, ['-l'], {
      name: 'xterm-256color',
      cols: Math.max(20, cols),
      rows: Math.max(5, rows),
      cwd,
      env,
    });
    session = {
      id,
      buffer: '',
      exited: false,
      dataHandler: options.onData,
      exitHandler: options.onExit,
      write: (data) => {
        try {
          proc.write(data);
        } catch {
          /* ignore */
        }
      },
      resize: (c, r) => {
        try {
          proc.resize(Math.max(20, c), Math.max(5, r));
        } catch {
          /* ignore */
        }
      },
      kill: () => {
        try {
          proc.kill();
        } catch {
          /* ignore */
        }
      },
    };
    proc.onData((data: string) => {
      appendBuffer(session, data);
      session.dataHandler?.(data);
    });
    proc.onExit(({ exitCode }: { exitCode: number }) => {
      session.exited = true;
      terminalSessions.delete(id);
      session.exitHandler?.(exitCode ?? 0);
    });
  } else {
    const proc: ChildProcessWithoutNullStreams = spawn(shell, ['-i'], {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    }) as ChildProcessWithoutNullStreams;
    session = {
      id,
      buffer: '',
      exited: false,
      dataHandler: options.onData,
      exitHandler: options.onExit,
      write: (data) => {
        try {
          proc.stdin.write(data);
        } catch {
          /* ignore */
        }
      },
      resize: () => {},
      kill: () => {
        try {
          proc.kill();
        } catch {
          /* ignore */
        }
      },
    };
    const onChunk = (chunk: Buffer) => {
      const data = chunk.toString('utf8');
      appendBuffer(session, data);
      session.dataHandler?.(data);
    };
    proc.stdout.on('data', onChunk);
    proc.stderr.on('data', onChunk);
    proc.on('exit', (code) => {
      session.exited = true;
      terminalSessions.delete(id);
      session.exitHandler?.(code ?? 0);
    });
  }
  terminalSessions.set(id, session);
  return session;
}

export function closeTerminalSession(id: string): void {
  const s = terminalSessions.get(id);
  if (!s) return;
  s.kill();
  terminalSessions.delete(id);
}

let agentTabSeq = 0;

export function nextAgentTabId(): string {
  agentTabSeq += 1;
  return `t${agentTabSeq}`;
}

export const AGENT_TABS = new Map<string, { session: TermSession; lastRead: number }>();

export function hostnameLabel(): string {
  return os.hostname();
}
