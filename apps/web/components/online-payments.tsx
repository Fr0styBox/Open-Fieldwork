'use client';

import { useEffect, useState } from 'react';
import { CreditCard, FlaskConical } from 'lucide-react';
import { api, date, money, save } from '@/lib/api';
import { useResource } from '@/lib/hooks';
import {
  depositDue,
  depositPayable,
  invoicePayBody,
  partialRange,
  payable,
  returnMessage,
  reviewText,
  staffStatus,
  type ClientOnlinePayment,
  type PaymentOptions,
  type StaffOnlinePayment,
} from '@/lib/online-payments';
import { Badge, Button, ErrorMessage, Loading, SectionTitle } from './ui';

const portalHeaders = (token: string) => ({ headers: { 'x-portal-token': token } });

/** Whether this client hub takes online payments (null while it loads or in a staff preview). */
export function usePaymentOptions(token: string) {
  const [options, setOptions] = useState<PaymentOptions | null>(null);
  useEffect(() => {
    if (!token) {
      setOptions(null);
      return;
    }
    let live = true;
    api<PaymentOptions>('portal/payment-options', portalHeaders(token))
      .then((value) => {
        if (live) setOptions(value);
      })
      .catch(() => {
        if (live) setOptions(null);
      });
    return () => {
      live = false;
    };
  }, [token]);
  return options;
}

/**
 * Pay the balance online, when the business takes online payments; otherwise how to pay. Paying opens the provider's
 * checkout; nothing is recorded until the provider confirms the payment.
 */
export function PortalPayInvoice({
  token,
  invoice,
  options,
  currency,
}: {
  token: string;
  invoice: {
    id: string;
    status: string;
    totalCents?: number;
    paidCents?: number;
    allowPartialOnline?: boolean;
    pricingMode?: string;
  };
  options: PaymentOptions | null;
  currency?: string;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const balance = (invoice.totalCents ?? 0) - (invoice.paidCents ?? 0);
  // The client chooses how much, when the business allows partial payments on this invoice.
  const range = partialRange(invoice);
  const [amount, setAmount] = useState(() => (balance / 100).toFixed(2));
  const shown =
    range.allowed && Number.isFinite(Number(amount)) && Number(amount) > 0 ? Math.round(Number(amount) * 100) : balance;
  if (!token || !payable(invoice, options))
    return (
      <div className="info-note">
        Contact your service provider to arrange payment.
        {options?.onlinePayments
          ? ''
          : ' This client hub shows recorded payments; it does not take card payments for this business.'}
      </div>
    );
  return (
    <div className="portal-pay">
      {options?.test && (
        <p className="test-payment-note">
          <FlaskConical size={14} />
          Test payments only: no card is charged and no money moves.
        </p>
      )}
      {range.allowed && (
        <label className="portal-pay-amount">
          <span>Amount to pay</span>
          <input
            type="number"
            inputMode="decimal"
            min={range.min / 100}
            max={range.max / 100}
            step="0.01"
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            aria-describedby={`partial-${invoice.id}`}
          />
          <small id={`partial-${invoice.id}`}>
            You can pay part of this invoice now: from {money(range.min, currency)} up to the balance of{' '}
            {money(range.max, currency)}.
          </small>
        </label>
      )}
      <Button
        busy={busy}
        onClick={async () => {
          setBusy(true);
          setError('');
          try {
            const body = invoicePayBody(amount, range);
            const started = await api<{ redirectUrl: string }>(`portal/invoices/${invoice.id}/pay`, {
              method: 'POST',
              body: JSON.stringify(body),
              ...portalHeaders(token),
            });
            window.location.assign(started.redirectUrl);
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : 'Online payment could not be started.');
            setBusy(false);
          }
        }}
      >
        <CreditCard size={15} />
        Pay {money(shown, currency)} online
      </Button>
      {error && <ErrorMessage message={error} />}
    </div>
  );
}

/**
 * A quote's required deposit in the client hub. Before approval, what will be due;
 * once approved, Pay the deposit online (the whole amount still to collect) when the business takes online payments,
 * otherwise how to pay; once paid, that it is paid.
 */
export function PortalQuoteDeposit({
  token,
  quote,
  options,
  currency,
  quoteWord = 'quote',
}: {
  token: string;
  quote: { id: string; status: string; depositCents?: number; depositPaidCents?: number };
  options: PaymentOptions | null;
  currency?: string;
  quoteWord?: string;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const required = quote.depositCents ?? 0,
    paid = quote.depositPaidCents ?? 0,
    due = depositDue(quote);
  if (!required) return null;
  if (quote.status === 'AWAITING_RESPONSE')
    return (
      <div className="info-note">
        A deposit of {money(required, currency)} is required.{' '}
        {options?.onlinePayments
          ? 'Once you approve, you can pay it here by card.'
          : 'Your service provider will arrange collection after you approve; this portal does not take payments.'}
      </div>
    );
  if (!['APPROVED', 'CONVERTED'].includes(quote.status)) return null;
  if (due <= 0)
    return (
      <div className="success-box">
        The {money(required, currency)} deposit for this {quoteWord} is paid. Thank you.
      </div>
    );
  const owed = (
    <>
      A deposit of {money(due, currency)} is due
      {paid ? ` (${money(paid, currency)} of ${money(required, currency)} paid)` : ''}.
    </>
  );
  if (!token || !depositPayable(quote, options))
    return <div className="info-note">{owed} Contact your service provider to arrange payment.</div>;
  return (
    <div className="portal-pay">
      <p className="muted">{owed}</p>
      {options?.test && (
        <p className="test-payment-note">
          <FlaskConical size={14} />
          Test payments only: no card is charged and no money moves.
        </p>
      )}
      <Button
        busy={busy}
        onClick={async () => {
          setBusy(true);
          setError('');
          try {
            const started = await api<{ redirectUrl: string }>(`portal/quotes/${quote.id}/pay-deposit`, {
              method: 'POST',
              body: '{}',
              ...portalHeaders(token),
            });
            window.location.assign(started.redirectUrl);
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : 'Online payment could not be started.');
            setBusy(false);
          }
        }}
      >
        <CreditCard size={15} />
        Pay {money(due, currency)} deposit online
      </Button>
      {error && <ErrorMessage message={error} />}
    </div>
  );
}

// The payment the client came back for, kept for this page's life: the portal reloads (and remounts this) once it settles.
let returned: { id: string; final: ClientOnlinePayment | null; reloaded: boolean } | null = null;
function returnedId() {
  if (returned || typeof window === 'undefined') return returned?.id ?? null;
  const id = new URLSearchParams(window.location.search).get('payment');
  if (id) returned = { id, final: null, reloaded: false };
  return id;
}

/** After returning from the payment page (`?payment=<id>`): the payment's state, checked until the provider answers. */
export function PortalPaymentReturn({
  token,
  company,
  onSettled,
  quoteWord,
}: {
  token: string;
  company: string;
  onSettled: () => void;
  quoteWord?: string;
}) {
  const [id] = useState(returnedId);
  const [payment, setPayment] = useState<ClientOnlinePayment | null>(returned?.final ?? null),
    [error, setError] = useState('');
  // The address loses ?payment= once read (after rendering: the router listens to history changes).
  useEffect(() => {
    if (id && new URLSearchParams(window.location.search).has('payment'))
      window.history.replaceState(null, '', window.location.pathname);
  }, [id]);
  useEffect(() => {
    if (!id || !token || returned?.final) return;
    let live = true,
      tries = 0,
      timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      try {
        const value = await api<ClientOnlinePayment>(
          `portal/online-payments/${encodeURIComponent(id)}`,
          portalHeaders(token),
        );
        if (!live) return;
        setPayment(value);
        if (value.status === 'PENDING' && ++tries < 15) {
          timer = setTimeout(check, 2000);
          return;
        }
        if (returned && value.status !== 'PENDING') {
          returned.final = value;
          if (!returned.reloaded) {
            returned.reloaded = true;
            onSettled();
          }
        }
      } catch (cause) {
        if (live) setError(cause instanceof Error ? cause.message : 'The payment could not be checked.');
      }
    };
    void check();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, token]);
  if (!id) return null;
  if (error) return <ErrorMessage message={error} />;
  if (!payment)
    return (
      <div className="info-note" role="status">
        Checking your payment…
      </div>
    );
  const message = returnMessage(payment, company, quoteWord);
  return (
    <div
      className={message.tone === 'success' ? 'success-box' : message.tone === 'error' ? 'error-box' : 'info-note'}
      role="status"
    >
      {message.text}
      {!message.done && payment.status === 'PENDING' ? ' This can take a moment; you can refresh later.' : ''}
    </div>
  );
}

type TestSession = {
  amountCents: number;
  currency: string;
  description: string;
  status: string;
  expiresAt: string;
  returnUrl: string;
};
/**
 * PAYMENTS_MODE=simulated: the test gateway's checkout page (/test-checkout/<session>). It stands in for a real
 * provider's hosted page: the tester pays, declines or cancels, and the gateway tells Open Fieldwork with a signed
 * webhook.
 */
export function TestCheckout({ sessionId }: { sessionId: string }) {
  const session = useResource<TestSession>(sessionId ? `public/test-checkout/${encodeURIComponent(sessionId)}` : null);
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  const choose = async (choice: 'PAY' | 'DECLINE' | 'CANCEL') => {
    setBusy(choice);
    setError('');
    try {
      const done = await save<{ returnUrl: string }>(`public/test-checkout/${encodeURIComponent(sessionId)}/complete`, {
        choice,
      });
      window.location.assign(done.returnUrl);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The test checkout could not finish.');
      setBusy('');
    }
  };
  return (
    <main className="test-checkout">
      <section className="card">
        <p className="test-payment-note">
          <FlaskConical size={14} />
          Test checkout: no card is charged and no money moves.
        </p>
        {session.loading ? (
          <Loading />
        ) : session.error || !session.data ? (
          <ErrorMessage message={session.error || 'This test checkout has ended.'} />
        ) : (
          <>
            <h1>{money(session.data.amountCents, session.data.currency)}</h1>
            <p>{session.data.description}</p>
            {session.data.status === 'PENDING' ? (
              <>
                <div className="test-checkout-actions">
                  <Button busy={busy === 'PAY'} disabled={!!busy} onClick={() => choose('PAY')}>
                    <CreditCard size={15} />
                    Pay with a test card
                  </Button>
                  <Button
                    variant="secondary"
                    busy={busy === 'DECLINE'}
                    disabled={!!busy}
                    onClick={() => choose('DECLINE')}
                  >
                    Decline (test)
                  </Button>
                  <Button variant="ghost" busy={busy === 'CANCEL'} disabled={!!busy} onClick={() => choose('CANCEL')}>
                    Cancel and go back
                  </Button>
                </div>
                <small className="muted">
                  This page expires at{' '}
                  {new Date(session.data.expiresAt).toLocaleTimeString([], {
                    hour: 'numeric',
                    minute: '2-digit',
                    timeZoneName: 'short',
                  })}
                  , your time.
                </small>
              </>
            ) : (
              <>
                <p>This checkout is finished.</p>
                <a className="button secondary" href={session.data.returnUrl}>
                  Back to the client hub
                </a>
              </>
            )}
            {error && <ErrorMessage message={error} />}
          </>
        )}
      </section>
    </main>
  );
}

/**
 * Whether the client may pay part of this invoice online, for staff who edit invoices and see payments.
 * Off by default; not offered on progress invoices.
 */
export function InvoicePartialPayments({
  invoice,
  notify,
}: {
  invoice: { id: string; status: string; pricingMode?: string; allowPartialOnline?: boolean };
  notify: (message: string) => void;
}) {
  const [on, setOn] = useState(!!invoice.allowPartialOnline),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    setOn(!!invoice.allowPartialOnline);
  }, [invoice.id, invoice.allowPartialOnline]);
  if (invoice.pricingMode === 'PROGRESS' || !['DRAFT', 'ISSUED', 'PARTIALLY_PAID'].includes(invoice.status))
    return null;
  return (
    <section className="card invoice-payment-settings">
      <SectionTitle
        title="Invoice payment settings"
        description="How the client can pay this invoice online in the client hub."
      />
      <label className="switch-row">
        <input
          type="checkbox"
          checked={on}
          disabled={busy}
          onChange={async (event) => {
            // Read the choice before awaiting: the controlled box shows the saved value again on the next render.
            const next = event.target.checked;
            setBusy(true);
            setError('');
            try {
              const saved = await save<{ allowPartialOnline: boolean }>(
                `invoices/${invoice.id}/online-payment-settings`,
                { allowPartialOnline: next },
                'PUT',
              );
              setOn(saved.allowPartialOnline);
              notify(
                saved.allowPartialOnline
                  ? 'The client can pay part of this invoice online.'
                  : 'The client pays this invoice in full online.',
              );
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : 'The setting could not be saved.');
            } finally {
              setBusy(false);
            }
          }}
        />
        Allow client to make partial payments for this invoice
      </label>
      <p className="field-note">
        Off: the client pays the whole balance online. On: they choose an amount from 1.00 up to the balance. It applies
        when online payments are on for your company.
      </p>
      {error && <ErrorMessage message={error} />}
    </section>
  );
}

/** An invoice's online payments, for staff who see payments. */
export function InvoiceOnlinePayments({ invoiceId, refresh }: { invoiceId: string; refresh: number }) {
  return (
    <OnlinePaymentsCard
      path={`invoices/${invoiceId}/online-payments`}
      refresh={refresh}
      description="Payments clients started in the client hub. Only confirmed ones are recorded as payments."
    />
  );
}
/** A quote's deposits paid online, for staff who see quotes and payments. */
export function QuoteOnlinePayments({ quoteId, refresh }: { quoteId: string; refresh: number }) {
  return (
    <OnlinePaymentsCard
      path={`quotes/${quoteId}/online-payments`}
      refresh={refresh}
      description="Deposits clients started paying in the client hub. Only confirmed ones are recorded as deposits."
    />
  );
}
function OnlinePaymentsCard({ path, refresh, description }: { path: string; refresh: number; description: string }) {
  const list = useResource<StaffOnlinePayment[]>(path, refresh);
  if (list.loading || list.error || !list.data?.length) return null;
  return (
    <section className="card online-payments-card">
      <SectionTitle title="Online payments" description={description} />
      <ul className="online-payment-list">
        {list.data.map((row) => (
          <li key={row.id}>
            <div>
              <strong>{money(row.amountCents, row.currency)}</strong>
              <small>
                {date(row.createdAt, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} ·{' '}
                {row.provider === 'simulated' ? 'test gateway' : row.provider}
                {row.providerPaymentId ? ` · ${row.providerPaymentId}` : ''}
              </small>
            </div>
            <Badge
              status={
                row.status === 'SUCCEEDED'
                  ? 'PAID'
                  : row.status === 'REVIEW'
                    ? 'OVERDUE'
                    : row.status === 'PENDING'
                      ? 'PENDING'
                      : 'CANCELLED'
              }
            />
            <span className="online-status">
              {staffStatus[row.status]}
              {row.failureCode ? ` (${row.failureCode})` : ''}
            </span>
            {row.status === 'REVIEW' && row.reviewReason && (
              <p className="field-note">{reviewText[row.reviewReason] ?? row.reviewReason}</p>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

type Settings = {
  mode: string;
  configured: boolean;
  provider: string | null;
  test: boolean;
  methods: { card: boolean; bank: boolean };
  acceptOnlinePayments: boolean;
};
/** The administrator's switch for online payments in the client hub. */
export function OnlinePaymentsSettings({ notify }: { notify: (message: string) => void }) {
  const [changed, setChanged] = useState(0);
  const settings = useResource<Settings>('online-payments/settings', changed);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  return (
    <section className="card">
      <SectionTitle title="Online payments" description="Let clients pay invoices by card in the client hub." />
      {settings.loading ? (
        <Loading />
      ) : settings.error || !settings.data ? (
        <ErrorMessage message={settings.error || 'Unavailable'} retry={settings.reload} />
      ) : !settings.data.configured ? (
        <p className="muted">
          No payment provider is set up for this Open Fieldwork installation, so clients cannot pay online. The provider
          is chosen and connected by whoever runs the deployment.
        </p>
      ) : (
        <>
          {settings.data.test && (
            <p className="test-payment-note">
              <FlaskConical size={14} />
              The test gateway is connected: payments are tests and no money moves.
            </p>
          )}
          <label className="switch-row">
            <input
              type="checkbox"
              checked={settings.data.acceptOnlinePayments}
              disabled={busy}
              onChange={async (event) => {
                // Read the choice before awaiting: the controlled box shows the saved value again on the next render.
                const next = event.target.checked;
                setBusy(true);
                setError('');
                try {
                  await save('online-payments/settings', { acceptOnlinePayments: next }, 'PUT');
                  setChanged((value) => value + 1);
                  notify(next ? 'Clients can now pay invoices online.' : 'Online payments turned off.');
                } catch (cause) {
                  setError(cause instanceof Error ? cause.message : 'The setting could not be saved.');
                } finally {
                  setBusy(false);
                }
              }}
            />
            Accept online card payments in the client hub
          </label>
          <p className="field-note">
            Clients pay an invoice's balance (or part of it, when that invoice allows partial payments), or the deposit
            still to collect on a quote they approved. A payment counts only when the provider confirms it; one
            confirmed after the balance or deposit changed waits for you to review.
          </p>
        </>
      )}
      {error && <ErrorMessage message={error} />}
    </section>
  );
}
