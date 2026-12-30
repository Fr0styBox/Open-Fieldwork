'use client';
import { useState } from 'react';
import { ArrowDown, ArrowUp, Lock, Plus, Trash2 } from 'lucide-react';
import { api, save } from '@/lib/api';
import { stageStep, type PipelineStage } from '@/lib/pipeline';
import { Button, ErrorMessage, Modal } from './ui';

/**
 * Edit Stages. Each section lists the built-in stages (fixed) and the custom stages
 * after them; a custom stage can be added after any built-in stage, renamed, moved up or down within its section, or
 * deleted (its cards return to their built-in stages). At most 25 custom stages.
 */
export function EditStagesDialog({
  columns,
  onClose,
  onChanged,
}: {
  columns: PipelineStage[];
  onClose: () => void;
  onChanged: (message: string) => void;
}) {
  const [list, setList] = useState(columns);
  const [adding, setAdding] = useState<string | null>(null),
    [name, setName] = useState('');
  const [names, setNames] = useState<Record<string, string>>({}),
    [deleting, setDeleting] = useState<PipelineStage | null>(null);
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const customCount = list.filter((column) => column.custom).length;
  const run = async (work: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError('');
    try {
      await work();
      // The board answers with the columns in their new order.
      const board = await api<{ stages: PipelineStage[] }>('pipeline');
      setList(board.stages);
      onChanged(message);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The stages could not be changed.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Edit stages"
      subtitle={`Add up to 25 stages of your own (${customCount} used). The built-in stages stay where they are, and a card returns to one when its request or quote reaches it.`}
      onClose={onClose}
      wide
    >
      {error && <ErrorMessage message={error} />}
      {(['REQUEST', 'QUOTE'] as const).map((section) => (
        <section key={section} className="stage-editor-section">
          <h3>{section === 'REQUEST' ? 'Requests' : 'Quotes'}</h3>
          <ol className="stage-editor-list">
            {list
              .filter((column) => column.section === section)
              .map((column) =>
                column.custom ? (
                  <li key={column.key} className="stage-editor-row custom">
                    <input
                      aria-label={`Name of ${column.label}`}
                      maxLength={40}
                      value={names[column.key] ?? column.label}
                      onChange={(event) => setNames((current) => ({ ...current, [column.key]: event.target.value }))}
                    />
                    {(names[column.key] ?? column.label).trim() !== column.label && (
                      <Button
                        variant="secondary"
                        disabled={busy || !(names[column.key] ?? '').trim()}
                        onClick={() =>
                          void run(
                            () => save(`pipeline/stages/${column.key}`, { name: names[column.key].trim() }, 'PATCH'),
                            'Stage renamed',
                          )
                        }
                      >
                        Rename
                      </Button>
                    )}
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Move ${column.label} up`}
                      disabled={busy || !stageStep(list, column.key, -1)}
                      onClick={() =>
                        void run(
                          () => save(`pipeline/stages/${column.key}`, stageStep(list, column.key, -1)!, 'PATCH'),
                          'Stage moved',
                        )
                      }
                    >
                      <ArrowUp size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Move ${column.label} down`}
                      disabled={busy || !stageStep(list, column.key, 1)}
                      onClick={() =>
                        void run(
                          () => save(`pipeline/stages/${column.key}`, stageStep(list, column.key, 1)!, 'PATCH'),
                          'Stage moved',
                        )
                      }
                    >
                      <ArrowDown size={14} />
                    </button>
                    <button
                      type="button"
                      className="icon-button"
                      aria-label={`Delete ${column.label}`}
                      disabled={busy}
                      onClick={() => setDeleting(column)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </li>
                ) : (
                  <li key={column.key} className="stage-editor-row built-in">
                    <span>
                      <Lock size={13} aria-hidden="true" />
                      {column.label}
                      <small>Built-in</small>
                    </span>
                    {adding === column.key ? (
                      <span className="stage-editor-add">
                        <input
                          aria-label={`Name of the stage after ${column.label}`}
                          autoFocus
                          maxLength={40}
                          value={name}
                          onChange={(event) => setName(event.target.value)}
                          placeholder="Stage name"
                        />
                        <Button
                          disabled={busy || !name.trim()}
                          onClick={() =>
                            void run(async () => {
                              await save('pipeline/stages', { section, name: name.trim(), afterStage: column.key });
                              setAdding(null);
                              setName('');
                            }, 'Stage added')
                          }
                        >
                          Add
                        </Button>
                        <Button
                          variant="ghost"
                          onClick={() => {
                            setAdding(null);
                            setName('');
                          }}
                        >
                          Cancel
                        </Button>
                      </span>
                    ) : (
                      <Button
                        variant="ghost"
                        disabled={busy || customCount >= 25}
                        onClick={() => {
                          setAdding(column.key);
                          setName('');
                        }}
                      >
                        <Plus size={14} />
                        Add a stage after
                      </Button>
                    )}
                  </li>
                ),
              )}
          </ol>
        </section>
      ))}
      <div className="form-footer">
        <Button variant="secondary" onClick={onClose}>
          Done
        </Button>
      </div>
      {deleting && (
        <Modal
          title={`Delete ${deleting.label}?`}
          onClose={() => {
            if (!busy) setDeleting(null);
          }}
        >
          <p className="confirm-copy">
            {deleting.count
              ? `Its ${deleting.count} ${deleting.count === 1 ? 'card returns' : 'cards return'} to ${deleting.count === 1 ? 'its' : 'their'} built-in stage.`
              : 'No cards are in it.'}{' '}
            Requests and quotes are not changed.
          </p>
          <div className="form-footer">
            <Button variant="secondary" disabled={busy} onClick={() => setDeleting(null)}>
              Keep stage
            </Button>
            <Button
              variant="danger"
              busy={busy}
              onClick={() => {
                const stage = deleting;
                setDeleting(null);
                void run(() => save(`pipeline/stages/${stage.key}`, {}, 'DELETE'), 'Stage deleted');
              }}
            >
              Delete stage
            </Button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
