# Chemical tracking

Pest-control and lawn-care businesses record chemical treatments (applicator, chemicals, application details, weather) against a client, property and job, and keep them as a record that can be exported as CSV. Everything is for office users in the web app: field users get 403 on every route. The SQL rules are in migration 041.

## Settings (administrators)

- `GET /api/v1/chemical-tracking` (any office user) returns:
  - `{ enabled, companyLicenseNo, canManage }`;
  - `applicators[]`: `{ id, name, role, active, licenseNo }`;
  - `chemicals[]`: `{ id, name, registrationNo, defaultPest, active, inUse }`;
  - `mixtures[]`: `{ id, name, active, items[{ chemicalId, concentration, name, active }] }`.
- `PUT /api/v1/chemical-tracking` (administrators) takes `{ enabled?, companyLicenseNo?, applicators?: [{ userId, licenseNo }] }`. An empty license clears it. Another company's team member gives 404. Audited as `settings.chemical_tracking_updated`.
- `POST /chemicals` and `PATCH /chemicals/:id` take `{ name, registrationNo?, defaultPest? }`; PATCH may also set `active`.
  - Names are unique per company ignoring case (409 `CHEMICAL_NAME_TAKEN`; a case-insensitive unique index backs it).
  - `DELETE /chemicals/:id` works only for a chemical no mixture or treatment uses. Otherwise it gives 409 `CHEMICAL_IN_USE`, and the chemical is deactivated instead.
- `POST /tank-mixtures` and `PATCH /tank-mixtures/:id` take `{ name, items: [{ chemicalId, concentration? }] }` (1–20 chemicals, each once). PATCH may also set `active`.
  - New chemicals must be active; an edit may keep chemicals deactivated since.
  - Names are unique ignoring case (409 `MIXTURE_NAME_TAKEN`).
  - `DELETE /tank-mixtures/:id` changes no treatment.
- The session (`/auth/me`) carries `company.chemicalTrackingEnabled`. The web shows **Chemicals** only while tracking is on.

## Treatments (office staff)

- **Reading.** `GET /chemical-treatments?sort=date|client|applicator&clientId=&propertyId=&jobId=` needs clients View and jobs View.
  - It returns `{ enabled, total, items[] }`: the treatments not removed, at most 2000.
  - **Sorts:** date sorts newest first (date, then start time, then recorded). Client sorts by name ignoring case. Applicator sorts by name, with treatments whose applicator is still to be set last. Any other sort gives 400.
  - `GET /chemical-treatments/:id` returns one treatment, with `recordedBy`.
- **Exporting.** `GET /chemical-treatments/export?sort=` returns a UTF-8 CSV with a byte-order mark: one row per treatment, with spreadsheet formulas neutralised. The export is audited as `chemical_treatment.exported`.
- **Recording.** `POST /chemical-treatments` needs clients EDIT and tracking on (otherwise 409 `CHEMICAL_TRACKING_OFF`). It takes `{ clientId, propertyId?, jobId?, applicatorId?, appliedOn, startTime?, endTime?, items[], …text }`.
  - The service address must be one of the client's properties, and is required when the client has any.
  - The job, if given, is one of the client's jobs. The applicator, if given, is an active team member ("Set later" is none).
  - `appliedOn` is a real company-local date. Times are 24-hour `HH:MM`, and the end is not before the start.
  - `items` holds 1–20 listed, active chemicals, each once, with an optional concentration.
  - Text fields are trimmed, and empty means none: targeted pest, total applied and unit, application area and rate, wind direction and velocity, temperature (60–120 characters each), apparatus info and notes (up to 5000).
- **What a record keeps.** Each chemical's name and registration number, the applicator's license and the company license are copied onto the treatment. Renaming a chemical or changing a license later never changes a record.
- **Editing.** `PATCH /chemical-treatments/:id` (clients EDIT) restates the treatment for the same client.
  - A chemical kept from the record keeps its recorded name and may since have been deactivated. A kept applicator keeps the recorded license.
  - A new applicator brings their current license. The company license stays as recorded.
  - Audited as `chemical_treatment.updated`, with the changed fields.
- **Removing.** `DELETE /chemical-treatments/:id` (clients EDIT) removes the treatment from the list and the export. Records may be required for years, so the row stays with `deletedAt` and `deletedById`; this is audited and cannot be undone. Removed treatments give 404 on read, edit and remove.
- **Retention in the database.** A trigger refuses deleting any treatment, changing a removed one, and changing a removed treatment's chemicals. SQL keys keep:
  - the client, address and job together within the company;
  - the applicator, recorder and remover in the company;
  - chemicals in the company.
- **Deleting jobs and addresses.** A job or property with treatment records, removed ones included, cannot be deleted. The deletion blockers name "N chemical treatment records" (409 `JOB_HAS_RECORDS` or `PROPERTY_IN_USE`).

## Web

- **Settings → Chemical tracking** (administrators):
  - the on/off switch, which reloads the session so the navigation follows;
  - **Edit licenses**: the company and each active team member;
  - the chemicals list: new, edit, deactivate, and delete when unused;
  - tank mixtures: new, edit and delete.
- **The Chemicals page:**
  - the count, sort by Date, Client or Applicator, and **Download CSV**;
  - **Record treatment**, with a client picker;
  - a table of Date (with times), Client, Service address, Job, Applicator, Chemicals and Targeted pest;
  - a note on record keeping.
  - While tracking is off, it explains that existing records stay available.
- **The client page:** a **Chemical treatments** card, shown while tracking is on or the client has records. It is a compact list with **Record treatment**, and the client is fixed.
- **The treatment form:**
  - service address, job, applicator (with license), date, start and end;
  - chemical rows, which **Fill from a tank mixture** can fill;
  - application details, weather and other information.
  - The targeted pest is suggested from the first chosen chemical's default pest until it is typed.
- **The treatment detail:** every recorded fact, with **Edit** and **Remove** (confirmed).

## Emailing a record

A treatment's detail has **Email record** (`POST /chemical-treatments/:id/email`) for office users with Client communications: the recipient starts as the client's address, the message comes from the company's template and can be changed, and the record follows it. See [email-templates.md](email-templates.md#checklist-and-chemical-treatment-record-emails).

## Not supported

- Recording by field users, and recording without a connection.
- Tank mixture fields beyond chemicals and concentrations.
- Treatment numbers and attachments.
- A treatments section on the job page. Treatments show on the client page, the property page ([crm.md](crm.md#property-page)) and the Chemicals page, with a link to the job.
