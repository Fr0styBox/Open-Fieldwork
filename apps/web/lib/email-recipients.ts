// Who one quote, invoice
// or job follow-up email goes to. Pure helpers; the API checks the choice (apps/api/src/communications/recipient-choice.ts).
export type RecipientOption = { name: string | null; email: string; source: 'PRIMARY' | 'CONTACT' };
export type RecipientOptions = {
  recipients: RecipientOption[];
  clientEmails: { address: string; type: string }[];
  maxOthers: number;
};
export type RecipientChoice = { leaveOut?: string[]; others?: string[] };
/** What the sender changed: usual recipients unticked, the client's other emails ticked, and addresses typed. */
export type RecipientState = { leftOut: string[]; clientPicked: string[]; typed: string };
export type RecipientResult = { choice: RecipientChoice | null; problem: string | null };
export const emptyRecipientState: RecipientState = { leftOut: [], clientPicked: [], typed: '' };

/** Addresses typed in "Other addresses", separated by commas, semicolons, spaces or new lines. */
export const typedAddresses = (text: string) =>
  text
    .split(/[\s,;]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
const addressOk = (value: string) => value.length <= 254 && /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(value);

/** Ticks or unticks one address in a list (compared ignoring case). */
export function toggled(list: string[], email: string, on: boolean) {
  const rest = list.filter((entry) => entry.toLowerCase() !== email.toLowerCase());
  return on ? [...rest, email] : rest;
}

/**
 * The choice to send, or null when nothing changed, and why it cannot be sent: an address that is not one, an address
 * already receiving the email, more other addresses than allowed, or nobody left.
 */
export function recipientChoice(options: RecipientOptions, state: RecipientState): RecipientResult {
  const typed = typedAddresses(state.typed);
  const bad = typed.find((entry) => !addressOk(entry));
  if (bad) return { choice: null, problem: `“${bad}” is not an email address.` };
  const usual = new Set(options.recipients.map((recipient) => recipient.email.toLowerCase()));
  const others: string[] = [],
    seen = new Set<string>();
  for (const email of [...state.clientPicked, ...typed]) {
    const key = email.toLowerCase();
    if (usual.has(key)) return { choice: null, problem: `${email} already receives this email.` };
    if (!seen.has(key)) {
      seen.add(key);
      others.push(email);
    }
  }
  if (others.length > options.maxOthers)
    return { choice: null, problem: `Add at most ${options.maxOthers} other addresses.` };
  const leaveOut = options.recipients
    .filter((recipient) => state.leftOut.some((entry) => entry.toLowerCase() === recipient.email.toLowerCase()))
    .map((recipient) => recipient.email.toLowerCase());
  if (leaveOut.length && leaveOut.length === options.recipients.length && !others.length)
    return { choice: null, problem: 'Choose at least one recipient.' };
  if (!leaveOut.length && !others.length) return { choice: null, problem: null };
  return { choice: { ...(leaveOut.length ? { leaveOut } : {}), ...(others.length ? { others } : {}) }, problem: null };
}

/** "Mira Shah (client)", "Accounts (contact)": how a usual recipient is described. */
export const recipientRole = (recipient: RecipientOption) => (recipient.source === 'PRIMARY' ? 'client' : 'contact');
/** "The client's work email" for one of the client's other addresses. */
export const clientEmailLabel = (type: string) => `The client's ${type.toLowerCase().replace(/_/g, ' ')} email`;
