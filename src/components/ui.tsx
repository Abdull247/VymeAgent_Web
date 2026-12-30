import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X, Cloud } from 'lucide-react';
import { cn } from '../lib/utils';
import { pushBackHandler } from '../lib/back';
import { ModelLogo, providerBrandKey } from './ModelLogo';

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

/** Button with a small click ripple. Colors come from the text color (currentColor). */
export function RippleButton({
  children,
  onClick,
  className,
  disabled,
  title,
  ariaLabel,
}: {
  children: ReactNode;
  onClick?: () => void;
  className?: string;
  disabled?: boolean;
  title?: string;
  ariaLabel?: string;
}) {
  const [drops, setDrops] = useState<{ id: number; x: number; y: number; size: number }[]>([]);

  const startRipple = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const size = Math.max(rect.width, rect.height) * 2.2;
    const id = Date.now() + Math.random();
    setDrops((prev) => [...prev, { id, x: e.clientX - rect.left - size / 2, y: e.clientY - rect.top - size / 2, size }]);
    window.setTimeout(() => setDrops((prev) => prev.filter((d) => d.id !== id)), 520);
  };

  return (
    <button
      type="button"
      aria-label={ariaLabel}
      title={title}
      disabled={disabled}
      onPointerDown={startRipple}
      onClick={onClick}
      className={cn('relative overflow-hidden', className)}
    >
      {drops.map((d) => (
        <span key={d.id} className="ripple-dot" style={{ left: d.x, top: d.y, width: d.size, height: d.size }} />
      ))}
      <span className="relative z-[1] flex items-center justify-center gap-1.5">{children}</span>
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

/**
 * Bottom sheet on phones, centered dialog on desktop.
 * Rendered in a portal on document.body so it is never clipped to the sidebar,
 * and it keeps a closing animation after `open` turns false.
 */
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
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (open) {
      setMounted(true);
      let inner = 0;
      const outer = window.requestAnimationFrame(() => {
        inner = window.requestAnimationFrame(() => setShown(true));
      });
      return () => {
        window.cancelAnimationFrame(outer);
        window.cancelAnimationFrame(inner);
      };
    }
    setShown(false);
    if (!mounted) return;
    const timer = window.setTimeout(() => setMounted(false), 280);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    return pushBackHandler(() => onCloseRef.current());
  }, [open]);

  if (!mounted) return null;
  const active = open && shown;

  return createPortal(
    <div className={cn('fixed inset-0 z-[70] flex items-end justify-center sm:items-center', !open && 'pointer-events-none')}>
      <div
        className={cn('absolute inset-0 bg-black/60 transition-opacity duration-200 ease-out', active ? 'opacity-100' : 'opacity-0')}
        onClick={() => {
          if (open) onCloseRef.current();
        }}
      />
      <div
        role="dialog"
        aria-modal="true"
        className={cn(
          'relative z-10 flex max-h-[88vh] w-full flex-col overflow-hidden border border-[var(--vyme-border)] bg-[var(--vyme-surface)] shadow-2xl will-change-transform',
          'rounded-t-[24px] transition-[transform,opacity] duration-[280ms] ease-[cubic-bezier(0.22,1,0.36,1)] sm:rounded-[20px]',
          wide ? 'sm:max-w-2xl' : 'sm:max-w-lg',
          active
            ? 'translate-y-0 scale-100 opacity-100'
            : 'translate-y-full opacity-100 sm:translate-y-3 sm:scale-[0.97] sm:opacity-0',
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
    </div>,
    document.body,
  );
}

/**
 * Confirmation dialog. Rendered in a portal on document.body, with a smooth
 * open/close animation and a pending state for async confirm actions.
 */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Delete',
  pendingLabel,
  onConfirm,
  onCancel,
  destructive = true,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  pendingLabel?: string;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
  destructive?: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [mounted, setMounted] = useState(open);
  const [shown, setShown] = useState(false);
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;

  useEffect(() => {
    if (!open) setPending(false);
  }, [open]);

  useEffect(() => {
    if (open) {
      setMounted(true);
      let inner = 0;
      const outer = window.requestAnimationFrame(() => {
        inner = window.requestAnimationFrame(() => setShown(true));
      });
      return () => {
        window.cancelAnimationFrame(outer);
        window.cancelAnimationFrame(inner);
      };
    }
    setShown(false);
    if (!mounted) return;
    const timer = window.setTimeout(() => setMounted(false), 220);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    return pushBackHandler(() => {
      if (!pending) onCancelRef.current();
    });
  }, [open, pending]);

  if (!mounted) return null;
  const active = open && shown;

  const handleConfirm = async () => {
    if (pending) return;
    let result: void | Promise<void>;
    try {
      result = onConfirm();
    } catch {
      setPending(false);
      return;
    }
    if (result && typeof (result as Promise<void>).then === 'function') {
      setPending(true);
      try {
        await result;
      } catch {
        /* the caller shows the error toast */
      } finally {
        setPending(false);
      }
    }
  };

  return createPortal(
    <div className={cn('fixed inset-0 z-[80] flex items-center justify-center p-5', !open && 'pointer-events-none')}>
      <div
        className={cn('absolute inset-0 bg-black/60 transition-opacity duration-200 ease-out', active ? 'opacity-100' : 'opacity-0')}
        onClick={() => {
          if (open && !pending) onCancelRef.current();
        }}
      />
      <div
        role="alertdialog"
        aria-modal="true"
        className={cn(
          'relative z-10 w-full max-w-sm rounded-[20px] border border-[var(--vyme-border)] bg-[var(--vyme-surface)] p-5 shadow-2xl will-change-transform',
          'transition-[transform,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]',
          active ? 'scale-100 opacity-100' : 'scale-[0.95] opacity-0',
        )}
      >
        <h3 className="font-serif-app text-[19px] font-semibold">{title}</h3>
        <p className="mt-2 text-[14px] leading-relaxed text-[var(--vyme-text-2)]">{message}</p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            disabled={pending}
            onClick={onCancel}
            className="rounded-full px-4 py-2 text-[14px] text-[var(--vyme-text-2)] hover:bg-white/8 disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => void handleConfirm()}
            className={cn(
              'inline-flex min-w-[92px] items-center justify-center gap-1.5 rounded-full px-4 py-2 text-[14px] font-medium disabled:opacity-80',
              destructive ? 'bg-[#f87171]/15 text-[#f87171] hover:bg-[#f87171]/25' : 'bg-[var(--vyme-text)] text-[var(--vyme-bg)] hover:opacity-90',
            )}
          >
            {pending && <Spinner size={14} />}
            {pending ? `${pendingLabel || confirmLabel}…` : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function ProviderIcon({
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
  const brand = providerBrandKey(name || '', type);
  const logoSize = Math.round(size * 0.62);
  return (
    <div
      className={cn('flex shrink-0 items-center justify-center rounded-[12px] bg-white/[0.07] text-[var(--vyme-text)]', className)}
      style={{ width: size, height: size }}
    >
      {brand === 'other' ? (
        <Cloud size={Math.round(size * 0.5)} strokeWidth={1.7} className="text-[var(--vyme-muted)]" />
      ) : (
        <ModelLogo providerName={name} providerType={type} size={logoSize} />
      )}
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

/** Smooth vertical expand/collapse, modeled on the mobile app's AnimatedVisibility + expandVertically. */
export function Collapse({ open, children, className }: { open: boolean; children: ReactNode; className?: string }) {
  return (
    <div
      aria-hidden={!open}
      className={cn(
        'grid transition-[grid-template-rows,opacity] duration-[200ms] ease-out',
        open ? 'grid-rows-[1fr] opacity-100' : 'pointer-events-none grid-rows-[0fr] opacity-0',
        className,
      )}
    >
      <div className="min-h-0 overflow-hidden">{children}</div>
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
