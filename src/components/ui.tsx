import { useEffect, type ReactNode } from 'react';
import { X, Sparkles, Asterisk, Gem, Bot, Cpu, Cloud, Brain, Zap, Moon, Box, Circle } from 'lucide-react';
import { cn } from '../lib/utils';

export function Toggle({
  checked,
  onChange,
  disabled,
  size = 'md',
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  size?: 'sm' | 'md';
}) {
  const w = size === 'sm' ? 'w-9 h-5' : 'w-11 h-6';
  const knob = size === 'sm' ? 'h-3.5 w-3.5' : 'h-[18px] w-[18px]';
  const shift = size === 'sm' ? 'translate-x-4' : 'translate-x-5';
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative shrink-0 rounded-full transition-colors duration-150 disabled:opacity-40',
        w,
        checked ? 'bg-[var(--vyme-text)]' : 'bg-[var(--vyme-surface-3)]',
      )}
    >
      <span
        className={cn(
          'absolute left-[3px] top-1/2 -translate-y-1/2 rounded-full transition-transform duration-150',
          knob,
          checked ? `${shift} bg-[var(--vyme-bg)]` : 'translate-x-0 bg-[var(--vyme-muted)]',
        )}
      />
    </button>
  );
}

export function IconButton({
  children,
  onClick,
  label,
  className,
  disabled,
  active,
}: {
  children: ReactNode;
  onClick?: () => void;
  label: string;
  className?: string;
  disabled?: boolean;
  active?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'inline-flex h-10 w-10 items-center justify-center rounded-full text-[var(--vyme-text)] transition-colors hover:bg-white/8 active:bg-white/12 disabled:opacity-35',
        active && 'bg-white/10',
        className,
      )}
    >
      {children}
    </button>
  );
}

export function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label="Back"
      onClick={onClick}
      className="flex h-10 w-10 items-center justify-center rounded-full bg-white/[0.06] text-[var(--vyme-text)] transition hover:bg-white/10"
    >
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="19" y1="12" x2="5" y2="12" />
        <polyline points="12 19 5 12 12 5" />
      </svg>
    </button>
  );
}

export function Sheet({
  open,
  onClose,
  title,
  children,
  footer,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center sm:items-center">
      <div className="absolute inset-0 bg-black/60 animate-fade-in" onClick={onClose} />
      <div
        className={cn(
          'relative z-10 flex max-h-[88vh] w-full flex-col overflow-hidden border border-[var(--vyme-border)] bg-[var(--vyme-surface)] shadow-2xl animate-sheet-up',
          'rounded-t-[24px] sm:rounded-[20px] sm:animate-pop',
          wide ? 'sm:max-w-2xl' : 'sm:max-w-lg',
        )}
      >
        {title && (
          <div className="flex items-center justify-between border-b border-[var(--vyme-border)] px-5 py-4">
            <h2 className="font-serif-app text-[19px] font-semibold text-[var(--vyme-text)]">{title}</h2>
            <button type="button" onClick={onClose} aria-label="Close" className="rounded-full p-2 text-[var(--vyme-muted)] hover:bg-white/10 hover:text-white">
              <X size={18} />
            </button>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="border-t border-[var(--vyme-border)] px-5 py-3 pb-safe">{footer}</div>}
      </div>
    </div>
  );
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Delete',
  onConfirm,
  onCancel,
  destructive = true,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
  destructive?: boolean;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-5">
      <div className="absolute inset-0 bg-black/60" onClick={onCancel} />
      <div className="relative z-10 w-full max-w-sm rounded-[20px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)] p-5 shadow-2xl animate-pop">
        <h3 className="font-serif-app text-[19px] font-semibold">{title}</h3>
        <p className="mt-2 text-[14px] leading-relaxed text-[var(--vyme-text-2)]">{message}</p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onCancel} className="rounded-full px-4 py-2 text-[14px] text-[var(--vyme-text-2)] hover:bg-white/8">
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={cn(
              'rounded-full px-4 py-2 text-[14px] font-medium',
              destructive ? 'bg-[#f87171]/15 text-[#f87171] hover:bg-[#f87171]/25' : 'bg-white text-black hover:bg-white/90',
            )}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ProviderIcon({
  id,
  name,
  type,
  size = 42,
  className,
}: {
  id?: string;
  name?: string;
  type?: string;
  size?: number;
  className?: string;
}) {
  const key = `${id || ''} ${name || ''}`.toLowerCase();
  const iconSize = Math.round(size * 0.5);
  let Icon = Sparkles;
  if (key.includes('anthropic') || key.includes('claude')) Icon = Asterisk;
  else if (key.includes('google') || key.includes('gemini')) Icon = Gem;
  else if (key.includes('deepseek')) Icon = Brain;
  else if (key.includes('qwen') || key.includes('alibaba')) Icon = Cloud;
  else if (key.includes('xai') || key.includes('grok')) Icon = Zap;
  else if (key.includes('kimi') || key.includes('moonshot')) Icon = Moon;
  else if (key.includes('openai')) Icon = Sparkles;
  else if (key.includes('z.ai') || key.includes('zai') || key.includes('zhipu')) Icon = Box;
  else if (key.includes('minimax')) Icon = Cpu;
  else if (key.includes('xiaomi') || key.includes('mimo')) Icon = Bot;
  else if (type === 'ANTHROPIC') Icon = Asterisk;
  else if (type === 'GEMINI') Icon = Gem;
  else if (type === 'OPENAI') Icon = Sparkles;
  else Icon = Circle;
  return (
    <div
      className={cn('flex shrink-0 items-center justify-center rounded-[12px] bg-white/[0.07] text-[var(--vyme-text)]', className)}
      style={{ width: size, height: size }}
    >
      <Icon size={iconSize} strokeWidth={1.7} />
    </div>
  );
}

export function Segmented({
  options,
  value,
  onChange,
}: {
  options: { label: string; value: string }[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex rounded-full bg-white/[0.06] p-1">
      {options.map((opt) => (
        <button
          key={opt.value}
          type="button"
          onClick={() => onChange(opt.value)}
          className={cn(
            'flex-1 rounded-full px-3 py-1.5 text-[13px] font-interface transition-colors',
            value === opt.value ? 'bg-[var(--vyme-text)] text-[var(--vyme-bg)]' : 'text-[var(--vyme-muted)] hover:text-[var(--vyme-text)]',
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg className={cn('animate-spin', className)} width={size} height={size} viewBox="0 0 24 24" fill="none">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5" opacity="0.2" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}
