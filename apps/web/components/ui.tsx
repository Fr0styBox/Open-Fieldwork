'use client';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { AlertCircle, ArrowRight, Check, ChevronDown, Inbox, LoaderCircle, Search, X } from 'lucide-react';
import { humanize } from '@/lib/api';

export function Badge({ status }: { status?: string }) {
  const value = (status || 'draft').toLowerCase();
  const tone = ['paid', 'approved', 'completed', 'active', 'won', 'assessment_completed'].includes(value)
    ? 'green'
    : ['overdue', 'late', 'declined', 'cancelled', 'changes_requested', 'bad_debt'].includes(value)
      ? 'red'
      : [
            'sent',
            'awaiting_response',
            'scheduled',
            'in_progress',
            'issued',
            'partial',
            'partially_paid',
            'new',
            'needs_approval',
            'today',
            'upcoming',
            'unscheduled',
            'action_required',
            'requires_invoicing',
            'lead',
          ].includes(value)
        ? 'amber'
        : 'gray';
  return (
    <span className={`badge ${tone}`}>
      <span />
      {humanize(status)}
    </span>
  );
}

export function Button({
  children,
  variant = 'primary',
  busy,
  className = '',
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  busy?: boolean;
}) {
  return (
    <button {...props} disabled={props.disabled || busy} className={`button ${variant} ${className}`}>
      {busy && <LoaderCircle size={16} className="spin" />}
      {children}
    </button>
  );
}

export function Field({
  label,
  children,
  hint,
  required,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
  required?: boolean;
}) {
  return (
    <label className="field">
      <span>
        {label}
        {required && <span className="required"> *</span>}
      </span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

export function SearchField({
  value,
  onChange,
  placeholder = 'Search…',
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <div className="search-field">
      <Search size={17} />
      <input
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {value && (
        <button aria-label="Clear search" onClick={() => onChange('')}>
          <X size={14} />
        </button>
      )}
    </div>
  );
}

export function Select({ children, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className="select-wrap">
      <select {...props}>{children}</select>
      <ChevronDown size={15} />
    </div>
  );
}

export function Modal({
  title,
  subtitle,
  children,
  onClose,
  wide,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!triggerRef.current && document.activeElement instanceof HTMLElement)
      triggerRef.current = document.activeElement;
    if (!dialog.open) dialog.showModal();
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      if (dialog.open) dialog.close();
      queueMicrotask(() => {
        // A Strict Mode effect replay or another open modal must keep its focus.
        if (dialog.open) return;
        const trigger = triggerRef.current;
        if (!trigger?.isConnected || trigger.matches(':disabled')) return;
        const openDialogs = Array.from(document.querySelectorAll('dialog[open]'));
        if (openDialogs.length && !openDialogs.some((open) => open.contains(trigger))) return;
        trigger.focus({ preventScroll: true });
      });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={`modal ${wide ? 'wide' : ''}`}
      aria-labelledby={titleId}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab' || event.defaultPrevented) return;
        const dialog = event.currentTarget;
        const active = document.activeElement;
        const activeDialog = active?.closest('dialog');
        if (activeDialog && activeDialog !== dialog) return;
        const controls = Array.from(
          dialog.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]'),
        ).filter(
          (element) =>
            element.tabIndex >= 0 &&
            !element.matches(':disabled') &&
            !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
            element.getClientRects().length > 0 &&
            getComputedStyle(element).visibility !== 'hidden',
        );
        const first = controls[0],
          last = controls[controls.length - 1];
        if (!first || !last) {
          event.preventDefault();
          dialog.focus();
          return;
        }
        if (event.shiftKey && (active === first || !dialog.contains(active))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
          event.preventDefault();
          first.focus();
        }
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal-inner">
        <header>
          <div>
            <h2 id={titleId}>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button ref={closeRef} type="button" className="icon-button" aria-label="Close dialog" onClick={onClose}>
            <X size={20} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

export function Form({
  children,
  onSubmit,
  submitLabel = 'Save',
  onCancel,
}: {
  children: ReactNode;
  onSubmit: (data: FormData) => Promise<void>;
  submitLabel?: string;
  onCancel?: () => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      await onSubmit(new FormData(event.currentTarget));
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit}>
      <fieldset disabled={busy} className="form-fields">
        {children}
      </fieldset>
      {error && <ErrorMessage message={error} />}
      <footer className="form-footer">
        {onCancel && (
          <Button variant="secondary" type="button" onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button busy={busy} type="submit">
          {submitLabel}
          <ArrowRight size={15} />
        </Button>
      </footer>
    </form>
  );
}

export function ErrorMessage({ message, retry }: { message: string; retry?: () => void }) {
  return (
    <div className="error-box" role="alert">
      <AlertCircle size={18} />
      <div>
        {message}
        {retry && (
          <button type="button" onClick={retry}>
            Try again
          </button>
        )}
      </div>
    </div>
  );
}
export function Loading() {
  return (
    <div className="loading" role="status">
      <LoaderCircle size={23} className="spin" />
      <span>Loading your workspace…</span>
    </div>
  );
}
export function Empty({
  title = 'Nothing here yet',
  text,
  action,
}: {
  title?: string;
  text?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Inbox size={28} />
      </div>
      <h3>{title}</h3>
      {text && <p>{text}</p>}
      {action}
    </div>
  );
}
export function Toast({ message, onClose }: { message: string; onClose: () => void }) {
  useEffect(() => {
    const timeout = setTimeout(onClose, 4500);
    return () => clearTimeout(timeout);
  }, [onClose]);
  return (
    <div className="toast" role="status">
      <Check size={18} />
      {message}
      <button aria-label="Dismiss notification" onClick={onClose}>
        <X size={16} />
      </button>
    </div>
  );
}
export function SectionTitle({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="section-title">
      <div>
        <h2>{title}</h2>
        {description && <p>{description}</p>}
      </div>
      {action}
    </div>
  );
}
export const value = (data: FormData, key: string) => String(data.get(key) || '');
export const optional = (data: FormData, key: string) => value(data, key) || undefined;
export const cents = (data: FormData, key: string) => Math.round(Number(data.get(key) || 0) * 100);
