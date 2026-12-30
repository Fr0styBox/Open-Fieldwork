'use client';

import { useState } from 'react';
import { date, time, type Assessment, type Visit, type Work, visitTime } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import type { TimeCategory, TimeEntry } from '@/lib/time-types';
import { ErrorMessage, Field, Select } from '../ui';
import { activityHint } from '@/lib/time-category-icons';

export function ActivityFields({
  categories,
  entry,
  manual = false,
}: {
  categories: TimeCategory[];
  entry?: TimeEntry;
  manual?: boolean;
}) {
  const [categoryId, setCategoryId] = useState(
    entry?.categoryId || categories.find((category) => category.code === 'GENERAL' && category.active)?.id || '',
  );
  const category = categories.find((item) => item.id === categoryId);
  const jobs = useResource<Work[]>(category?.code === 'JOB' ? 'jobs' : null);
  const visits = useResource<Visit[]>(category?.code === 'VISIT' ? 'visits' : null);
  const assessments = useResource<Assessment[]>(category?.code === 'ASSESSMENT' ? 'assessments' : null);
  return (
    <>
      <Field label="Activity" required hint={activityHint(category)}>
        <Select name="categoryId" value={categoryId} onChange={(event) => setCategoryId(event.target.value)} required>
          <option value="">Choose an activity</option>
          {categories
            .filter(
              (item) =>
                (item.active || item.id === entry?.categoryId) &&
                (!manual || item.code !== 'BREAK' || entry?.categoryCode === 'BREAK'),
            )
            .map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
                {!item.payable ? ' · Unpaid' : ''}
                {!item.active ? ' · Disabled' : ''}
              </option>
            ))}
        </Select>
      </Field>
      {category?.code === 'JOB' && (
        <>
          <Field label="Job" required>
            <Select name="jobId" defaultValue={entry?.jobId || ''} required disabled={jobs.loading}>
              <option value="">{jobs.loading ? 'Loading jobs…' : 'Select a job'}</option>
              {entry?.jobId && !jobs.data?.some((job) => job.id === entry.jobId) && (
                <option value={entry.jobId}>{entry.job?.title || 'Current job'}</option>
              )}
              {jobs.data?.map((job) => (
                <option value={job.id} key={job.id}>
                  {job.number ? `#${job.number} · ` : ''}
                  {job.title}
                  {job.client?.name ? ` · ${job.client.name}` : ''}
                </option>
              ))}
            </Select>
          </Field>
          {jobs.error && <ErrorMessage message={jobs.error} retry={jobs.reload} />}
        </>
      )}
      {category?.code === 'VISIT' && (
        <>
          <Field label="Visit" required>
            <Select name="visitId" defaultValue={entry?.visitId || ''} required disabled={visits.loading}>
              <option value="">{visits.loading ? 'Loading visits…' : 'Select a visit'}</option>
              {entry?.visitId && !visits.data?.some((visit) => visit.id === entry.visitId) && (
                <option value={entry.visitId}>{entry.job?.title || 'Current visit'}</option>
              )}
              {visits.data?.map((visit) => (
                <option value={visit.id} key={visit.id}>
                  {date(visit.startAt)} {visitTime(visit)} · {visit.job?.title || 'Visit'}
                </option>
              ))}
            </Select>
          </Field>
          {visits.error && <ErrorMessage message={visits.error} retry={visits.reload} />}
        </>
      )}
      {category?.code === 'ASSESSMENT' && (
        <>
          <Field label="Assessment" required>
            <Select
              name="assessmentId"
              defaultValue={entry?.assessmentId || ''}
              required
              disabled={assessments.loading}
            >
              <option value="">{assessments.loading ? 'Loading assessments…' : 'Select an assessment'}</option>
              {entry?.assessmentId && !assessments.data?.some((assessment) => assessment.id === entry.assessmentId) && (
                <option value={entry.assessmentId}>{entry.assessment?.request.title || 'Current assessment'}</option>
              )}
              {assessments.data?.map((assessment) => (
                <option value={assessment.id} key={assessment.id}>
                  {assessment.startAt
                    ? `${date(assessment.startAt)} ${assessment.anytime ? 'Anytime' : time(assessment.startAt)}`
                    : 'Unscheduled'}{' '}
                  · {assessment.request?.title || 'Assessment'}
                </option>
              ))}
            </Select>
          </Field>
          {assessments.error && <ErrorMessage message={assessments.error} retry={assessments.reload} />}
        </>
      )}
    </>
  );
}

export function activityBody(data: FormData, clearTargets = false) {
  return {
    categoryId: String(data.get('categoryId') || ''),
    jobId: data.get('jobId') ? String(data.get('jobId')) : clearTargets ? null : undefined,
    visitId: data.get('visitId') ? String(data.get('visitId')) : clearTargets ? null : undefined,
    assessmentId: data.get('assessmentId') ? String(data.get('assessmentId')) : clearTargets ? null : undefined,
  };
}
