import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { presets } from '../common/permissions';
import { actionsOf, feedAccess, feedRule, feedRules, feedTypes, seesNoteOn, summaryOf } from './activity-feed-policy';

test('Each recorded event maps to one notification type and reads as a sentence', () => {
  assert.equal(feedRule('quote.portal_approved', {})?.type, 'QUOTES');
  assert.equal(feedRule('client.updated', {}), null, 'edits that are not listed stay out');
  assert.equal(feedRule('constructor', {}), null, 'object keys are not actions');
  assert.equal(
    feedRule('visit.updated', { status: 'COMPLETED' }),
    null,
    'a later edit of a completed visit is not a completion',
  );
  assert.equal(feedRule('visit.updated', { status: 'COMPLETED', completed: true })?.type, 'VISITS');
  assert.equal(summaryOf('quote.send', null, 'quote #12'), 'sent quote #12');
  assert.equal(summaryOf('invoice.issued', { delivery: 'MARKED_SENT' }, 'invoice #7'), 'marked invoice #7 as sent');
  assert.equal(summaryOf('deposit.recorded', {}, null), 'collected a deposit');
  assert.equal(summaryOf('deposit.recorded', {}, 'quote #3'), 'collected a deposit on quote #3');
  assert.equal(summaryOf('time.started', {}, 'job #5'), 'clocked in on job #5');
  assert.equal(summaryOf('request.converted', { target: 'quote' }, 'a request'), 'converted a request to a quote');
  assert.equal(
    summaryOf('job.profit_alert', {}, 'job #9'),
    'Job #9 dropped below your minimum profit threshold',
    "Open Fieldwork's own notice reads as a sentence",
  );
  for (const rule of Object.values(feedRules)) assert.ok(feedTypes.includes(rule.type));
  assert.deepEqual(actionsOf(['TIMESHEETS']), ['time.started', 'time.stopped']);
});

test('The feed needs client access, and each type follows its own permission', () => {
  const office = (permissions: object) => ({ role: 'OFFICE', permissions });
  assert.deepEqual(feedAccess({ role: 'ADMIN' }), [...feedTypes]);
  assert.equal(feedAccess({ role: 'FIELD' }), null, 'field staff keep their mentions only');
  assert.deepEqual(feedAccess(office(presets.MANAGER)), [...feedTypes]);
  // No job costing.
  assert.deepEqual(feedAccess(office(presets.CREW_LEAD))?.includes('JOB_COSTS'), false);
  // Senior field: only their own timesheets, so nobody's clock-ins.
  assert.equal(feedAccess(office(presets.SENIOR_FIELD))?.includes('TIMESHEETS'), false);
  // Viewer sees every area but not everyone's time.
  assert.deepEqual(
    feedAccess(office(presets.VIEWER))?.filter((type) => !['TIMESHEETS', 'JOB_COSTS'].includes(type)),
    feedTypes.filter((type) => !['TIMESHEETS', 'JOB_COSTS'].includes(type)),
  );
  const noInvoices = feedAccess(
    office({
      ...presets.MANAGER,
      invoices: 'NONE',
      payments: false,
      menu: { clients: true, requests: true, quotes: true, jobs: true, invoices: false },
    }),
  );
  assert.equal(noInvoices?.includes('INVOICES'), false);
  assert.equal(noInvoices?.includes('PAYMENTS'), false);
  assert.equal(
    feedAccess(
      office({
        ...presets.MANAGER,
        menu: { clients: false, requests: true, quotes: true, jobs: true, invoices: true },
      }),
    ),
    null,
    'clients off the menu: no feed',
  );
  const recordsNotes = office({ ...presets.MANAGER, notes: 'RECORDS' });
  assert.equal(feedAccess(recordsNotes)?.includes('NOTES'), false, 'notes need permission to view all notes');
  assert.equal(
    seesNoteOn(
      office({
        ...presets.MANAGER,
        quotes: 'NONE',
        menu: { clients: true, requests: true, quotes: false, jobs: true, invoices: true },
      }),
      'QUOTE',
    ),
    false,
    "and permission to view the note's item",
  );
  assert.equal(seesNoteOn({ role: 'ADMIN' }, 'INVOICE'), true);
});
