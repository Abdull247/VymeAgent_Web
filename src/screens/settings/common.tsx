import type { ReactNode } from 'react';
import { Spinner } from '../../components/ui';
import { cn } from '../../lib/utils';

export function SectionTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="mb-6 mt-6">
      <h1 className="font-serif-app text-[32px] font-semibold leading-tight text-[var(--vyme-text)]">{title}</h1>
      {subtitle && <p className="mt-1.5 font-sans-app text-[13.5px] leading-relaxed text-[var(--vyme-muted)]">{subtitle}</p>}
    </div>
  );
}

export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('overflow-hidden rounded-[18px] bg-[var(--vyme-surface)]', className)}>{children}</div>;
}

export function LoadingBlock() {
  return (
    <div className="flex justify-center py-10 text-[var(--vyme-muted)]">
      <Spinner size={20} />
    </div>
  );
}

export const inputCls =
  'w-full rounded-[12px] border border-[var(--vyme-border)] bg-white/[0.04] px-3.5 py-2.5 font-sans-app text-[15px] text-[var(--vyme-text)] outline-none placeholder:text-[var(--vyme-subtle)] focus:border-white/30';

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block font-interface text-[12.5px] text-[var(--vyme-text-2)]">{label}</span>
      {children}
      {hint && <span className="mt-1 block font-sans-app text-[12px] leading-snug text-[var(--vyme-muted)]">{hint}</span>}
    </label>
  );
}

export function Row({
  title,
  description,
  children,
  border = true,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
  border?: boolean;
}) {
  return (
    <div className={cn('flex items-start justify-between gap-4 px-4 py-3.5', border && 'border-t border-[var(--vyme-border)]')}>
      <div className="min-w-0 flex-1">
        <div className="font-interface text-[14.5px] text-[var(--vyme-text)]">{title}</div>
        {description && <div className="mt-0.5 font-sans-app text-[12.5px] leading-relaxed text-[var(--vyme-muted)]">{description}</div>}
      </div>
      {children && <div className="shrink-0 pt-0.5">{children}</div>}
    </div>
  );
}

export function ScopeBadge({ scope }: { scope: 'global' | 'project' }) {
  return (
    <span className="rounded-full bg-white/[0.07] px-2.5 py-0.5 font-interface text-[11px] text-[var(--vyme-text-2)]">
      {scope === 'project' ? 'Project' : 'Global'}
    </span>
  );
}
