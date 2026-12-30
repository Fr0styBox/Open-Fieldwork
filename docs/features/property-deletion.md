# Property deletion

An unused property can be deleted after an explicit confirmation. A property that any record uses cannot be deleted, so business records keep their address.

## Policy

- **Refused while in use:** a property cannot be deleted while any request, quote, job or invoice uses it. That includes a combined invoice that covers one of its jobs. Chemical treatment records also block it (409 `PROPERTY_IN_USE`; see [chemical-tracking.md](chemical-tracking.md)).
- **Unused properties:** an unused property can be deleted, after an explicit confirmation.
- **Database backstop:** the `Property_delete_check` trigger (migration 034) refuses a delete while `ServiceRequest`, `Quote`, `Job`, `Invoice` or `InvoiceJob` rows use the property. Without it, those foreign keys are `ON DELETE SET NULL` and would silently unlink the work.

## API

Both routes are for office users with clients **Delete** (Manager preset; Crew lead and Viewer cannot). Field users get 403, and another company's property returns 404.

- `GET /properties/:id/deletion` returns `{deletable, blockers, message, removes: {contacts, customFieldValues}}`.
  - **Blockers:** for example `["1 request", "2 quotes"]`.
  - **Message:** "This property has 1 request and 2 quotes, so it cannot be deleted. Its records keep the address; add a new property for new work instead."
- `DELETE /properties/:id` takes `{confirm: true}`; anything else returns 400.
  - **In use:** 409 `{code: "PROPERTY_IN_USE", blockers, message}`.
  - **Otherwise:** the property's contact links and property custom field values are removed with it; the contacts themselves stay.
  - **Audit:** `property.deleted` with the name, address, client and counts.
  - **Response:** `{id, deleted: true, clientId, contacts, customFieldValues}`; a second delete returns 404.

## Web

- **Button:** the property page shows **Delete property** beside Edit property for users with clients Delete.
- **Property in use:** the dialog shows the refusal and a Close button.
- **Unused property:** it reads, for example, "Delete “Cabin” permanently, with its link to 1 contact and 1 custom field value? No requests, quotes, jobs or invoices use it. This cannot be undone."
  - **Confirmation:** it requires "I understand this permanently deletes the property" ("Tick the box to confirm." otherwise).
  - **After deleting:** it returns to the client with "Property deleted.".

## Not supported

- Cascading deletion of a property's quotes and jobs.
- Archiving properties.
