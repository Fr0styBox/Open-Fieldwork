# Crews

Crews are named groups of team members, used to assign work in one step and to filter the schedule.

## Routes

All routes are under `/api/v1`, use cookie authentication and are for office users. Field users get 403, and another company's crew gives 404. Writes need a JSON body (`{}` for DELETE).

| Route               | Permission                    | Effect                                                                                                |
| ------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| `GET /crews`        | office users                  | Lists `{id, name, createdAt, updatedAt, members: {id, name, role, active}[]}` ordered by name.        |
| `POST /crews`       | schedule editing (`EDIT_ALL`) | Creates a crew. Audited as `crew.created`.                                                            |
| `PATCH /crews/:id`  | schedule editing              | Renames a crew or replaces its members. Audited as `crew.updated` with the added and removed members. |
| `DELETE /crews/:id` | schedule editing              | Deletes the crew and its memberships only. Audited as `crew.deleted`.                                 |

The create and update body is strict:

```ts
{ name: string /* 1..80, trimmed */, memberIds: string[] /* ≤200 */, moveFromOtherCrews?: boolean }
```

- **Name:** unique per company, ignoring case. A duplicate returns 409 "A crew with this name already exists".
- **Members:** active team members of the company, each named once. An unknown, deactivated or repeated member returns 400.
- **One crew each:** a team member belongs to at most one crew.
  - Adding someone who is in another crew returns 409, naming that crew, with `userIds`.
  - With `moveFromOtherCrews: true`, they move, and the audit records `movedFrom`.
- **Database:** enforces the name check, the case-insensitive unique name, one crew per member (`CrewMember_userId_key`) and the company scope of crews and members (migration 038).

## Assigning work

Visit creation accepts `crewIds: string[]` (up to 20) next to `assignedUserIds`:

- `POST /jobs/:id/visits` and `POST /jobs/:id/visits/batch` (per visit);
- `PATCH /visits/:id`;
- `POST /jobs/:id/recurrence` and `PUT /jobs/:id/recurrence` (the whole series);
- `POST /schedule/reschedule-reassign` (visits and assessments chosen on the schedule).

Each chosen crew adds its current active members. Anyone named both ways is assigned once, and an unknown crew returns 400.

Nothing links a visit to a crew afterwards. Later membership changes and crew deletion leave existing visits as they are. On `PATCH`, crews add to the people sent in `assignedUserIds`, or to the current team when `assignedUserIds` is absent.

## Schedule filter

`GET /visits` and `GET /assessments` accept `crewId` (office users only; field users get 403). They return work assigned to any of the crew's current members, so individually assigned or imported work of members appears too. An unknown crew returns 404. Internal invoicing reminders are not crew work and are not filtered.

## Not supported

- A day view with a column per crew; filter the schedule by crew instead.
- Choosing a crew in the assessment and task forms. Reschedule & reassign can give an assessment a crew's members.
- Naming a leader for a crew. The Crew lead permission preset is unrelated to crews.
