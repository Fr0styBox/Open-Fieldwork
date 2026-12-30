'use client';
import { useEffect, useRef, useState } from 'react';
import { Mail, RotateCcw } from 'lucide-react';
import { api, save } from '@/lib/api';
import {
  changedTemplate,
  insertToken,
  templateProblem,
  tokenLabels,
  type EmailMessage,
  type EmailTemplate,
} from '@/lib/email-templates';
import { Button, ErrorMessage, Field, Loading, Select } from '../ui';

/**
 * The new invoice email template, changed for this delivery only. Each invoice fills its own variables when its email
 * is composed; the saved template in Settings is not changed. `onChange` receives the edited template, or null while
 * it matches the saved one.
 */
export function BatchMessageEditor({
  invoiceId,
  onChange,
  onProblem,
}: {
  invoiceId?: string;
  onChange: (template: EmailMessage | null) => void;
  onProblem: (problem: string | null) => void;
}) {
  const [saved, setSaved] = useState<EmailTemplate | null>(null),
    [edited, setEdited] = useState<EmailMessage>({ subject: '', body: '' });
  const [error, setError] = useState(''),
    [preview, setPreview] = useState<EmailMessage | null>(null),
    [busy, setBusy] = useState(false);
  const subjectRef = useRef<HTMLInputElement>(null),
    bodyRef = useRef<HTMLTextAreaElement>(null),
    last = useRef<'subject' | 'body'>('body');
  const report = useRef({ onChange, onProblem });
  report.current = { onChange, onProblem };
  useEffect(() => {
    let live = true;
    api<{ items: EmailTemplate[] }>('email-templates')
      .then((result) => {
        const template = result.items.find((item) => item.kind === 'INVOICE');
        if (!live) return;
        if (!template) {
          setError('The invoice email template could not load.');
          return;
        }
        setSaved(template);
        setEdited({ subject: template.subject, body: template.body });
      })
      .catch((failure) => {
        if (live) setError(failure instanceof Error ? failure.message : 'The invoice email template could not load.');
      });
    return () => {
      live = false;
    };
  }, []);
  const problem = saved ? templateProblem(edited, saved.tokens) : null;
  useEffect(() => {
    if (!saved) return;
    report.current.onProblem(problem);
    report.current.onChange(problem ? null : changedTemplate(saved, edited));
    setPreview(null);
  }, [saved, edited, problem]);
  if (error) return <ErrorMessage message={error} />;
  if (!saved) return <Loading />;
  const changed = !!changedTemplate(saved, edited);
  function insert(token: string) {
    if (!token) return;
    const field = last.current === 'subject' ? subjectRef.current : bodyRef.current;
    const text = last.current === 'subject' ? edited.subject : edited.body;
    const next = insertToken(text, field?.selectionStart ?? text.length, field?.selectionEnd ?? text.length, token);
    setEdited((current) =>
      last.current === 'subject' ? { ...current, subject: next.text } : { ...current, body: next.text },
    );
    requestAnimationFrame(() => {
      field?.focus();
      field?.setSelectionRange(next.caret, next.caret);
    });
  }
  async function showPreview() {
    if (!invoiceId || problem) return;
    setBusy(true);
    try {
      setPreview(
        await save<EmailMessage>('email-templates/preview', {
          kind: 'INVOICE',
          documentId: invoiceId,
          subject: edited.subject,
          body: edited.body,
        }),
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The preview could not load.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="batch-message" open={changed}>
      <summary>
        <Mail size={14} />
        Message for these emails{changed ? <small>Changed for this delivery</small> : <small>Saved template</small>}
      </summary>
      <p className="invoicing-help">
        Each invoice fills in its own details. This changes the message for this delivery only; administrators set the
        saved template in Settings → Email templates.
      </p>
      <Field label="Subject">
        <input
          ref={subjectRef}
          value={edited.subject}
          maxLength={200}
          onFocus={() => {
            last.current = 'subject';
          }}
          onChange={(event) =>
            setEdited((current) => ({ ...current, subject: event.target.value.replace(/[\r\n]/g, ' ') }))
          }
        />
      </Field>
      <Field label="Message">
        <textarea
          ref={bodyRef}
          rows={5}
          maxLength={5000}
          value={edited.body}
          onFocus={() => {
            last.current = 'body';
          }}
          onChange={(event) => setEdited((current) => ({ ...current, body: event.target.value }))}
        />
      </Field>
      {problem && (
        <p className="email-size-note" role="alert">
          {problem}
        </p>
      )}
      <div className="email-template-actions">
        <Select
          aria-label="Insert a variable into the delivery message"
          value=""
          onChange={(event) => insert(event.target.value)}
        >
          <option value="">Insert variable</option>
          {saved.tokens.map((token) => (
            <option key={token} value={token}>
              {tokenLabels[token] ?? token} · {`{{${token}}}`}
            </option>
          ))}
        </Select>
        <Button
          type="button"
          variant="secondary"
          disabled={busy || !invoiceId || !!problem}
          onClick={() => void showPreview()}
        >
          Preview with the first selected invoice
        </Button>
        {changed && (
          <Button type="button" variant="ghost" onClick={() => setEdited({ subject: saved.subject, body: saved.body })}>
            <RotateCcw size={14} />
            Use the saved template
          </Button>
        )}
      </div>
      {preview && (
        <div className="email-template-preview" aria-label="Preview with the first selected invoice">
          <small>Preview with the first selected invoice</small>
          <strong>{preview.subject}</strong>
          <p>{preview.body}</p>
        </div>
      )}
    </details>
  );
}
