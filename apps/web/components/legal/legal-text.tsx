import { legalBlocks, legalPath, type LegalLink } from '@/lib/legal-documents';

/**
 * A legal document's text. Plain text only (headings, paragraphs, lists), so a document can never inject
 * markup; dir="auto" lets right-to-left text such as Arabic read naturally.
 */
export function LegalText({ text }: { text: string }) {
  return (
    <div className="legal-text" dir="auto">
      {legalBlocks(text).map((block, index) =>
        block.kind === 'heading' ? (
          <h2 key={index}>{block.text}</h2>
        ) : block.kind === 'list' ? (
          <ul key={index}>
            {block.items.map((item, at) => (
              <li key={at}>{item}</li>
            ))}
          </ul>
        ) : (
          <p key={index}>{block.text}</p>
        ),
      )}
    </div>
  );
}

/** Links to the documents in effect, for the client hub and public form footers. */
export function LegalLinks({ documents }: { documents?: LegalLink[] | null }) {
  if (!documents?.length) return null;
  return (
    <nav className="legal-links" aria-label="Legal documents">
      {documents.map((document) => (
        <a key={document.kind} href={legalPath(document.url)} target="_blank" rel="noopener">
          {document.title}
        </a>
      ))}
    </nav>
  );
}
