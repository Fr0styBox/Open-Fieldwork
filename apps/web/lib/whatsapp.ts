/**
 * Manual WhatsApp click-to-chat. The API checks who may see the record and prepares the
 * number, message and wa.me link; these helpers only decide where the button shows and how it reads.
 */
export type WhatsappKind = 'CLIENT' | 'QUOTE' | 'JOB' | 'VISIT' | 'ASSESSMENT' | 'INVOICE';
export type WhatsappMessage = { phone: string; text: string; url: string; status: 'OPENED' };
type Person = { role: string; permissions?: { clients?: string } | null } | null | undefined;

/** Office staff and administrators on every record; field users on their own jobs and visits; never with name and address only. */
export function canWhatsapp(user: Person, kind: WhatsappKind) {
  if (!user) return false;
  if (user.role === 'FIELD') return kind === 'JOB' || kind === 'VISIT';
  return !(user.role === 'OFFICE' && user.permissions?.clients === 'NAME_ADDRESS');
}

/** Opening WhatsApp is not sending: the staff member still reviews the message and presses Send there. */
export const openedNotice = (phone: string) =>
  `WhatsApp opened for ${phone}. Review the message and press Send in WhatsApp; Open Fieldwork does not know whether it was sent.`;
