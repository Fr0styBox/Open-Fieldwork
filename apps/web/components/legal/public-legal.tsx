'use client';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { dayText, type PublicLegalDocument } from '@/lib/legal-documents';
import { Empty, Loading } from '../ui';
import { LegalText } from './legal-text';

/**
 * The public page of a company's legal document at /legal/<client hub key>/<document>,
 * with ?version=N for an earlier version that was in effect. Only published versions are ever shown.
 */
export function PublicLegalPage({ hubKey, slug }: { hubKey: string; slug: string }) {
  const [page, setPage] = useState<PublicLegalDocument | null>(null),
    [error, setError] = useState('');
  const [version, setVersion] = useState(() =>
    typeof window === 'undefined' ? '' : (new URLSearchParams(window.location.search).get('version') ?? ''),
  );
  useEffect(() => {
    setPage(null);
    setError('');
    const query = /^\d+$/.test(version) ? `?version=${version}` : '';
    api<PublicLegalDocument>(`public/legal/${encodeURIComponent(hubKey)}/${encodeURIComponent(slug)}${query}`)
      .then((result) => {
        setPage(result);
        document.title = `${result.title} · ${result.companyName}`;
      })
      .catch((failure) =>
        setError(
          failure instanceof ApiError && failure.status === 404
            ? failure.message
            : 'This page could not be loaded. Try again later.',
        ),
      );
  }, [hubKey, slug, version]);
  function show(next: number | null) {
    const url = new URL(window.location.href);
    if (next === null) url.searchParams.delete('version');
    else url.searchParams.set('version', String(next));
    window.history.pushState(null, '', url);
    setVersion(next === null ? '' : String(next));
  }
  if (error)
    return (
      <div className="public-form-shell">
        <div className="card public-form">
          <Empty title="This document is not available" text={error} />
        </div>
      </div>
    );
  if (!page)
    return (
      <div className="public-form-shell">
        <Loading />
      </div>
    );
  return (
    <div className="public-form-shell legal-page">
      <article className="card public-form legal-document">
        <header>
          <small>{page.companyName}</small>
          <h1>{page.title}</h1>
          <p className="legal-version-line">
            Version {page.version} · {page.isCurrent ? 'in effect since' : 'was in effect from'}{' '}
            {dayText(page.effectiveDate)}
          </p>
          {!page.isCurrent && (
            <p className="info-note" role="note">
              This is an earlier version.{' '}
              <button type="button" className="text-link" onClick={() => show(null)}>
                Read the current version
              </button>
            </p>
          )}
          {page.isCurrent && page.upcoming && (
            <p className="info-note" role="note">
              A new version takes effect on {dayText(page.upcoming.effectiveDate)}.
            </p>
          )}
          {page.changeSummary && <p className="muted">What changed: {page.changeSummary}</p>}
        </header>
        <LegalText text={page.body} />
        <footer className="legal-page-footer">
          {page.versions.length > 1 && (
            <div>
              <h2>Versions</h2>
              <ul>
                {page.versions.map((item) => (
                  <li key={item.version}>
                    {item.version === page.version ? (
                      <strong>
                        Version {item.version} · {dayText(item.effectiveDate)}
                        {item.current ? ' (current)' : ''}
                      </strong>
                    ) : (
                      <button
                        type="button"
                        className="text-link"
                        onClick={() => show(item.current ? null : item.version)}
                      >
                        Version {item.version} · {dayText(item.effectiveDate)}
                        {item.current ? ' (current)' : ''}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {page.documents.filter((item) => item.slug !== page.slug).length > 0 && (
            <nav className="legal-links" aria-label="Other documents">
              {page.documents
                .filter((item) => item.slug !== page.slug)
                .map((item) => (
                  <a key={item.slug} href={`/legal/${encodeURIComponent(hubKey)}/${item.slug}`}>
                    {item.title}
                  </a>
                ))}
            </nav>
          )}
        </footer>
      </article>
    </div>
  );
}
