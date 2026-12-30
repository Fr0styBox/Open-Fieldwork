'use client';
import { useRef, useState } from 'react';
import { useResource } from '@/lib/hooks';
import {
  insertMention,
  mentionQuery,
  readReceipt,
  suggestions,
  type Mentionable,
  type NoteMentionRow,
} from '@/lib/note-mentions';

/** Read receipts under a note: who was mentioned and who has read it (each person's state on hover). */
export function MentionReceipt({ mentions }: { mentions?: NoteMentionRow[] }) {
  if (!mentions?.length) return null;
  const detail = mentions
    .map((row) => `${row.name}${row.viaAdmins ? ' (@admins)' : ''}: ${row.readAt ? 'read' : 'not read yet'}`)
    .join('\n');
  return (
    <small className="note-mentions" title={detail}>
      Mentioned {mentions.map((row) => row.name).join(', ')} · {readReceipt(mentions)}
    </small>
  );
}

/**
 * A note's text box where @ suggests the teammates who can read the record's notes (and @admins). `chosen` holds the
 * people picked; the caller sends those still named in the text.
 */
export function MentionTextarea({
  kind,
  recordId,
  value,
  onChange,
  chosen,
  onChoose,
  label,
  rows = 3,
  placeholder,
  disabled,
}: {
  kind: string;
  recordId: string;
  value: string;
  onChange: (text: string) => void;
  chosen: Mentionable[];
  onChoose: (people: Mentionable[]) => void;
  label: string;
  rows?: number;
  placeholder?: string;
  disabled?: boolean;
}) {
  const people = useResource<Mentionable[]>(
    `notes/mentionable?entityType=${kind}&entityId=${encodeURIComponent(recordId)}`,
  );
  const [caret, setCaret] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const typing = mentionQuery(value, caret);
  const offered = typing && people.data ? suggestions(people.data, typing.query) : null;
  const listId = `mentions-${recordId}`;
  function pick(name: string, person?: Mentionable) {
    const next = insertMention(value, caret, name);
    onChange(next.text);
    setCaret(next.caret);
    if (person && !chosen.some((row) => row.id === person.id)) onChoose([...chosen, person]);
    requestAnimationFrame(() => {
      box.current?.focus();
      box.current?.setSelectionRange(next.caret, next.caret);
    });
  }
  return (
    <>
      <textarea
        ref={box}
        aria-label={label}
        rows={rows}
        maxLength={10000}
        value={value}
        disabled={disabled}
        placeholder={placeholder ?? 'Type @ to mention a teammate.'}
        onChange={(event) => {
          onChange(event.target.value);
          setCaret(event.target.selectionStart);
        }}
        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
        aria-describedby={offered ? listId : undefined}
      />
      {offered && (offered.people.length > 0 || offered.admins) && (
        <ul id={listId} className="mention-suggestions" aria-label="Mention a teammate">
          {offered.people.map((person) => (
            <li key={person.id}>
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(person.name, person)}
              >
                @{person.name}
                <small>
                  {person.role === 'ADMIN' ? 'Administrator' : person.role === 'FIELD' ? 'Field' : 'Office'}
                </small>
              </button>
            </li>
          ))}
          {offered.admins && (
            <li>
              <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => pick('admins')}>
                @admins<small>Every administrator</small>
              </button>
            </li>
          )}
        </ul>
      )}
    </>
  );
}
