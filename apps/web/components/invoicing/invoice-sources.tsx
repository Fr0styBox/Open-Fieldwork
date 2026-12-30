'use client';

import Link from 'next/link';
import { date, getTimeZone, money, time } from '@/lib/api';
import type { InvoiceSourceJob, PublicInvoiceSource } from '@/lib/batch-invoicing-types';

export function InvoiceSources({
  sources,
  publicView = false,
}: {
  sources: (InvoiceSourceJob | PublicInvoiceSource)[];
  publicView?: boolean;
}) {
  if (!sources.length) return null;
  return (
    <section className="card invoice-sources">
      <h2>{publicView ? 'Service covered by this invoice' : 'Jobs on this invoice'}</h2>
      <p className="invoicing-help">
        Amounts below show each job’s recorded share of this invoice. They are not separate amounts due.
      </p>
      {sources.map((source, index) => (
        <article key={'jobId' in source ? source.jobId : index}>
          <div className="invoice-source-heading">
            <h3>
              {!publicView && 'jobId' in source ? (
                <Link href={`/jobs/${source.jobId}`}>
                  {source.jobNumber == null ? 'Historical job' : `Job #${source.jobNumber}`}
                </Link>
              ) : source.jobNumber == null ? (
                'Historical service'
              ) : (
                `Job #${source.jobNumber}`
              )}
            </h3>
            <strong>{money(source.totalCents)}</strong>
          </div>
          {source.serviceAddress ? (
            <p>
              {source.serviceAddress.name} · {source.serviceAddress.address}
              {source.serviceAddress.city && `, ${source.serviceAddress.city}`}
              {source.serviceAddress.postalCode && ` ${source.serviceAddress.postalCode}`}
            </p>
          ) : (
            <p>
              {source.snapshotOrigin === 'LEGACY_UNKNOWN'
                ? 'Historical service address was not recorded.'
                : 'No service property recorded.'}
            </p>
          )}
          {source.snapshotOrigin === 'LEGACY_UNKNOWN' && (
            <p className="invoicing-help">
              Historical amounts were preserved. Missing job and address snapshots have not been reconstructed.
            </p>
          )}
          <div className="invoice-source-charges">
            {source.charges.map((charge, chargeIndex) => (
              <div key={'id' in charge ? charge.id : chargeIndex}>
                <strong>
                  {charge.kind === 'WHOLE_JOB'
                    ? 'Whole job'
                    : charge.kind === 'PER_VISIT'
                      ? 'Billed visits'
                      : charge.kind === 'FIXED_PERIOD'
                        ? 'Fixed billing period'
                        : 'Recorded charge'}
                </strong>
                {charge.periodStart && charge.periodEnd && (
                  <ChargePeriod start={charge.periodStart} end={charge.periodEnd} />
                )}
                <dl>
                  <div>
                    <dt>Subtotal</dt>
                    <dd>{money(charge.subtotalCents)}</dd>
                  </div>
                  <div>
                    <dt>Discount</dt>
                    <dd>{money(charge.discountCents)}</dd>
                  </div>
                  <div>
                    <dt>Tax ({charge.taxBps / 100}%)</dt>
                    <dd>{money(charge.taxCents)}</dd>
                  </div>
                  <div>
                    <dt>Charge total</dt>
                    <dd>{money(charge.totalCents)}</dd>
                  </div>
                </dl>
              </div>
            ))}
          </div>
        </article>
      ))}
    </section>
  );
}

export function ChargePeriod({ start, end }: { start: string; end: string }) {
  return (
    <p className="invoicing-help">
      {date(start)} at {time(start)} to {date(end)} at {time(end)}
      <br />
      End excluded · {getTimeZone()}
    </p>
  );
}
