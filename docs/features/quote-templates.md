# Quote templates

Administrators save reusable quotes as templates; staff start a new quote from one to fill in the title, line items, deposit, client message and disclaimer.

## Data

The SQL rules are in migration 032.

- **`QuoteTemplate`:** name (unique per company), quote title, client message, disclaimer, deposit kind and value (the quote deposit rules), and who created it.
- **`QuoteTemplateLine`:** name, quantity, unit price (negative for a discount line), cost, taxable, optional and selected, and position (unique within the template). The line checks are the quote item rules: discount lines are never optional, and only optional items can be left out by default. Lines are deleted with their template.
- **Limit:** a deferred trigger keeps at most **30** templates per company (`QuoteTemplate_limit_check`).
- **Test:** `tests/migrations/quote-templates.mjs` checks the rejected writes.

## API

- **Manage (administrators only):**
  - `POST /quote-templates` and `PATCH /quote-templates/:id` take `{name, title, lineItems (1-100 quote lines), deposit?, clientMessage?, disclaimer?}`. Lines are checked like quote lines, including discount lines and a non-negative subtotal. Discounts and taxes are not accepted (they are not templated).
  - A duplicate name, or a 31st template, returns 409.
  - `DELETE /quote-templates/:id` (body `{}`) deletes permanently. Quotes created from the template keep their own copy.
  - Audit: `quote_template.created`, `.updated` and `.deleted`.
- **Use (quotes Edit and Show pricing):**
  - `GET /quote-templates` lists them by name, with the limit.
  - `GET /quote-templates/:id/apply` returns the template ready for a new quote. A line whose name matches an active catalog item (ignoring case and surrounding spaces) takes that item's current price, cost and taxable flag, marked `linked`. Other lines, and discount lines, keep the template's values. The template itself is not changed.

## Web

- **Templates button:** quote editors who see prices get **Templates** beside New quote on the quotes list, which opens the templates dialog with the count ("3 of 30 templates").
- **Managing:** administrators see New template, Edit and Delete (with a permanent-delete confirmation). The editor has a name, quote title, line items (tax and optional choices; discount lines cannot be optional), deposit, client message and disclaimer, and notes the catalog link.
- **New quote:** offers **Start from a template**, which fills in the title, line items, deposit, client message and disclaimer. Discount and tax stay as chosen on the quote.

## Not supported

- Extra quote sections such as an introduction, a cover image or a footer.
- Discounts, taxes and payment schedules in a template.
- Field users using templates.
