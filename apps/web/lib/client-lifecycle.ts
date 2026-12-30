// Client list metrics, sort choices and lead wording. Pure helpers.
export type ClientSummary = {
  newLeads: number;
  newLeadsPrevious: number;
  newClients: number;
  newClientsPrevious: number;
  newClientsYtd: number;
};

/** The change against the previous 30 days, as shown under a metric ("+2 vs previous 30 days"). */
export function trend(current: number, previous: number) {
  const change = current - previous;
  return change === 0
    ? 'Same as the previous 30 days'
    : `${change > 0 ? '+' : '−'}${Math.abs(change)} vs previous 30 days`;
}

/** Sort choices for the client list; each maps to the API's sort and order. */
export const clientSorts = [
  { value: 'name-asc', label: 'Name A–Z', sort: 'name', order: 'asc' },
  { value: 'name-desc', label: 'Name Z–A', sort: 'name', order: 'desc' },
  { value: 'activity-desc', label: 'Recent activity', sort: 'lastActivity', order: 'desc' },
  { value: 'activity-asc', label: 'Oldest activity', sort: 'lastActivity', order: 'asc' },
] as const;
export const sortQuery = (value: string) => {
  const choice = clientSorts.find((option) => option.value === value) ?? clientSorts[0];
  return { sort: choice.sort, order: choice.order };
};

/** The profile subtitle: leads are "added", clients are clients "since". */
export const sinceLabel = (client: { lead?: boolean; archived?: boolean }) =>
  client.lead && !client.archived ? 'Lead added' : 'Client since';
