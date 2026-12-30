'use client';
import { useEffect, useState } from 'react';
import { ExternalLink, FilePlus2, History, PencilLine, Users } from 'lucide-react';
import { api, date, save, time } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  dayText,
  documentStatus,
  effectiveText,
  legalPath,
  placeholdersIn,
  problemText,
  startLabels,
  type LegalDocumentSummary,
  type LegalOverview,
  type LegalVersionDetail,
} from '@/lib/legal-documents';
import { Button, ErrorMessage, Loading, Modal, SectionTitle } from '../ui';
import { LegalText } from './legal-text';

/**
 * Settings → Legal documents (administrators). Each document is drafted, reviewed and published as a numbered version
 * from a chosen date; published versions never change and stay in the history. Nothing is published unless an
 * administrator publishes it.
 */
export function LegalDocumentsSettings({ refresh, notify }: { refresh: number; notify: (message: string) => void }) {
  const [tick, setTick] = useState(0);
  const resource = useResource<LegalOverview>('legal-documents', refresh + tick);
  const [starting, setStarting] = useState<LegalDocumentSummary | null>(null),
    [editing, setEditing] = useState<string | null>(null),
    [accepted, setAccepted] = useState<string | null>(null);
  const reload = () => setTick((value) => value + 1);
  return (
    <section className="card legal-settings">
      <SectionTitle
        title="Legal documents"
        description="Your Privacy Policy, Client Hub Terms and Data Retention and Deletion Policy. Published versions are linked from your client hub and request forms."
      />
      <p className="legal-settings-note">
        Open Fieldwork offers starter drafts that describe how Open Fieldwork works. They are not legal advice: complete
        them for your business, have them reviewed for the laws that apply to you, and publish them yourself.
      </p>
      {resource.loading && !resource.data ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        resource.data && (
          <div className="legal-document-list">
            {resource.data.documents.map((document) => (
              <div key={document.kind} className="legal-document-row">
                <div className="legal-document-main">
                  <h3>{document.title}</h3>
                  <p className="muted">{documentStatus(document, resource.data!.today)}</p>
                  {document.current?.requiresAcknowledgment && (
                    <p className="muted">
                      Clients accept it in the client hub: {document.current.acknowledgments} so far.{' '}
                      <button type="button" className="text-link" onClick={() => setAccepted(document.current!.id)}>
                        <Users size={12} />
                        Who accepted
                      </button>
                    </p>
                  )}
                </div>
                <div className="legal-document-actions">
                  {document.draft ? (
                    <Button variant="secondary" onClick={() => setEditing(document.draft!.id)}>
                      <PencilLine size={14} />
                      Edit draft
                    </Button>
                  ) : (
                    <Button variant="secondary" onClick={() => setStarting(document)}>
                      <FilePlus2 size={14} />
                      {document.current || document.upcoming ? 'Start a new version' : 'Start a draft'}
                    </Button>
                  )}
                  {document.current && (
                    <a className="button ghost" href={legalPath(document.publicUrl)} target="_blank" rel="noopener">
                      <ExternalLink size={14} />
                      Public page
                    </a>
                  )}
                </div>
                {!!document.history.length && (
                  <details className="legal-history">
                    <summary>
                      <History size={12} />
                      Published versions ({document.history.length})
                    </summary>
                    <ul>
                      {document.history.map((version) => (
                        <li key={version.id}>
                          <strong>Version {version.version}</strong> · {effectiveText(version, resource.data!.today)} ·
                          published {date(version.publishedAt)} by{' '}
                          {version.publishedBy?.name ?? 'someone no longer listed'}
                          {version.changeSummary ? ` · ${version.changeSummary}` : ''}
                          {version.requiresAcknowledgment ? ` · accepted by ${version.acknowledgments}` : ''}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </div>
            ))}
          </div>
        )
      )}
      {starting && (
        <StartDraft
          document={starting}
          onClose={() => setStarting(null)}
          onStarted={(id) => {
            setStarting(null);
            reload();
            setEditing(id);
          }}
        />
      )}
      {editing && (
        <DraftEditor
          id={editing}
          onClose={() => {
            setEditing(null);
            reload();
          }}
          notify={notify}
        />
      )}
      {accepted && <Acceptances id={accepted} onClose={() => setAccepted(null)} />}
    </section>
  );
}

function StartDraft({
  document,
  onClose,
  onStarted,
}: {
  document: LegalDocumentSummary;
  onClose: () => void;
  onStarted: (id: string) => void;
}) {
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  async function start(startFrom: 'STARTER' | 'BLANK' | 'PREVIOUS') {
    setBusy(startFrom);
    setError('');
    try {
      onStarted((await save<LegalVersionDetail>('legal-documents', { kind: document.kind, startFrom })).id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The draft could not be started.');
    } finally {
      setBusy('');
    }
  }
  return (
    <Modal
      title={`New draft: ${document.title}`}
      subtitle="A draft is private until you publish it. Choose what to start from."
      onClose={onClose}
    >
      <div className="legal-start-options">
        <Button variant="secondary" busy={busy === 'STARTER'} onClick={() => void start('STARTER')}>
          {startLabels.STARTER}
        </Button>
        <p className="muted">
          A draft that describes what Open Fieldwork records and does, with placeholders in double square brackets for
          your business details, retention periods and the laws that apply to you.
        </p>
        {document.capabilities.canCopyPrevious && (
          <>
            <Button variant="secondary" busy={busy === 'PREVIOUS'} onClick={() => void start('PREVIOUS')}>
              {startLabels.PREVIOUS}
            </Button>
            <p className="muted">Start from version {document.history[0]?.version}, to change part of it.</p>
          </>
        )}
        <Button variant="secondary" busy={busy === 'BLANK'} onClick={() => void start('BLANK')}>
          {startLabels.BLANK}
        </Button>
        <p className="muted">Paste text your lawyer prepared.</p>
      </div>
      {error && <ErrorMessage message={error} />}
    </Modal>
  );
}

function DraftEditor({ id, onClose, notify }: { id: string; onClose: () => void; notify: (message: string) => void }) {
  const [draft, setDraft] = useState<LegalVersionDetail | null>(null),
    [loadError, setLoadError] = useState('');
  const [title, setTitle] = useState(''),
    [body, setBody] = useState(''),
    [summary, setSummary] = useState(''),
    [ask, setAsk] = useState(false),
    [planned, setPlanned] = useState('');
  const [busy, setBusy] = useState(''),
    [error, setError] = useState(''),
    [showPreview, setShowPreview] = useState(false),
    [publishing, setPublishing] = useState(false),
    [discarding, setDiscarding] = useState(false),
    [leaving, setLeaving] = useState(false);
  function take(next: LegalVersionDetail) {
    setDraft(next);
    setTitle(next.title);
    setBody(next.body);
    setSummary(next.changeSummary ?? '');
    setAsk(next.requiresAcknowledgment);
    setPlanned(next.effectiveDate ?? '');
  }
  useEffect(() => {
    api<LegalVersionDetail>(`legal-documents/${id}`)
      .then(take)
      .catch((failure) => setLoadError(failure instanceof Error ? failure.message : 'The draft could not be loaded.'));
  }, [id]);
  if (loadError)
    return (
      <Modal title="Legal document" onClose={onClose}>
        <ErrorMessage message={loadError} />
      </Modal>
    );
  if (!draft)
    return (
      <Modal title="Legal document" onClose={onClose}>
        <Loading />
      </Modal>
    );
  const dirty =
    title !== draft.title ||
    body !== draft.body ||
    summary !== (draft.changeSummary ?? '') ||
    ask !== draft.requiresAcknowledgment ||
    planned !== (draft.effectiveDate ?? '');
  const placeholders = placeholdersIn(title, body);
  async function store() {
    const saved = await save<LegalVersionDetail>(
      `legal-documents/${id}`,
      {
        revision: draft!.revision,
        title: title.trim(),
        body,
        changeSummary: summary.trim() || null,
        effectiveDate: planned || null,
        ...(draft!.kind === 'CLIENT_HUB_TERMS' ? { requiresAcknowledgment: ask } : {}),
      },
      'PATCH',
    );
    take(saved);
    return saved;
  }
  async function run(label: string, action: () => Promise<void>) {
    setBusy(label);
    setError('');
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'That did not work. Try again.');
    } finally {
      setBusy('');
    }
  }
  const earliest = draft.earliestEffectiveDate ?? draft.today;
  return (
    <Modal
      wide
      title={`${draft.title}: draft version ${draft.version}`}
      subtitle={`Started from: ${startLabels[draft.startedFrom]}. Last saved ${date(draft.updatedAt)} ${time(draft.updatedAt)}${draft.updatedBy ? ` by ${draft.updatedBy.name}` : ''}.`}
      onClose={() => {
        if (dirty) setLeaving(true);
        else onClose();
      }}
    >
      <div className="legal-editor">
        <label className="field">
          <span>Title</span>
          <input value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <div className="legal-editor-toolbar">
          <span className="muted">
            Plain text: start a line with "## " for a heading or "- " for a list item; leave a blank line between
            paragraphs.
          </span>
          <Button type="button" variant="ghost" onClick={() => setShowPreview((value) => !value)}>
            {showPreview ? 'Edit text' : 'Preview'}
          </Button>
        </div>
        {showPreview ? (
          <div className="legal-preview">
            <LegalText text={body} />
          </div>
        ) : (
          <label className="field">
            <span className="sr-only">Text</span>
            <textarea
              dir="auto"
              value={body}
              rows={18}
              maxLength={60000}
              onChange={(event) => setBody(event.target.value)}
            />
          </label>
        )}
        {placeholders.length > 0 && (
          <div className="info-note legal-placeholders" role="note">
            <strong>
              {placeholders.length} placeholder{placeholders.length === 1 ? '' : 's'} to complete before publishing:
            </strong>
            <ul>
              {placeholders.slice(0, 12).map((item) => (
                <li key={item}>{item.length > 120 ? `${item.slice(0, 117)}…]]` : item}</li>
              ))}
            </ul>
            {placeholders.length > 12 && <span>and {placeholders.length - 12} more.</span>}
          </div>
        )}
        <div className="chemical-form-grid">
          <label className="field">
            <span>Planned effective date (optional)</span>
            <input type="date" value={planned} min={earliest} onChange={(event) => setPlanned(event.target.value)} />
          </label>
          <label className="field">
            <span>What changed (optional, shown on the public page)</span>
            <input value={summary} maxLength={500} onChange={(event) => setSummary(event.target.value)} />
          </label>
        </div>
        {draft.kind === 'CLIENT_HUB_TERMS' && (
          <label className="check-row">
            <input type="checkbox" checked={ask} onChange={(event) => setAsk(event.target.checked)} />
            Ask clients to accept this version in the client hub before they approve, confirm, pay or request anything
          </label>
        )}
        {error && <ErrorMessage message={error} />}
        <div className="form-footer legal-editor-actions">
          <Button type="button" variant="danger" onClick={() => setDiscarding(true)}>
            Discard draft
          </Button>
          <Button
            type="button"
            variant="secondary"
            busy={busy === 'save'}
            disabled={!dirty}
            onClick={() =>
              void run('save', async () => {
                await store();
                notify('Draft saved.');
              })
            }
          >
            Save draft
          </Button>
          <Button type="button" onClick={() => setPublishing(true)}>
            Publish…
          </Button>
        </div>
      </div>
      {publishing && (
        <PublishDialog
          draft={draft}
          placeholders={placeholders.length}
          planned={planned || earliest}
          earliest={earliest}
          ask={ask}
          onClose={() => setPublishing(false)}
          onPublish={async (effectiveDate) => {
            const current = dirty ? await store() : draft;
            await save(`legal-documents/${id}/publish`, { revision: current.revision, effectiveDate });
            notify(`${current.title} version ${current.version} is published from ${dayText(effectiveDate)}.`);
            onClose();
          }}
        />
      )}
      {leaving && (
        <Modal
          title="Close without saving?"
          subtitle="Your changes since the last save will be lost."
          onClose={() => setLeaving(false)}
        >
          <div className="form-footer">
            <Button type="button" variant="secondary" onClick={() => setLeaving(false)}>
              Keep editing
            </Button>
            <Button type="button" variant="danger" onClick={onClose}>
              Close without saving
            </Button>
          </div>
        </Modal>
      )}
      {discarding && (
        <Modal
          title="Discard this draft?"
          subtitle="The draft is deleted. Published versions are not affected."
          onClose={() => setDiscarding(false)}
        >
          <div className="form-footer">
            <Button type="button" variant="secondary" onClick={() => setDiscarding(false)}>
              Keep it
            </Button>
            <Button
              type="button"
              variant="danger"
              busy={busy === 'discard'}
              onClick={() =>
                void run('discard', async () => {
                  await save(`legal-documents/${id}`, { revision: draft.revision }, 'DELETE');
                  notify('Draft discarded.');
                  onClose();
                })
              }
            >
              Discard draft
            </Button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}

function PublishDialog({
  draft,
  placeholders,
  planned,
  earliest,
  ask,
  onClose,
  onPublish,
}: {
  draft: LegalVersionDetail;
  placeholders: number;
  planned: string;
  earliest: string;
  ask: boolean;
  onClose: () => void;
  onPublish: (effectiveDate: string) => Promise<void>;
}) {
  const [effective, setEffective] = useState(planned < earliest ? earliest : planned),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const blocked =
    placeholders > 0
      ? problemText.PLACEHOLDERS_LEFT
      : !effective
        ? 'Choose the date this version takes effect.'
        : effective < earliest
          ? problemText.EFFECTIVE_BEFORE_PREVIOUS
          : '';
  async function go() {
    setBusy(true);
    setError('');
    try {
      await onPublish(effective);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The version could not be published.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={`Publish version ${draft.version}?`}
      subtitle="A published version can never be edited or deleted. Changes later need a new version."
      onClose={onClose}
    >
      <label className="field">
        <span>Takes effect on</span>
        <input type="date" value={effective} min={earliest} onChange={(event) => setEffective(event.target.value)} />
      </label>
      <p className="muted">
        From {dayText(effective)} it appears on its public page and is linked from your client hub and request forms
        {ask
          ? '. Clients will be asked to accept it before they approve, confirm, pay or request anything in the client hub'
          : ''}
        . Make sure it has been reviewed for your business and the laws that apply to you.
      </p>
      {(blocked || error) && <ErrorMessage message={blocked || error} />}
      <div className="form-footer">
        <Button type="button" variant="secondary" onClick={onClose}>
          Cancel
        </Button>
        <Button type="button" busy={busy} disabled={!!blocked} onClick={() => void go()}>
          Publish
        </Button>
      </div>
    </Modal>
  );
}

function Acceptances({ id, onClose }: { id: string; onClose: () => void }) {
  const resource = useResource<{
    version: { title: string; version: number };
    total: number;
    items: { id: string; acknowledgedAt: string; client: { id: string; name: string } }[];
  }>(`legal-documents/${id}/acknowledgments`);
  return (
    <Modal
      title={
        resource.data ? `${resource.data.version.title} version ${resource.data.version.version}: accepted` : 'Accepted'
      }
      onClose={onClose}
    >
      {resource.loading ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} />
      ) : (
        resource.data &&
        (resource.data.items.length ? (
          <ul className="legal-acceptances">
            {resource.data.items.map((item) => (
              <li key={item.id}>
                <a href={`/clients/${item.client.id}`}>{item.client.name}</a>
                <span className="muted">
                  {date(item.acknowledgedAt)} {time(item.acknowledgedAt)}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">No client has accepted this version yet.</p>
        ))
      )}
      {resource.data && resource.data.total > resource.data.items.length && (
        <p className="muted">
          Showing the latest {resource.data.items.length} of {resource.data.total}.
        </p>
      )}
    </Modal>
  );
}
