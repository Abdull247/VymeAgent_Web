import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, MessageSquare, RefreshCw, Users } from 'lucide-react';
import { useStore } from '../store';
import { BackButton, Spinner } from '../components/ui';
import { updateQuery, useQueryParam } from '../lib/router';
import {
  getWhatsAppAgentChatMessages,
  listWhatsAppAgentChats,
  type AgentChat,
  type AgentMessage,
} from '../lib/aicode';
import { cn } from '../lib/utils';

function shortJid(jid: string): string {
  if (jid.endsWith('@g.us')) return 'Group';
  return `+${jid.split('@')[0]}`;
}

function timeLabel(value?: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return date.toLocaleDateString([], { day: '2-digit', month: 'short' });
}

/**
 * Agent chats: every chat or group the auto-reply agent has spoken in, with a
 * bubble view of the messages. Opened from Connector settings when auto-reply
 * is on. URL: /connectors/chats?link=<linkId>&chat=<chatId>
 */
export function AgentChatsScreen() {
  const setView = useStore((s) => s.setView);
  const linkId = useQueryParam('link');
  const chatId = useQueryParam('chat');

  const [chats, setChats] = useState<AgentChat[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [chat, setChat] = useState<AgentChat | null>(null);
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const loadChats = useCallback(async () => {
    if (!linkId) {
      setLoading(false);
      return;
    }
    try {
      const list = await listWhatsAppAgentChats(linkId);
      setChats(list);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [linkId]);

  const loadMessages = useCallback(
    async (silent = false) => {
      if (!linkId || !chatId) return;
      if (!silent) setMessagesLoading(true);
      try {
        const res = await getWhatsAppAgentChatMessages(linkId, chatId);
        setChat(res.chat);
        setMessages(res.messages);
        setError(null);
      } catch (e) {
        if (!silent) setError((e as Error).message);
      } finally {
        if (!silent) setMessagesLoading(false);
      }
    },
    [linkId, chatId],
  );

  // Poll the open chat so new messages show up while the page stays open.
  useEffect(() => {
    void loadChats();
    const timer = window.setInterval(() => void loadChats(), 6000);
    return () => window.clearInterval(timer);
  }, [loadChats]);

  useEffect(() => {
    if (!chatId) {
      setChat(null);
      setMessages([]);
      return;
    }
    void loadMessages();
    const timer = window.setInterval(() => void loadMessages(true), 4000);
    return () => window.clearInterval(timer);
  }, [chatId, loadMessages]);

  useEffect(() => {
    if (chatId && endRef.current) endRef.current.scrollIntoView({ block: 'end' });
  }, [chatId, messages.length]);

  const goBack = () => {
    if (chatId) updateQuery({ chat: null });
    else setView('connectors');
  };

  const title = chatId ? chat?.name || (chat ? shortJid(chat.jid) : 'Chat') : 'Agent chats';

  return (
    <div className="absolute inset-0 z-40 overflow-y-auto overscroll-contain bg-[var(--vyme-bg)]">
      <div className="mx-auto min-h-full w-full max-w-[680px] px-4 pt-3 pb-16">
        <div className="flex items-center gap-2">
          <BackButton onClick={goBack} />
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-serif-app text-[26px] font-semibold leading-none tracking-tight">{title}</h1>
            {chatId && chat && (
              <div className="mt-1 truncate font-sans-app text-[12px] text-[var(--vyme-muted)]">
                {chat.isGroup ? 'Group' : 'Direct chat'} · {chat.jid}
              </div>
            )}
          </div>
          {chatId && (
            <button
              type="button"
              aria-label="Refresh messages"
              onClick={() => void loadMessages()}
              className="flex h-10 w-10 items-center justify-center rounded-full bg-white/[0.06] text-[var(--vyme-text)] transition hover:bg-white/12"
            >
              <RefreshCw size={17} />
            </button>
          )}
        </div>

        {error && <p className="mt-3 font-sans-app text-[12.5px] text-[#fca5a5]">{error}</p>}

        {!linkId ? (
          <div className="mt-8 rounded-[18px] bg-[var(--vyme-surface)] px-5 py-6 text-center font-sans-app text-[13px] text-[var(--vyme-muted)]">
            Open this page from Connector settings of a linked WhatsApp account.
          </div>
        ) : chatId ? (
          messagesLoading ? (
            <div className="flex justify-center py-10 text-[var(--vyme-muted)]">
              <Spinner size={20} />
            </div>
          ) : messages.length === 0 ? (
            <div className="mt-8 rounded-[18px] bg-[var(--vyme-surface)] px-5 py-6 text-center font-sans-app text-[13px] text-[var(--vyme-muted)]">
              No messages in this chat yet.
            </div>
          ) : (
            <div className="mt-4 space-y-1.5">
              {messages.map((m) => {
                const out = m.direction === 'out';
                return (
                  <div key={m.id} className={cn('flex', out ? 'justify-end' : 'justify-start')}>
                    <div
                      className={cn(
                        'max-w-[82%] rounded-[16px] px-3.5 py-2 font-sans-app text-[13.5px] leading-relaxed shadow-sm',
                        out
                          ? 'rounded-br-[4px] bg-[#25d366]/20 text-[var(--vyme-text)]'
                          : 'rounded-bl-[4px] bg-[var(--vyme-surface-2)] text-[var(--vyme-text)]',
                      )}
                    >
                      {!out && chat?.isGroup && (
                        <div className="mb-0.5 font-interface text-[11.5px] font-medium text-[#4ade80]">
                          {m.senderName || (m.senderJid ? shortJid(m.senderJid) : 'Member')}
                        </div>
                      )}
                      <div className="whitespace-pre-wrap break-words">{m.text}</div>
                      <div className={cn('mt-0.5 text-right font-interface text-[10.5px] text-[var(--vyme-muted)]')}>
                        {out ? 'Agent · ' : ''}
                        {timeLabel(m.createdAt)}
                      </div>
                    </div>
                  </div>
                );
              })}
              <div ref={endRef} />
            </div>
          )
        ) : loading ? (
          <div className="flex justify-center py-10 text-[var(--vyme-muted)]">
            <Spinner size={20} />
          </div>
        ) : chats.length === 0 ? (
          <div className="mt-8 rounded-[20px] bg-[var(--vyme-surface)] p-6 text-center">
            <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-white/[0.07] text-[var(--vyme-text-2)]">
              <MessageSquare size={20} />
            </div>
            <div className="font-interface text-[15px] text-[var(--vyme-text)]">No agent chats yet</div>
            <p className="mx-auto mt-1 max-w-[420px] font-sans-app text-[13px] leading-relaxed text-[var(--vyme-muted)]">
              When auto-reply is on and a message arrives, the chat appears here with every message the agent sent and received.
            </p>
          </div>
        ) : (
          <div className="mt-4 space-y-[3px]">
            {chats.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => updateQuery({ chat: c.id })}
                className="settings-item flex w-full items-center gap-3 rounded-[16px] bg-[var(--vyme-surface)] px-4 py-3 text-left hover:bg-[var(--vyme-surface-2)]"
              >
                <span
                  className={cn(
                    'flex h-10 w-10 shrink-0 items-center justify-center rounded-full',
                    c.isGroup ? 'bg-white/[0.07] text-[var(--vyme-text-2)]' : 'bg-[#25d366]/15 text-[#4ade80]',
                  )}
                >
                  {c.isGroup ? <Users size={18} /> : <MessageSquare size={18} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate font-interface text-[14.5px] font-medium text-[var(--vyme-text)]">
                      {c.name || shortJid(c.jid)}
                    </span>
                    {c.isGroup && (
                      <span className="shrink-0 rounded-full bg-white/[0.07] px-2 py-0.5 font-interface text-[10px] uppercase tracking-wide text-[var(--vyme-muted)]">
                        Group
                      </span>
                    )}
                  </span>
                  <span className="mt-0.5 block truncate font-sans-app text-[12.5px] text-[var(--vyme-muted)]">
                    {c.lastMessagePreview || 'No messages yet'}
                  </span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-1">
                  <span className="font-interface text-[11px] text-[var(--vyme-subtle)]">{timeLabel(c.lastMessageAt)}</span>
                  <span className="rounded-full bg-white/[0.07] px-2 py-0.5 font-interface text-[10.5px] text-[var(--vyme-muted)]">
                    {c.messageCount}
                  </span>
                </span>
                <ChevronRight size={16} className="hidden shrink-0 text-[var(--vyme-subtle)] sm:block" />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
