'use client';
import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { save } from '@/lib/api';
import { Button, ErrorMessage, Modal } from './ui';

/**
 * Removes a job's or client's own file after asking why. The file is hidden from everyone and kept in the record; it
 * cannot be put back.
 */
export function RemoveFileButton({
  path,
  fileName,
  onRemoved,
  compact,
}: {
  path: string;
  fileName: string;
  onRemoved: () => void;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false),
    [reason, setReason] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function remove() {
    const text = reason.trim();
    if (!text) {
      setError('Give a reason, for example "uploaded to the wrong job".');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await save(path, { reason: text.slice(0, 500) }, 'DELETE');
      setOpen(false);
      onRemoved();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The file could not be removed.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        onClick={() => {
          setReason('');
          setError('');
          setOpen(true);
        }}
      >
        <Trash2 size={compact ? 16 : 15} />
        {compact ? <span className="sr-only">Remove {fileName}</span> : 'Remove file'}
      </Button>
      {open && (
        <Modal
          title={`Remove ${fileName}?`}
          subtitle="It is hidden from everyone and kept in the record with your reason. It cannot be put back."
          onClose={() => setOpen(false)}
        >
          <label className="field">
            <span>Reason</span>
            <textarea
              value={reason}
              rows={3}
              maxLength={500}
              onChange={(event) => {
                setReason(event.target.value);
                setError('');
              }}
              placeholder="For example: uploaded to the wrong job"
            />
          </label>
          {error && <ErrorMessage message={error} />}
          <div className="form-footer">
            <Button type="button" variant="secondary" onClick={() => setOpen(false)}>
              Keep file
            </Button>
            <Button type="button" variant="danger" busy={busy} onClick={() => void remove()}>
              Remove file
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
