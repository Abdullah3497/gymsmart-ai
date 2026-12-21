import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, ChevronRight, Loader2 } from 'lucide-react';

export function Card({ children, className = '' }) {
  return (
    <div
      className={`rounded-2xl border border-slate-200 bg-white shadow-card dark:border-slate-800 dark:bg-slate-900 ${className}`}
    >
      {children}
    </div>
  );
}

export function Button({ children, variant = 'primary', className = '', ...props }) {
  const styles = {
    primary: 'bg-accent text-white hover:bg-accent-dark',
    secondary:
      'border border-slate-200 bg-white text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:bg-slate-800',
    ghost: 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800',
    danger: 'bg-red-600 text-white hover:bg-red-700',
  };
  return (
    <button
      className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition disabled:opacity-50 ${styles[variant]} ${className}`}
      {...props}
    >
      {children}
    </button>
  );
}

export function Input({ label, id, error, ...props }) {
  return (
    <label className="block space-y-1.5" htmlFor={id}>
      {label && <span className="text-sm font-medium text-slate-700 dark:text-slate-200">{label}</span>}
      <input
        id={id}
        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none ring-accent/30 focus:ring-2 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
        {...props}
      />
      {error && <span className="text-xs text-red-600">{error}</span>}
    </label>
  );
}

export function Select({ label, id, children, ...props }) {
  return (
    <label className="block space-y-1.5" htmlFor={id}>
      {label && <span className="text-sm font-medium text-slate-700 dark:text-slate-200">{label}</span>}
      <select
        id={id}
        className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none ring-accent/30 focus:ring-2 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
        {...props}
      >
        {children}
      </select>
    </label>
  );
}

export function Textarea({ label, id, ...props }) {
  return (
    <label className="block space-y-1.5" htmlFor={id}>
      {label && <span className="text-sm font-medium text-slate-700 dark:text-slate-200">{label}</span>}
      <textarea
        id={id}
        className="min-h-[120px] w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none ring-accent/30 focus:ring-2 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
        {...props}
      />
    </label>
  );
}

export function Badge({ children, tone = 'slate' }) {
  const map = {
    slate: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
    green: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
    amber: 'bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
    red: 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-200',
    teal: 'bg-teal-50 text-teal-800 dark:bg-teal-950 dark:text-teal-200',
  };
  return (
    <span className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${map[tone]}`}>{children}</span>
  );
}

export function EmptyState({ title, body, action }) {
  return (
    <div className="rounded-2xl border border-dashed border-slate-300 px-6 py-14 text-center dark:border-slate-700">
      <h3 className="font-display text-lg text-slate-900 dark:text-white">{title}</h3>
      <p className="mt-2 text-sm text-slate-500">{body}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Skeleton({ className = '' }) {
  return <div className={`animate-pulse rounded-xl bg-slate-200 dark:bg-slate-800 ${className}`} />;
}

export function Modal({ open, title, children, onClose, wide = false }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => event.key === 'Escape' && onClose?.();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm animate-[fadeIn_120ms_ease-out]"
      onMouseDown={(event) => event.target === event.currentTarget && onClose?.()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className={`max-h-[90vh] w-full ${wide ? 'max-w-2xl' : 'max-w-lg'} overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-700 dark:bg-slate-900`}
      >
        <div className="mb-4 flex items-center justify-between gap-4">
          <h2 className="font-display text-xl text-slate-900 dark:text-white">{title}</h2>
          <button
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            type="button"
            aria-label="Close"
          >
            ✕
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function ConfirmDialog({ open, title, body, confirmLabel = 'Confirm', onConfirm, onClose, danger }) {
  if (!open) return null;
  return (
    <Modal open={open} title={title} onClose={onClose}>
      <p className="text-sm text-slate-600 dark:text-slate-300">{body}</p>
      <div className="mt-6 flex justify-end gap-2">
        <Button variant="secondary" type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button variant={danger ? 'danger' : 'primary'} type="button" onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}

export function PageHeader({ title, subtitle, actions }) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1 className="font-display text-2xl text-slate-900 dark:text-white md:text-3xl">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {actions}
    </div>
  );
}

/** Today's date (YYYY-MM-DD) in Pakistan time — gym days follow Asia/Karachi, not UTC. */
export function gymToday(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(date);
}

export function pkr(n) {
  if (n === null || n === undefined) return '—';
  return `PKR ${Number(n).toLocaleString('en-PK')}`;
}

export function formatDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('en-PK', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Karachi',
  });
}

const STATUS_LABELS = {
  pending_payment: 'Awaiting payment',
  scheduled: 'Scheduled',
  manual_review: 'Manual review',
  bank_transfer: 'Bank transfer',
  jazzcash: 'JazzCash',
  easypaisa: 'Easypaisa',
};

/** Human label for a status or method value (e.g. pending_payment → Awaiting payment). */
export function statusLabel(status) {
  if (!status) return '—';
  if (STATUS_LABELS[status]) return STATUS_LABELS[status];
  return String(status).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

export function StatusBadge({ status }) {
  return <Badge tone={statusTone(status)}>{statusLabel(status)}</Badge>;
}

export function statusTone(status) {
  if (status === 'scheduled' || status === 'converted') return 'teal';
  if (status === 'pending_payment' || status === 'frozen' || status === 'contacted' || status === 'new') return 'amber';
  if (status === 'cancelled' || status === 'voided' || status === 'refunded' || status === 'void' || status === 'refund' || status === 'closed') return 'slate';
  if (status === 'active' || status === 'paid' || status === 'approved' || status === 'sent') return 'green';
  if (
    status === 'partial' ||
    status === 'draft' ||
    status === 'pending' ||
    status === 'queued' ||
    status === 'processing' ||
    status === 'sending' ||
    status === 'manual_review'
  ) return 'amber';
  if (status === 'delivered') return 'green';
  if (status === 'expired' || status === 'archived' || status === 'failed') return 'red';
  return 'slate';
}

export function BackLink({ to, children }) {
  return (
    <Link
      to={to}
      className="mb-3 inline-flex items-center gap-1.5 rounded-lg text-sm font-medium text-slate-500 hover:text-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 dark:text-slate-400"
    >
      <ArrowLeft size={16} aria-hidden="true" />
      {children}
    </Link>
  );
}

/** Breadcrumb trail: items = [{ label, to? }]; the last item is the current page. */
export function Breadcrumbs({ items }) {
  return (
    <nav aria-label="Breadcrumb" className="mb-3">
      <ol className="flex flex-wrap items-center gap-1 text-sm text-slate-500 dark:text-slate-400">
        {items.map((item, index) => (
          <li key={`${item.label}-${index}`} className="flex items-center gap-1">
            {index > 0 && <ChevronRight size={14} aria-hidden="true" className="text-slate-400" />}
            {item.to && index < items.length - 1 ? (
              <Link to={item.to} className="rounded hover:text-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
                {item.label}
              </Link>
            ) : (
              <span aria-current="page" className="font-medium text-slate-700 dark:text-slate-200">
                {item.label}
              </span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function LoadingState({ label = 'Loading…', rows = 3 }) {
  return (
    <div role="status" aria-live="polite" className="space-y-3">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-14 w-full" />
      ))}
    </div>
  );
}

export function Spinner({ className = '' }) {
  return <Loader2 className={`animate-spin ${className}`} size={16} aria-hidden="true" />;
}

export function ErrorState({ title = 'Something went wrong', message, onRetry }) {
  return (
    <div role="alert" className="rounded-2xl border border-red-200 bg-red-50 px-6 py-10 text-center dark:border-red-900/60 dark:bg-red-950/40">
      <AlertTriangle className="mx-auto text-red-500" aria-hidden="true" />
      <h3 className="mt-3 font-display text-lg text-red-800 dark:text-red-200">{title}</h3>
      {message && <p className="mt-1 text-sm text-red-700 dark:text-red-300">{message}</p>}
      {onRetry && (
        <Button variant="secondary" className="mt-4" type="button" onClick={onRetry}>
          Try again
        </Button>
      )}
    </div>
  );
}

const STAT_TONES = {
  teal: 'from-teal-500/15 to-teal-500/0 text-teal-700 dark:text-teal-300',
  amber: 'from-amber-500/15 to-amber-500/0 text-amber-700 dark:text-amber-300',
  red: 'from-red-500/15 to-red-500/0 text-red-700 dark:text-red-300',
  blue: 'from-sky-500/15 to-sky-500/0 text-sky-700 dark:text-sky-300',
  violet: 'from-violet-500/15 to-violet-500/0 text-violet-700 dark:text-violet-300',
  slate: 'from-slate-500/10 to-slate-500/0 text-slate-700 dark:text-slate-300',
};

export function StatCard({ label, value, hint, icon: Icon, tone = 'teal', to }) {
  const body = (
    <Card className={`relative overflow-hidden p-5 transition ${to ? 'hover:-translate-y-0.5 hover:shadow-lg' : ''}`}>
      <div className={`pointer-events-none absolute inset-0 bg-gradient-to-br ${STAT_TONES[tone] || STAT_TONES.teal}`} />
      <div className="relative flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</p>
          <p className="mt-2 truncate font-display text-2xl text-slate-900 dark:text-white">{value}</p>
          {hint && <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{hint}</p>}
        </div>
        {Icon && (
          <span className={`rounded-xl bg-white/70 p-2.5 shadow-sm dark:bg-white/5 ${(STAT_TONES[tone] || '').split(' ').filter((c) => c.startsWith('text-') || c.startsWith('dark:text-')).join(' ')}`}>
            <Icon size={20} aria-hidden="true" />
          </span>
        )}
      </div>
    </Card>
  );
  return to ? (
    <Link to={to} className="block rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
      {body}
    </Link>
  ) : (
    body
  );
}

/** Reason prompt used for voids, refunds, overrides, cancellations and freezes. */
export function ReasonDialog({ open, title, body, confirmLabel = 'Confirm', danger, onClose, onConfirm, children, busy }) {
  return (
    <Modal open={open} title={title} onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const data = Object.fromEntries(new FormData(event.currentTarget).entries());
          onConfirm(data);
        }}
        className="space-y-4"
      >
        {body && <p className="text-sm text-slate-600 dark:text-slate-300">{body}</p>}
        {children}
        <Textarea id="reason-input" name="reason" label="Reason (recorded in the audit log)" required minLength={3} maxLength={300} />
        <div className="flex justify-end gap-2">
          <Button variant="secondary" type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} type="submit" disabled={busy}>
            {busy && <Spinner />} {confirmLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
