// Crews as the assignment fields and the schedule filter show them. Pure helpers.
export type CrewMember = { id: string; name: string; role: string; active: boolean };
export type Crew = { id: string; name: string; createdAt: string; updatedAt: string; members: CrewMember[] };

/** "Ana, Ben and 2 more", or "No members yet". */
export function memberSummary(crew: Pick<Crew, 'members'>, shown = 3) {
  const names = crew.members.filter((member) => member.active).map((member) => member.name);
  if (!names.length) return 'No members yet';
  if (names.length <= shown)
    return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${names.slice(0, shown).join(', ')} and ${names.length - shown} more`;
}

/** The crew a team member is in, if any (one crew each). */
export const crewOf = (crews: Crew[], userId: string) =>
  crews.find((crew) => crew.members.some((member) => member.id === userId)) ?? null;

/** Members chosen for a crew who are currently in another one; saving moves them only when staff confirm. */
export const movingMembers = (crews: Crew[], crewId: string | null, memberIds: string[]) =>
  memberIds
    .map((userId) => ({ userId, crew: crewOf(crews, userId) }))
    .filter((entry): entry is { userId: string; crew: Crew } => !!entry.crew && entry.crew.id !== crewId);

/** A crew name: 1–80 characters, unique ignoring case. */
export function crewNameProblem(name: string, crews: Crew[], crewId: string | null) {
  const trimmed = name.trim();
  if (!trimmed) return 'Name the crew.';
  if (trimmed.length > 80) return 'Keep the name to 80 characters.';
  if (crews.some((crew) => crew.id !== crewId && crew.name.toLowerCase() === trimmed.toLowerCase()))
    return 'A crew with this name already exists.';
  return null;
}
