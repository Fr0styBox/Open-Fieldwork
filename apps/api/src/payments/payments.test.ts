import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkWebhookSignature,
  paymentsConfig,
  PaymentProviderError,
  signWebhook,
  WEBHOOK_TOLERANCE_SECONDS,
} from './payment-provider';
import { SimulatedGateway } from './simulated-gateway';
import { MIN_PARTIAL_CENTS, partialAmount } from './online-payments.service';

test('payments are off unless configured; the simulated gateway is refused in production', () => {
  assert.deepEqual(paymentsConfig({}), { mode: 'off' });
  assert.deepEqual(paymentsConfig({ PAYMENTS_MODE: ' Simulated ', NODE_ENV: 'test' }), { mode: 'simulated' });
  assert.throws(
    () => paymentsConfig({ PAYMENTS_MODE: 'simulated', NODE_ENV: 'production' }),
    /never moves money and is refused in production/,
  );
  assert.throws(() => paymentsConfig({ PAYMENTS_MODE: 'stripe' }), /PAYMENTS_MODE must be off or simulated/);
});

test('webhook signatures cover the exact body and expire after five minutes', () => {
  const secret = Buffer.alloc(32, 7),
    body = Buffer.from('{"eventId":"e1"}'),
    at = new Date('2046-03-05T06:00:00Z');
  const header = signWebhook(secret, body, at);
  assert.match(header, /^t=\d+,v1=[0-9a-f]{64}$/);
  assert.equal(checkWebhookSignature(secret, body, header, at), true);
  assert.equal(
    checkWebhookSignature(secret, body, header, new Date(at.getTime() + WEBHOOK_TOLERANCE_SECONDS * 1000)),
    true,
    'at the edge',
  );
  assert.equal(
    checkWebhookSignature(secret, body, header, new Date(at.getTime() + (WEBHOOK_TOLERANCE_SECONDS + 1) * 1000)),
    false,
    'too old (a replay)',
  );
  assert.equal(
    checkWebhookSignature(secret, body, header, new Date(at.getTime() - (WEBHOOK_TOLERANCE_SECONDS + 1) * 1000)),
    false,
    'from the future',
  );
  assert.equal(checkWebhookSignature(secret, Buffer.from('{"eventId":"e2"}'), header, at), false, 'another body');
  assert.equal(checkWebhookSignature(Buffer.alloc(32, 8), body, header, at), false, 'another secret');
  for (const broken of [
    undefined,
    '',
    't=abc,v1=00',
    `t=${Math.floor(at.getTime() / 1000)}`,
    `v1=${'0'.repeat(64)}`,
    `t=${Math.floor(at.getTime() / 1000)},v1=${'g'.repeat(64)}`,
  ])
    assert.equal(checkWebhookSignature(secret, body, broken, at), false, String(broken));
});

type Sent = { url: string; init: RequestInit };
function gateway(sendWebhooks = true, status = 200) {
  const sent: Sent[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), init });
    return new Response('{}', { status });
  }) as typeof fetch;
  return {
    gateway: new SimulatedGateway(
      'http://localhost:3100',
      'http://127.0.0.1:4200/api/v1/webhooks/payments/simulated',
      sendWebhooks,
      fetcher,
    ),
    sent,
  };
}
const request = {
  reference: 'op_1',
  amountCents: 12500,
  currency: 'INR',
  description: 'Gulf Gardens · Invoice #7',
  returnUrl: 'http://localhost:3100/portal?payment=op_1',
  customer: { name: 'Asha', email: 'asha@example.invalid' },
};

test('a simulated checkout, paid, sends one signed webhook that verifies, and never pays twice', async () => {
  const { gateway: sim, sent } = gateway();
  assert.deepEqual(sim.capabilities, {
    card: true,
    bank: false,
    refunds: false,
    savedMethods: false,
    payouts: false,
    test: true,
  });
  const session = await sim.createCheckout(request);
  assert.match(session.sessionId, /^sim_[0-9a-f]{32}$/);
  assert.equal(session.redirectUrl, `http://localhost:3100/test-checkout/${session.sessionId}`);
  assert.equal(sim.session(session.sessionId)?.status, 'PENDING');
  assert.deepEqual(await sim.fetchCheckout(session.sessionId), {
    outcome: 'PENDING',
    amountCents: 12500,
    currency: 'INR',
    method: null,
    providerPaymentId: null,
    failureCode: null,
  });
  const done = await sim.complete(session.sessionId, 'PAY');
  assert.deepEqual([done.outcome, done.returnUrl, done.sent], ['SUCCEEDED', request.returnUrl, true]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'http://127.0.0.1:4200/api/v1/webhooks/payments/simulated');
  const headers = sent[0].init.headers as Record<string, string>;
  const body = Buffer.from(String(sent[0].init.body));
  const event = sim.verifyWebhook(body, { 'x-simulated-signature': headers['x-simulated-signature'] });
  assert.deepEqual(
    [event.type, event.outcome, event.sessionId, event.amountCents, event.currency, event.method],
    ['checkout.succeeded', 'SUCCEEDED', session.sessionId, 12500, 'INR', 'CARD'],
  );
  assert.match(event.providerPaymentId!, /^simpay_/);
  assert.throws(
    () =>
      sim.verifyWebhook(Buffer.from(String(sent[0].init.body).replace('12500', '1')), {
        'x-simulated-signature': headers['x-simulated-signature'],
      }),
    (error: PaymentProviderError) => error.code === 'SIGNATURE',
    'a changed amount breaks the signature',
  );
  assert.throws(
    () => sim.verifyWebhook(body, {}),
    (error: PaymentProviderError) => error.code === 'SIGNATURE',
  );
  // Paying again does nothing and sends nothing.
  const again = await sim.complete(session.sessionId, 'PAY');
  assert.deepEqual([again.outcome, again.sent, sent.length], ['SUCCEEDED', false, 1]);
  assert.equal((await sim.fetchCheckout(session.sessionId))?.outcome, 'SUCCEEDED');
});

test('declining, cancelling, unknown sessions and held-back webhooks', async () => {
  const { gateway: sim, sent } = gateway();
  const declined = await sim.createCheckout(request),
    canceled = await sim.createCheckout(request);
  assert.equal((await sim.complete(declined.sessionId, 'DECLINE')).outcome, 'FAILED');
  assert.equal((await sim.fetchCheckout(declined.sessionId))?.failureCode, 'CARD_DECLINED');
  assert.equal((await sim.complete(canceled.sessionId, 'CANCEL')).outcome, 'CANCELED');
  assert.deepEqual(
    sent.map((row) => JSON.parse(String(row.init.body)).type),
    ['checkout.failed', 'checkout.canceled'],
  );
  await assert.rejects(sim.complete('sim_unknown', 'PAY'), (error: PaymentProviderError) => error.code === 'INVALID');
  assert.equal(sim.session('sim_unknown'), null);
  assert.equal(await sim.fetchCheckout('sim_unknown'), null);
  // With webhooks held back, the outcome is still known to reconciliation.
  const quiet = gateway(false);
  const held = await quiet.gateway.createCheckout(request);
  const result = await quiet.gateway.complete(held.sessionId, 'PAY');
  assert.deepEqual([result.outcome, result.sent, quiet.sent.length], ['SUCCEEDED', false, 0]);
  assert.equal((await quiet.gateway.fetchCheckout(held.sessionId))?.outcome, 'SUCCEEDED');
  // A webhook the server refuses is reported as not sent.
  const refused = gateway(true, 400);
  const session = await refused.gateway.createCheckout(request);
  assert.equal((await refused.gateway.complete(session.sessionId, 'PAY')).sent, false);
});

// Partial online payments are a per-invoice setting; the minimum is 1.00.
test('an invoice checkout is the whole balance, or a part from 1.00 to the balance when the invoice allows it', () => {
  assert.equal(MIN_PARTIAL_CENTS, 100);
  assert.equal(partialAmount(12500, undefined, false), 12500, 'no amount: the balance');
  assert.equal(partialAmount(12500, 12500, false), 12500, 'the balance itself is always allowed');
  assert.equal(partialAmount(12500, 5000, true), 5000);
  assert.equal(partialAmount(12500, 100, true), 100);
  assert.equal(partialAmount(60, 60, true), 60, 'a balance under 1.00 is paid whole');
  const code = (fn: () => unknown) => {
    try {
      fn();
      return null;
    } catch (error) {
      return ((error as { getResponse?: () => { code?: string } }).getResponse?.() ?? {}).code ?? null;
    }
  };
  assert.equal(
    code(() => partialAmount(12500, 5000, false)),
    'PARTIAL_NOT_ALLOWED',
  );
  assert.equal(
    code(() => partialAmount(12500, 12501, true)),
    'AMOUNT_TOO_HIGH',
  );
  assert.equal(
    code(() => partialAmount(12500, 99, true)),
    'AMOUNT_TOO_LOW',
  );
  assert.equal(
    code(() => partialAmount(60, 30, true)),
    'AMOUNT_TOO_LOW',
    'under 1.00, only the whole balance',
  );
});
