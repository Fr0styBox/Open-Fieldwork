# Request statuses and assessment scheduling

Every request shows a status derived from its assessment (new, unscheduled, today, upcoming, overdue and so on), and assessments can be timed, anytime or unscheduled.

## Displayed status

Every request response (`GET /requests`, `GET /requests/:id`, client profile and property history) adds `displayStatus` next to the stored `status`. It is derived in the company time zone (`apps/api/src/crm/request-status.ts`).

| displayStatus                                   | When                                                                                         |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `NEW`                                           | Nothing scheduled: no assessment, or a cancelled one.                                        |
| `UNSCHEDULED`                                   | The assessment has no date ("Schedule later").                                               |
| `TODAY`                                         | The assessment's scheduled days include today, including one that ended earlier today.       |
| `UPCOMING`                                      | The assessment starts on a later day.                                                        |
| `OVERDUE`                                       | The assessment is not completed and its scheduled date has passed (from the next local day). |
| `ASSESSMENT_COMPLETED`, `CONVERTED`, `ARCHIVED` | As stored. Converted and Archived are final.                                                 |

`GET /requests?status=<displayStatus>` filters with the same day boundaries in SQL. A unit test checks the filter against the derived status. Unknown values return 400. A booking awaiting approval also has the `NEEDS_APPROVAL` display status (see [online-booking.md](online-booking.md)).

## Stored status matrix

- **New** to Assessment (an assessment is added), Converted, Archived.
- **Assessment** to New (its assessment is cancelled), Assessment completed, Converted, Archived.
- **Assessment completed** to Converted, Archived.
- **Converted and Archived** are final.
- **A request keeps its client.** `PATCH /requests/:id` with another `clientId` returns 409 "A request keeps its client; create a new request for another client". The property can change to another property of the same client.

## Assessments

Routes: `POST /requests/:id/assessment` and `PATCH /assessments/:id`.

**Schedule fields** (shared with visits):

- **Timed:** `startAt`/`endAt`.
- **Anytime:** `date`. It spans the local day.
- **Unscheduled:** `schedule: "UNSCHEDULED"`.

**Instructions:** optional, up to 5000 characters, for the team. They are not shown to the client.

**Rules:**

- Only dated assessments can be started, completed or given appointment reminders. Otherwise the API returns 409 "Schedule this assessment before starting or completing it" or "Schedule this assessment to plan its reminders".
- An assessment in progress cannot be unscheduled.
- Anytime assessments neither block nor are blocked by timed appointments. Timed ones still conflict for the same team member.
- Changing the schedule, team or instructions needs schedule editing. Field users may only start or complete their own assessments.
- Audit metadata records the schedule before and after.

`GET /assessments?unscheduled=true` lists open dateless assessments of open requests, oldest first, for the schedule's Unscheduled panel. A date range with it returns 400.

## Database

SQL-only rules (migration 028):

- **`RequestAssessment_schedule_check`:** start and end come together; anytime needs a date; only scheduled or cancelled assessments may lack a date. `RequestAssessment_dates_check` (migration 002) keeps the end after the start.
- **`RequestAssessment_anytime_day_check`:** an anytime assessment spans 23-25 hours.
- **`RequestAssessment_instructions_check`:** instructions are 1-5000 characters when set.
- **`ServiceRequest_conversion_check`:** a converted request names exactly one quote or job, and other requests name none.
- **`ServiceRequest_status_transition_check`:** a new request starts as New, and stored statuses follow the matrix above.
- **`ServiceRequest_client_check`:** the client never changes.

## Related

- The request activity feed with field-level history and filters: [request-activity.md](request-activity.md).
- Online booking approval: [online-booking.md](online-booking.md).
- Team reminders before an assessment or visit, and "Email team when assigned": [visit-scheduling.md](visit-scheduling.md).

## Not supported

- Line items on requests.
- Images on a request, other than those uploaded through an online form ([request-forms.md](request-forms.md#images)) or attached to its notes ([notes.md](notes.md)).
