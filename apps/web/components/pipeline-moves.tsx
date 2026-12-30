'use client';

import { useState } from 'react';
import { api, save, type Assessment, type Work } from '@/lib/api';
import type { PipelineCard } from '@/lib/pipeline';
import { moveCard, stageMove, type MoveAction, type StageKey } from '@/lib/pipeline-moves';
import { Button, ErrorMessage, Modal } from './ui';
import { AssessmentForm } from './request-workflow';

type Confirmable = Exclude<MoveAction, { action: 'schedule-assessment' }>;
const done: Record<Confirmable['action'], string> = {
  'add-unscheduled-assessment': 'Assessment added to the unscheduled list.',
  'complete-assessment': 'Assessment completed.',
  'create-quote': 'Quote created from the request.',
  'send-quote': 'Quote marked as sent.',
  'request-changes': 'Changes requested recorded.',
};
function perform(card: PipelineCard, move: Confirmable) {
  const id = encodeURIComponent(card.id);
  switch (move.action) {
    case 'add-unscheduled-assessment':
      return save(`requests/${id}/assessment`, { schedule: 'UNSCHEDULED', assignedUserIds: [] });
    case 'complete-assessment':
      return save(`assessments/${encodeURIComponent(card.assessmentId ?? '')}`, { status: 'COMPLETED' }, 'PATCH');
    case 'create-quote':
      return save(`requests/${id}/convert`, { target: 'quote' });
    case 'send-quote':
      return save(`quotes/${id}/transition`, { action: 'send' });
    case 'request-changes':
      return save(`quotes/${id}/transition`, { action: 'request_changes' });
  }
}

/**
 * Moving a card to a later stage starts that stage's action after a confirmation (or opens
 * the assessment form); moves that are not possible explain why. Used by the board's drag and drop and the brief's
 * "Move to" choice.
 */
export function useStageMoves({
  onMoved,
  onRefused,
}: {
  onMoved: (message: string) => void;
  onRefused: (message: string) => void;
}) {
  const [pending, setPending] = useState<{ card: PipelineCard; move: Confirmable } | null>(null);
  const [scheduling, setScheduling] = useState<{ requestId: string; assessment?: Assessment } | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function start(card: PipelineCard, target: StageKey) {
    const move = stageMove(moveCard(card), target);
    if (!move) return;
    if ('refused' in move) {
      onRefused(move.refused);
      return;
    }
    setError('');
    if (move.action !== 'schedule-assessment') {
      setPending({ card, move });
      return;
    }
    // A request with an assessment waiting for a date gets that assessment scheduled; otherwise a new one is added.
    if (!card.assessmentId) {
      setScheduling({ requestId: card.id });
      return;
    }
    try {
      const request = await api<Work>(`requests/${encodeURIComponent(card.id)}`);
      setScheduling({ requestId: card.id, assessment: request.assessment ?? undefined });
    } catch (problem) {
      onRefused(problem instanceof Error ? problem.message : 'The request could not be loaded.');
    }
  }
  const dialogs = (
    <>
      {pending && (
        <Modal
          title={pending.move.title}
          subtitle={`${pending.card.client.name} · ${pending.card.title}`}
          onClose={() => {
            if (!busy) setPending(null);
          }}
        >
          <p className="confirm-copy">{pending.move.text}</p>
          {error && <ErrorMessage message={error} />}
          <div className="form-footer">
            <Button variant="secondary" disabled={busy} onClick={() => setPending(null)}>
              Cancel
            </Button>
            <Button
              busy={busy}
              onClick={async () => {
                setBusy(true);
                setError('');
                try {
                  await perform(pending.card, pending.move);
                  const message = done[pending.move.action];
                  setPending(null);
                  onMoved(message);
                } catch (problem) {
                  setError(problem instanceof Error ? problem.message : 'The move could not be completed.');
                } finally {
                  setBusy(false);
                }
              }}
            >
              {pending.move.confirm}
            </Button>
          </div>
        </Modal>
      )}
      {scheduling && (
        <AssessmentForm
          requestId={scheduling.assessment ? undefined : scheduling.requestId}
          assessment={scheduling.assessment}
          initialKind="TIMED"
          onClose={() => setScheduling(null)}
          onSaved={(message) => {
            setScheduling(null);
            onMoved(message);
          }}
        />
      )}
    </>
  );
  return { start, dialogs };
}
