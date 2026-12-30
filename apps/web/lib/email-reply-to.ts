// Where replies to each type of client email go, and who gets
// its notices. Pure helpers; the API checks the choices (apps/api/src/communications/email-reply-to.ts).
export type ReplyItemType = 'REQUESTS' | 'QUOTES' | 'JOBS' | 'INVOICES';
export type ReplyTarget = 'SENDER' | 'COMPANY' | 'USER';
export type ReplyChoice = { target: ReplyTarget; userId?: string };
export type ReplyToItem = {
  itemType: ReplyItemType;
  target: ReplyTarget;
  userId: string | null;
  userName: string | null;
  choices: { id: string; name: string; email: string }[];
};
export type ReplyToSettings = { companyEmail: string | null; canManage: boolean; items: ReplyToItem[] };

export const replyItemLabels: Record<ReplyItemType, string> = {
  REQUESTS: 'Requests',
  QUOTES: 'Quotes',
  JOBS: 'Jobs',
  INVOICES: 'Invoices',
};
/** What each type's chosen person is also told (lists the notices; Open Fieldwork sends the ones it has). */
export const replyNoticeHints: Record<ReplyItemType, string> = {
  REQUESTS: 'Also emailed about new online requests (every administrator when replies go to the sender).',
  QUOTES: 'Also emailed when a client approves a quote or asks for changes.',
  JOBS: 'Also emailed when a client answers a job follow-up survey.',
  INVOICES: 'Replies only: clients pay offline, so there are no payment notices.',
};

/** A select's value for a choice, and back: "SENDER", "COMPANY" or "USER:<id>". */
export const choiceValue = (choice: { target: ReplyTarget; userId?: string | null }) =>
  choice.target === 'USER' ? `USER:${choice.userId}` : choice.target;
export function choiceFrom(value: string): ReplyChoice {
  if (value.startsWith('USER:')) return { target: 'USER', userId: value.slice(5) };
  return { target: value === 'COMPANY' ? 'COMPANY' : 'SENDER' };
}

/** The options for a type: the sender, the company email (when there is one) and the people who may be chosen. */
export function replyOptions(
  item: Pick<ReplyToItem, 'choices'>,
  companyEmail: string | null,
  senderLabel = 'The person who sends each email',
) {
  return [
    { value: 'SENDER', label: senderLabel },
    ...(companyEmail ? [{ value: 'COMPANY', label: `The company email (${companyEmail})` }] : []),
    ...item.choices.map((person) => ({ value: `USER:${person.id}`, label: `${person.name} (${person.email})` })),
  ];
}

/** "Replies go to Asha", "… the company email", "… the person who sends it". */
export function replySummary(item: Pick<ReplyToItem, 'target' | 'userName'>, companyEmail: string | null) {
  if (item.target === 'USER') return `Replies go to ${item.userName ?? 'a former team member'}`;
  if (item.target === 'COMPANY') return `Replies go to the company email${companyEmail ? ` (${companyEmail})` : ''}`;
  return 'Replies go to the person who sends each email';
}
