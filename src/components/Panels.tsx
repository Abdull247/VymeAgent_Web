import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Circle,
  CircleDot,
  ListChecks,
  Map as MapIcon,
  MessageCircleQuestion,
  Shield,
} from 'lucide-react';
import type { PermissionRequest, PlanApprovalRequest, QuestionRequest, TodoItem } from '@shared/types';
import { cn } from '../lib/utils';
import { RippleButton } from './ui';

const GUARD_LABEL: Record<string, string> = {
  destructive: 'Destructive',
  heavy: 'Large',
  simple: 'Simple',
};

export function PermissionPanel({ request, onChoice }: { request: PermissionRequest; onChoice: (choice: 'once' | 'always' | 'reject') => void }) {
  const [expanded, setExpanded] = useState(true);
  const primary = request.summary || (request.details || '').split('\n')[0] || '';
  const rest = (request.details || '').split('\n').filter((l) => l.length > 0);

  return (
    <div className="mx-4 mb-2 flex max-h-[min(62vh,430px)] flex-col overflow-hidden rounded-[14px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)] shadow-lg animate-fade-up">
      <button type="button" onClick={() => setExpanded(!expanded)} className="flex w-full shrink-0 items-start gap-3 px-3.5 pt-3 text-left">
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/10 text-[var(--vyme-text)]">
          <Shield size={15} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-serif-app text-[16px] font-semibold text-[var(--vyme-text)]">{request.title}</span>
            <span className="rounded-[5px] bg-white/[0.08] px-1.5 py-0.5 font-mono-app text-[11px] text-[var(--vyme-text-2)]">{request.toolName}</span>
            {request.guardClass && (
              <span
                className={cn(
                  'rounded-[5px] px-1.5 py-0.5 font-interface text-[11px]',
                  request.guardClass === 'destructive' ? 'bg-[#f87171]/15 text-[#fca5a5]' : 'bg-[#fbbf24]/15 text-[#fcd34d]',
                )}
              >
                {GUARD_LABEL[request.guardClass] || request.guardClass}
              </span>
            )}
          </span>
          {request.sessionTitle && (
            <span className="mt-0.5 block truncate font-interface text-[12.5px] text-[var(--vyme-muted)]">Session {request.sessionTitle}</span>
          )}
        </span>
        <span className="mt-1 text-[var(--vyme-muted)]">{expanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}</span>
      </button>

      {expanded && (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3.5 pt-2.5">
          <div className="rounded-[10px] bg-white/[0.045] px-3 py-2.5">
            <div className="font-sans-app text-[16px] leading-snug break-words text-[var(--vyme-text)]">{primary}</div>
            {rest.length > 0 && (
              <div className="mt-1.5 space-y-0.5 font-mono-app text-[12.5px] leading-relaxed break-words whitespace-pre-wrap text-[var(--vyme-muted)]">
                {rest.map((l, i) => (
                  <div key={i}>{l}</div>
                ))}
              </div>
            )}
          </div>
          {request.reviewNote && (
            <div className="mt-2 rounded-[8px] bg-[#f87171]/10 px-3 py-2 font-sans-app text-[13px] text-[#fca5a5]">
              AI reviewer flagged this as high-risk: {request.reviewNote}
            </div>
          )}
          <div className="mt-2.5 font-sans-app text-[13px] leading-relaxed text-[var(--vyme-muted)]">
            {request.rememberable
              ? '"Always allow" will remember all calls of this tool for this project'
              : request.rememberDisabledReason || 'This call cannot be remembered; single-use only'}
          </div>
        </div>
      )}

      <div className="flex shrink-0 items-center gap-2 border-t border-[var(--vyme-border)]/70 px-3 py-1.5">
        <RippleButton
          onClick={() => onChoice('reject')}
          className="h-8 flex-1 rounded-[9px] border border-[#f87171]/35 bg-[#f87171]/15 text-[13.5px] font-interface text-[#f87171] transition-colors hover:bg-[#f87171]/25"
        >
          Deny
        </RippleButton>
        <RippleButton
          disabled={!request.rememberable}
          title={request.rememberable ? 'Remember this command for this project' : request.rememberDisabledReason}
          onClick={() => onChoice('always')}
          className="h-8 flex-1 rounded-[9px] border border-[var(--vyme-border)] bg-white/[0.05] text-[13.5px] font-interface text-[var(--vyme-text)] transition-colors hover:bg-white/10 disabled:opacity-35"
        >
          Always
        </RippleButton>
        <RippleButton
          onClick={() => onChoice('once')}
          className="h-8 flex-1 rounded-[9px] bg-[#5fd97a] text-[13.5px] font-interface font-medium text-[#0c1f12] transition-colors hover:bg-[#6ee689]"
        >
          Allow
        </RippleButton>
      </div>
    </div>
  );
}

export function QuestionPanel({ request, onSubmit }: { request: QuestionRequest; onSubmit: (answers: Record<string, string>) => void }) {
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});

  useEffect(() => {
    setSelected({});
    setCustom({});
  }, [request.requestId]);

  const toggle = (question: string, label: string, multi: boolean) => {
    setSelected((prev) => {
      const cur = prev[question] || [];
      if (multi) {
        return { ...prev, [question]: cur.includes(label) ? cur.filter((l) => l !== label) : [...cur, label] };
      }
      return { ...prev, [question]: cur.includes(label) ? [] : [label] };
    });
  };

  const submit = () => {
    const answers: Record<string, string> = {};
    for (const q of request.questions) {
      const picks = selected[q.question] || [];
      const other = (custom[q.question] || '').trim();
      const parts = [...picks];
      if (other) parts.push(other);
      answers[q.question] = parts.join(', ');
    }
    onSubmit(answers);
  };

  return (
    <div className="mx-4 mb-2 rounded-[14px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)] shadow-lg animate-fade-up">
      <div className="flex items-center gap-3 px-3.5 pt-3">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/10 text-[var(--vyme-text)]">
          <MessageCircleQuestion size={15} />
        </span>
        <span className="flex items-center gap-2">
          <span className="font-serif-app text-[16px] font-semibold">A question for you</span>
          <span className="rounded-[5px] bg-white/[0.08] px-1.5 py-0.5 font-mono-app text-[11px] text-[var(--vyme-text-2)]">askUserQuestion</span>
        </span>
      </div>
      <div className="max-h-[42vh] space-y-4 overflow-y-auto px-3.5 py-3">
        {request.questions.map((q, qi) => {
          const picks = selected[q.question] || [];
          return (
            <div key={qi}>
              <div className="mb-2 flex items-start gap-2">
                {q.header && (
                  <span className="mt-0.5 shrink-0 rounded-md bg-white/[0.08] px-1.5 py-0.5 font-interface text-[11px] text-[var(--vyme-text-2)]">{q.header}</span>
                )}
                <div className="font-sans-app text-[15px] leading-snug text-[var(--vyme-text)]">{q.question}</div>
              </div>
              <div className="space-y-1.5">
                {(q.options || []).map((opt) => {
                  const active = picks.includes(opt.label);
                  return (
                    <button
                      key={opt.label}
                      type="button"
                      onClick={() => toggle(q.question, opt.label, Boolean(q.multiSelect))}
                      className={cn(
                        'flex w-full items-start gap-2.5 rounded-[10px] border px-3 py-2 text-left transition',
                        active ? 'border-white/40 bg-white/[0.1]' : 'border-[var(--vyme-border)] bg-white/[0.025] hover:bg-white/[0.06]',
                      )}
                    >
                      <span
                        className={cn(
                          'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center border border-white/40',
                          q.multiSelect ? 'rounded-[4px]' : 'rounded-full',
                          active && 'border-white bg-white text-black',
                        )}
                      >
                        {active && <Check size={11} strokeWidth={3} />}
                      </span>
                      <span className="min-w-0">
                        <span className="block font-interface text-[14px] text-[var(--vyme-text)]">{opt.label}</span>
                        {opt.description && <span className="mt-0.5 block font-sans-app text-[12.5px] text-[var(--vyme-muted)]">{opt.description}</span>}
                      </span>
                    </button>
                  );
                })}
                <input
                  value={custom[q.question] || ''}
                  onChange={(e) => setCustom({ ...custom, [q.question]: e.target.value })}
                  placeholder="Other (type your answer)…"
                  className="w-full rounded-[10px] border border-[var(--vyme-border)] bg-white/[0.03] px-3 py-2 font-sans-app text-[14px] text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)] focus:border-white/30"
                />
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex justify-end gap-2 px-3.5 pb-3.5">
        <button
          type="button"
          onClick={submit}
          className="rounded-[10px] bg-[#5fd97a] px-4 py-2 text-[14px] font-interface font-medium text-[#0c1f12] hover:bg-[#6ee689]"
        >
          Send answer
        </button>
      </div>
    </div>
  );
}

export function PlanApprovalPanel({ request, onRespond }: { request: PlanApprovalRequest; onRespond: (approved: boolean) => void }) {
  return (
    <div className="mx-4 mb-2 rounded-[14px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)] shadow-lg animate-fade-up">
      <div className="flex items-center gap-3 px-3.5 pt-3">
        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/10 text-[var(--vyme-text)]">
          <MapIcon size={15} />
        </span>
        <span className="font-serif-app text-[16px] font-semibold">Plan ready</span>
      </div>
      {request.reason && (
        <div className="mx-3.5 mt-2.5 max-h-[26vh] overflow-y-auto rounded-[10px] bg-white/[0.045] px-3 py-2.5 font-sans-app text-[14px] leading-relaxed whitespace-pre-wrap text-[var(--vyme-text-2)]">
          {request.reason}
        </div>
      )}
      <div className="px-3.5 pt-2.5 font-sans-app text-[13px] leading-relaxed text-[var(--vyme-muted)]">
        Approve to execute the plan. Choose "Keep refining" to type your change requests in the input box — the AI will revise the plan and resubmit until you are satisfied.
      </div>
      <div className="flex items-center gap-2 px-3.5 pt-3 pb-3.5">
        <button
          type="button"
          onClick={() => onRespond(false)}
          className="flex-1 rounded-[10px] border border-[var(--vyme-border)] bg-white/[0.05] px-3 py-2.5 text-[15px] font-interface text-[var(--vyme-text)] transition hover:bg-white/10"
        >
          Keep refining
        </button>
        <button
          type="button"
          onClick={() => onRespond(true)}
          className="flex-1 rounded-[10px] bg-[#5fd97a] px-3 py-2.5 text-[15px] font-interface font-medium text-[#0c1f12] transition hover:bg-[#6ee689]"
        >
          Approve and implement
        </button>
      </div>
    </div>
  );
}

export function TodoBar({ todos }: { todos: TodoItem[] }) {
  const [expanded, setExpanded] = useState(false);
  if (!todos || todos.length === 0) return null;
  const done = todos.filter((t) => t.status === 'completed').length;
  const current = todos.find((t) => t.status === 'in_progress') || todos.find((t) => t.status === 'pending');
  const allDone = done === todos.length;
  return (
    <div className="mx-4 mb-2 rounded-[12px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)]/95">
      <button type="button" onClick={() => setExpanded(!expanded)} className="flex w-full items-center gap-2.5 px-3 py-2 text-left">
        <ListChecks size={16} className="shrink-0 text-[var(--vyme-blue)]" />
        <span className="shrink-0 font-interface text-[13px] font-medium text-[var(--vyme-text)]">Tasks</span>
        <span className="shrink-0 rounded-full bg-white/[0.07] px-2 py-0.5 font-mono-app text-[11px] text-[var(--vyme-text-2)]">
          {allDone ? 'All done' : `${done}/${todos.length} done`}
        </span>
        <span className="min-w-0 flex-1 truncate font-sans-app text-[13px] text-[var(--vyme-muted)]">{current ? current.content : ''}</span>
        {expanded ? <ChevronDown size={16} className="shrink-0 text-[var(--vyme-muted)]" /> : <ChevronUp size={16} className="shrink-0 text-[var(--vyme-muted)]" />}
      </button>
      {expanded && (
        <div className="space-y-1 border-t border-[var(--vyme-border)] px-3 py-2">
          {todos.map((t) => (
            <div key={t.id} className="flex items-start gap-2 py-0.5">
              {t.status === 'completed' ? (
                <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-[var(--vyme-diff-add)]" />
              ) : t.status === 'in_progress' ? (
                <CircleDot size={15} className="mt-0.5 shrink-0 text-[var(--vyme-blue)]" />
              ) : (
                <Circle size={15} className="mt-0.5 shrink-0 text-[var(--vyme-muted)]" />
              )}
              <span
                className={cn(
                  'font-sans-app text-[13.5px] leading-snug',
                  t.status === 'completed' ? 'text-[var(--vyme-muted)] line-through decoration-white/20' : 'text-[var(--vyme-text)]',
                )}
              >
                {t.content}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Check({ size, strokeWidth = 2 }: { size: number; strokeWidth?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  );
}
