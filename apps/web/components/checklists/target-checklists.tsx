'use client';

import { useState } from 'react';
import { ArrowRight, ClipboardCheck, CloudOff, Plus } from 'lucide-react';
import { date, save, time, type User, type Visit } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import type { ChecklistInstance, ChecklistTemplate } from '@/lib/checklist-types';
import { Button, Empty, ErrorMessage, Field, Form, Loading, Modal, SectionTitle, Select, value } from '../ui';
import { ChecklistInstanceDialog } from './instance-dialog';
import { can } from '@/lib/permissions';
import { useSync } from '../sync-queue';

type TargetKind = 'jobs' | 'visits' | 'assessments';
type JobChecklists = {
  bindings: { id: string; templateId: string; templateRevisionId: string; templateName: string }[];
  instances: ChecklistInstance[];
};

export function TargetChecklists({
  kind,
  id,
  user,
  refresh = 0,
  notify,
  visits,
  canAttach = true,
  compact = false,
}: {
  kind: TargetKind;
  id: string;
  user: User;
  refresh?: number;
  notify: (message: string) => void;
  visits?: Visit[];
  canAttach?: boolean;
  compact?: boolean;
}) {
  const resource = useResource<JobChecklists | ChecklistInstance[]>(`${kind}/${id}/checklists`, refresh);
  const { queue } = useSync();
  // Answers saved on this device show on the row until they sync (or could not).
  const unsynced = (instanceId: string) => {
    const saves = queue.filter((item) => item.kind === 'checklist.save' && item.instanceId === instanceId);
    return saves.some((item) => item.state === 'failed')
      ? 'Answers on this device could not sync'
      : saves.length
        ? 'Answers on this device waiting to sync'
        : null;
  };
  const [attach, setAttach] = useState(false),
    [opened, setOpened] = useState<string | null>(null);
  const instances = Array.isArray(resource.data) ? resource.data : resource.data?.instances || [];
  const bindings = !Array.isArray(resource.data) ? resource.data?.bindings || [] : [];
  const title = kind === 'jobs' ? 'Visit checklists & forms' : 'Checklists & forms';
  // Office users attach forms with edit access to the work (jobs for visits, requests for assessments).
  const editsWork = can(
    user,
    kind === 'assessments' ? { area: 'requests', level: 'EDIT' } : { area: 'jobs', level: 'EDIT' },
  );
  return (
    <section className={`card checklist-target-panel ${compact ? 'compact' : ''}`}>
      <SectionTitle
        title={title}
        description={
          kind === 'jobs'
            ? 'Each visit keeps its own responses. Job attachments also apply to future visits.'
            : 'Capture the details of this appointment.'
        }
        action={
          canAttach &&
          user.role !== 'FIELD' &&
          editsWork && (
            <Button variant="secondary" onClick={() => setAttach(true)}>
              <Plus size={14} />
              Attach checklist
            </Button>
          )
        }
      />
      {resource.loading ? (
        <Loading />
      ) : resource.error ? (
        <ErrorMessage message={resource.error} retry={resource.reload} />
      ) : (
        <>
          {!!bindings.length && (
            <div className="checklist-bindings">
              <small>ATTACHED TO THIS JOB</small>
              <div>
                {bindings.map((binding) => (
                  <span className="tag-chip" key={binding.id}>
                    {binding.templateName}
                  </span>
                ))}
              </div>
            </div>
          )}
          {instances.length ? (
            <div className="checklist-instance-list">
              {instances.map((instance) => {
                const visit = visits?.find((item) => item.id === instance.visitId);
                return (
                  <div key={instance.id}>
                    <span className="square-icon">
                      <ClipboardCheck size={19} />
                    </span>
                    <div>
                      <strong>{instance.templateName}</strong>
                      <small>
                        {visit ? `${date(visit.startAt)} · ${time(visit.startAt)} · ` : ''}
                        {instance.progress.answeredRequiredCount}/{instance.progress.requiredCount} required answers
                        saved
                      </small>
                      <small>
                        {instance.savedAt
                          ? `Saved ${date(instance.savedAt)} ${time(instance.savedAt)}`
                          : 'Not yet saved'}
                      </small>
                      {unsynced(instance.id) && (
                        <small className="waiting-sync-label">
                          <CloudOff size={11} /> {unsynced(instance.id)}
                        </small>
                      )}
                    </div>
                    <span className={`badge ${instance.progress.missingRequired.length ? 'amber' : 'green'}`}>
                      {instance.progress.missingRequired.length ? 'Incomplete' : 'Complete'}
                    </span>
                    <Button variant="ghost" onClick={() => setOpened(instance.id)}>
                      {instance.canEdit ? 'Open form' : 'View'}
                      <ArrowRight size={14} />
                    </Button>
                  </div>
                );
              })}
            </div>
          ) : (
            <Empty
              title={bindings.length ? 'Ready for upcoming visits' : 'No checklists attached'}
              text={
                bindings.length
                  ? 'Forms will appear as eligible visits are scheduled.'
                  : 'Attach a reusable checklist to collect consistent answers for this work.'
              }
            />
          )}
        </>
      )}
      {attach && (
        <AttachChecklistDialog
          kind={kind}
          id={id}
          existingIds={
            kind === 'jobs'
              ? bindings.map((binding) => binding.templateId)
              : instances.map((instance) => instance.templateId)
          }
          onClose={() => setAttach(false)}
          onSaved={() => {
            setAttach(false);
            void resource.reload();
            notify('Checklist attached.');
          }}
        />
      )}
      {opened && (
        <ChecklistInstanceDialog
          id={opened}
          user={user}
          onClose={() => setOpened(null)}
          onSaved={(message) => {
            void resource.reload();
            notify(message);
          }}
        />
      )}
    </section>
  );
}

function AttachChecklistDialog({
  kind,
  id,
  existingIds,
  onClose,
  onSaved,
}: {
  kind: TargetKind;
  id: string;
  existingIds: string[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const templates = useResource<ChecklistTemplate[]>('checklist-templates');
  const available = templates.data?.filter((template) => !existingIds.includes(template.id)) || [];
  return (
    <Modal
      title="Attach a checklist"
      subtitle={
        kind === 'jobs'
          ? 'Attach to this job’s incomplete and future visits. Completed and cancelled visits stay unchanged.'
          : 'Create a separate checklist response for this appointment.'
      }
      onClose={onClose}
    >
      {templates.loading ? (
        <Loading />
      ) : templates.error ? (
        <ErrorMessage message={templates.error} retry={templates.reload} />
      ) : !available.length ? (
        <Empty
          title="No available templates"
          text="All active templates are attached, or no templates have been created yet."
        />
      ) : (
        <Form
          onCancel={onClose}
          submitLabel="Attach checklist"
          onSubmit={async (data) => {
            await save(`${kind}/${id}/checklists`, { templateId: value(data, 'templateId') });
            onSaved();
          }}
        >
          <Field label="Template" required>
            <Select name="templateId" required>
              <option value="">Choose a checklist</option>
              {available.map((template) => (
                <option value={template.id} key={template.id}>
                  {template.name}
                </option>
              ))}
            </Select>
          </Field>
          <p className="checklist-help">
            This form keeps the template revision attached today. Later template edits do not change its questions.
          </p>
        </Form>
      )}
    </Modal>
  );
}
