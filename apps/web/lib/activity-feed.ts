// The account's activity behind the bell, beside the mentions feed. Pure helpers; the API
// decides what each person sees (apps/api/src/operations/activity-feed-policy.ts).
import { can, onMenu } from './permissions';

export type FeedType =
  | 'CLIENTS'
  | 'REQUESTS'
  | 'QUOTES'
  | 'JOBS'
  | 'VISITS'
  | 'INVOICES'
  | 'PAYMENTS'
  | 'NOTES'
  | 'JOB_COSTS'
  | 'TIMESHEETS';
export type FeedItem = {
  id: string;
  at: string;
  type: FeedType;
  action: string;
  who: string | null;
  summary: string;
  client: string | null;
  amountCents?: number | null;
  visitAt: string | null;
  href: string | null;
  isNew: boolean;
};
export type ActivityFeed = {
  types: FeedType[];
  hidden: FeedType[];
  seenAt: string | null;
  newCount: number;
  items: FeedItem[];
};

/** "Customize Feed" toggles, in the order the API lists them. */
export const feedTypeLabels: Record<FeedType, string> = {
  CLIENTS: 'Clients',
  REQUESTS: 'Requests',
  QUOTES: 'Quotes',
  JOBS: 'Jobs',
  VISITS: 'Visits',
  INVOICES: 'Invoices',
  PAYMENTS: 'Payments and deposits',
  NOTES: 'Notes',
  JOB_COSTS: 'Job costs',
  TIMESHEETS: 'Timesheets',
};

type Person = Parameters<typeof can>[0];
/** People who may view clients, with clients on their menu, have the feed; everyone keeps mentions. Mirrors the API. */
export function seesActivityFeed(user: Person) {
  if (!user) return false;
  if (user.role === 'ADMIN') return true;
  return user.role === 'OFFICE' && can(user, { area: 'clients', level: 'VIEW' }) && onMenu(user, 'clients');
}

/** "Asha Rao sent quote #12"; Open Fieldwork's own notices read on their own. */
export const feedLine = (item: Pick<FeedItem, 'who' | 'summary'>) =>
  item.who ? `${item.who} ${item.summary}` : item.summary;

/** The second line: client, amount and, for a confirmed visit, its date (formatters come from the page). */
export function feedDetails(item: FeedItem, money: (cents: number) => string, day: (iso: string) => string) {
  return [
    item.client,
    typeof item.amountCents === 'number' ? money(item.amountCents) : null,
    item.visitAt ? `visit ${day(item.visitAt)}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The hidden types after switching one on or off, in the feed's own order. */
export function toggledHidden(available: FeedType[], hidden: FeedType[], type: FeedType, shown: boolean) {
  const next = new Set(hidden);
  if (shown) next.delete(type);
  else next.add(type);
  return available.filter((item) => next.has(item));
}

/** The bell's label: unread mentions are counted; new activity is a marker. */
export function bellLabel(unreadMentions: number, newActivity: number, feed: boolean) {
  if (!feed) return unreadMentions ? `Mentions, ${unreadMentions} unread` : 'Mentions';
  const parts = [
    newActivity ? 'new activity' : null,
    unreadMentions ? `${unreadMentions} unread mention${unreadMentions === 1 ? '' : 's'}` : null,
  ].filter(Boolean);
  return parts.length ? `Notifications: ${parts.join(', ')}` : 'Notifications';
}
