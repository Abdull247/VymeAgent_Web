import type { ClientEvent, ServerEvent } from '@shared/types';
import { serverWsUrl } from './servers';

type Handler = (event: ServerEvent) => void;
type OpenHandler = () => void;
type CloseHandler = () => void;

let socket: WebSocket | null = null;
let reconnectTimer: number | null = null;
let reconnectDelay = 600;
let started = false;
const handlers = new Set<Handler>();
const openHandlers = new Set<OpenHandler>();
const closeHandlers = new Set<CloseHandler>();
const outbox: ClientEvent[] = [];


export function connectWs(): void {
  if (started) return;
  started = true;
  open();
}

function open(): void {
  try {
    socket = new WebSocket(serverWsUrl());
  } catch {
    scheduleReconnect();
    return;
  }
  socket.onopen = () => {
    reconnectDelay = 600;
    openHandlers.forEach((h) => h());
    while (outbox.length && socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(outbox.shift()));
    }
  };
  socket.onmessage = (ev) => {
    let event: ServerEvent;
    try {
      event = JSON.parse(String(ev.data)) as ServerEvent;
    } catch {
      return;
    }
    handlers.forEach((h) => {
      try {
        h(event);
      } catch (err) {
        console.error('WS handler error', err);
      }
    });
  };
  socket.onclose = () => {
    socket = null;
    closeHandlers.forEach((h) => h());
    scheduleReconnect();
  };
  socket.onerror = () => {
    try {
      socket?.close();
    } catch {
      /* ignore */
    }
  };
}

/**
 * Reconnect right away (used when the app returns from the background).
 * The old socket is dropped so a stale connection from before the pause
 * cannot keep the UI offline.
 */
export function reconnectWs(force = false): void {
  started = true;
  if (!force && socket && socket.readyState === WebSocket.OPEN) return;
  if (reconnectTimer != null) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  reconnectDelay = 600;
  const old = socket;
  socket = null;
  if (old) {
    old.onclose = null;
    old.onerror = null;
    old.onmessage = null;
    try {
      old.close();
    } catch {
      /* ignore */
    }
  }
  open();
}

function scheduleReconnect(): void {
  if (reconnectTimer != null) return;
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    open();
    reconnectDelay = Math.min(reconnectDelay * 1.6, 6000);
  }, reconnectDelay);
}

export function sendWs(event: ClientEvent): void {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(event));
  } else {
    outbox.push(event);
    if (!socket) open();
  }
}

export function onWsEvent(handler: Handler): () => void {
  handlers.add(handler);
  return () => handlers.delete(handler);
}

export function onWsOpen(handler: OpenHandler): () => void {
  openHandlers.add(handler);
  return () => openHandlers.delete(handler);
}

export function onWsClose(handler: CloseHandler): () => void {
  closeHandlers.add(handler);
  return () => closeHandlers.delete(handler);
}
