'use client';
import { AlertTriangle, Inbox, Loader2 } from 'lucide-react';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export function Card({ title, action, children, className }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cx('animate-in rounded-[var(--radius-card)] border border-navy-100 bg-white p-5 shadow-soft dark:border-navy-800 dark:bg-navy-900', className)}>
      {(title || action) && <header className="mb-4 flex items-center justify-between gap-3"><h2 className="text-base font-semibold">{title}</h2>{action}</header>}
      {children}
    </section>
  );
}

const TONES = {
  green: 'bg-emerald-50 text-emerald-700 ring-emerald-600/20 dark:bg-emerald-500/10 dark:text-emerald-300',
  blue: 'bg-sky-50 text-sky-700 ring-sky-600/20 dark:bg-sky-500/10 dark:text-sky-300',
  amber: 'bg-amber-50 text-amber-800 ring-amber-600/20 dark:bg-amber-500/10 dark:text-amber-300',
  red: 'bg-rose-50 text-rose-700 ring-rose-600/20 dark:bg-rose-500/10 dark:text-rose-300',
  gray: 'bg-navy-50 text-navy-700 ring-navy-600/20 dark:bg-navy-800 dark:text-navy-200',
  teal: 'bg-brand-50 text-brand-700 ring-brand-600/20 dark:bg-brand-500/10 dark:text-brand-300',
};
const STATUS_TONE: Record<string, keyof typeof TONES> = { booked: 'blue', checked_in: 'teal', completed: 'green', cancelled: 'gray', no_show: 'amber', allow: 'green', deny: 'red', granted: 'green', revoked: 'red', ordered: 'blue', collected: 'teal', resulted: 'green', high: 'red', low: 'amber', normal: 'green', issued: 'amber', paid: 'green', active: 'green' };
export function Badge({ children, tone }: { children: ReactNode; tone?: keyof typeof TONES }) {
  const t = tone ?? STATUS_TONE[String(children)] ?? 'gray';
  return <span className={cx('inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ring-1 ring-inset', TONES[t])}>{String(children).replace('_', ' ')}</span>;
}

export function Button({ variant = 'primary', loading, children, className, ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'danger'; loading?: boolean }) {
  const v = { primary: 'bg-brand-600 text-white hover:bg-brand-700 shadow-sm', ghost: 'bg-transparent text-navy-700 hover:bg-navy-50 dark:text-navy-100 dark:hover:bg-navy-800', danger: 'bg-rose-600 text-white hover:bg-rose-700' }[variant];
  return (
    <button {...p} disabled={p.disabled || loading} className={cx('inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold transition-all disabled:cursor-not-allowed disabled:opacity-60 active:scale-[.98]', v, className)}>
      {loading && <Loader2 className="size-4 animate-spin" aria-hidden />}{children}
    </button>
  );
}

const field = 'w-full rounded-xl border border-navy-200 bg-white px-3 py-2 text-sm transition focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30 focus:outline-none aria-[invalid=true]:border-rose-500 dark:border-navy-700 dark:bg-navy-950';
export function Field({ label, error, id, ...p }: InputHTMLAttributes<HTMLInputElement> & { label: string; error?: string; id: string }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-sm font-medium text-navy-700 dark:text-navy-200">{label}</label>
      <input id={id} aria-invalid={!!error} aria-describedby={error ? `${id}-err` : undefined} className={field} {...p} />
      {error && <p id={`${id}-err`} role="alert" className="text-xs text-rose-600">{error}</p>}
    </div>
  );
}
export function Select({ label, id, children, error, ...p }: SelectHTMLAttributes<HTMLSelectElement> & { label: string; id: string; error?: string }) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-sm font-medium text-navy-700 dark:text-navy-200">{label}</label>
      <select id={id} aria-invalid={!!error} className={field} {...p}>{children}</select>
      {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}
    </div>
  );
}

export function StatCard({ label, value, icon, hint, tone = 'teal' }: { label: string; value: ReactNode; icon: ReactNode; hint?: string; tone?: 'teal' | 'navy' | 'amber' | 'rose' }) {
  const bg = { teal: 'from-brand-500 to-emerald-400', navy: 'from-navy-700 to-indigo-500', amber: 'from-amber-500 to-orange-400', rose: 'from-rose-500 to-pink-400' }[tone];
  return (
    <div className="animate-in flex items-center gap-4 rounded-[var(--radius-card)] border border-navy-100 bg-white p-5 shadow-soft transition hover:-translate-y-0.5 dark:border-navy-800 dark:bg-navy-900">
      <div className={cx('grid size-12 place-items-center rounded-xl bg-gradient-to-br text-white shadow', bg)}>{icon}</div>
      <div><p className="text-sm text-navy-700/70 dark:text-navy-200/70">{label}</p><p className="text-2xl font-bold tracking-tight">{value}</p>{hint && <p className="text-xs text-navy-700/60 dark:text-navy-200/60">{hint}</p>}</div>
    </div>
  );
}

export function Table<T>({ rows, cols, empty = 'Nothing here yet' }: { rows: T[]; cols: { key: string; label: string; render: (r: T) => ReactNode }[]; empty?: string }) {
  if (!rows.length) return <Empty text={empty} />;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead><tr className="border-b border-navy-100 text-xs uppercase tracking-wide text-navy-700/60 dark:border-navy-800 dark:text-navy-200/60">{cols.map((c) => <th key={c.key} scope="col" className="px-3 py-2 font-semibold">{c.label}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-b border-navy-50 transition hover:bg-brand-50/40 dark:border-navy-800/60 dark:hover:bg-navy-800/40">{cols.map((c) => <td key={c.key} className="px-3 py-2.5">{c.render(r)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export const Skeleton = ({ className }: { className?: string }) => <div aria-hidden className={cx('animate-pulse rounded-lg bg-navy-100 dark:bg-navy-800', className)} />;
export const Loading = ({ rows = 3 }: { rows?: number }) => <div role="status" aria-label="Loading" className="space-y-3">{Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-10 w-full" />)}</div>;
export const Empty = ({ text }: { text: string }) => <div className="flex flex-col items-center gap-2 py-10 text-navy-700/60 dark:text-navy-200/60"><Inbox className="size-8" aria-hidden /><p className="text-sm">{text}</p></div>;
export function ErrorState({ error, onRetry }: { error: any; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
      <AlertTriangle className="mt-0.5 size-5 shrink-0" aria-hidden />
      <div className="flex-1"><p className="font-semibold">{error?.status === 403 ? 'Access restricted' : 'Could not load this'}</p><p>{error?.message ?? 'Unexpected error'}</p>{error?.requestId && <p className="mt-1 text-xs opacity-70">Ref: {error.requestId}</p>}</div>
      {onRetry && <Button variant="ghost" onClick={onRetry}>Retry</Button>}
    </div>
  );
}
