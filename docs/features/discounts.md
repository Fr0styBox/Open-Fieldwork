# Discounts

Quotes, jobs and invoices support a global discount, either a fixed amount or a percentage of the subtotal, and discount line items with negative unit prices.

- A global discount is a fixed amount or a percent, applied to the subtotal before tax.
- Discounts consume non-taxable value first, and tax is charged on the remaining taxable amount. For example, a 300 subtotal with 15% off and 5% tax totals 267.75.
- A global discount on a quote carries to invoices generated from the job, including every recurring invoice.
- **Discount line items** work like other line items with a negative unit price, and a document may have several. For tax they are discounts: they are deducted first from non-taxable subtotals, like the global discount.

## Data

`Quote`, `Job` and `Invoice` have `discountCents` and `discountBps` (null or 1-10000). The SQL rules are in migration 024.

- `discountCents` is the amount that totals use.
- When a percentage is set, `Quote_discount_percent_check`, `Job_discount_percent_check` and `Invoice_discount_percent_check` require `discountCents = round_half_up(subtotalCents × discountBps / 10000)`.
- The quote acceptance guard (`fieldwork_quote_acceptance_guard`) freezes the accepted percentage with the other terms.

## API

`POST`/`PATCH` for `/quotes`, `/jobs` and `/invoices` accept `discountBps`:

- **Percentage:** `discountBps` 1-10000 makes the discount that share of the included subtotal. Optional quote items count only while selected. A `discountCents` sent alongside is ignored.
- **Fixed amount:** `discountBps: null` (or omitted on quotes and invoices) means `discountCents` is a fixed amount.
- **Job PATCH:** an omitted `discountBps` keeps the job's percentage unless `discountCents` is sent, which switches to a fixed amount.
- **Rounding:** half up to a cent (`percentOfCents`). The non-taxable-first rule applies to the resulting cents.
- **Validation:** 0, more than 10000 or a fraction gives 400.

## Following the subtotal

- Editing items recalculates the cents.
- When a client includes or leaves out optional items in the portal, a percentage discount moves with the subtotal; a fixed amount stays.
- Conversion copies the percentage to the job.
- A one-off job's invoice copies it.
- Recurring per-visit and fixed-period invoices apply the job's percentage to each invoice's own subtotal, where a fixed amount applies in full to every invoice.
- Combined batch invoices keep their per-source charge amounts and no percentage.
- **Accepted quotes:** the percentage is part of the accepted terms. Sending the same cents as a fixed amount changes the terms. A version snapshot without a percentage reads as a fixed amount.

## Output

Quote and invoice PDFs, the staff pages and the portal label a percentage discount "Discount (15%)". When a quote's client view hides totals, the percentage is withheld with them.

## Discount line items

The SQL rules for discount lines are in migration 029:

- **Line checks:** the quote, job, invoice and visit line checks allow a unit price down to -1,000,000.00. A line total keeps the sign of its unit price; a tiny negative line may round to zero. Quantities stay positive and costs stay non-negative.
- **Not optional:** a quote discount line is always included (`QuoteLineItem_discount_line_check`).
- **Totals guard:** a deferred trigger checks a quote's totals at commit, with the tax rule below.

**API** (`calculateMoney`, the document schemas and visit pricing):

- **Rounding:** each line is quantity × unit price, rounded half away from zero, so -1.5 × 3.33 is -5.00, like the positive line.
- **Subtotal:** the sum of all included lines, discount lines included. It cannot go below zero ("Discount line items exceed the other items").
- **Percentage discount:** a share of that subtotal.
- **Tax base:** the positive taxable lines, minus whatever the document discount and the discount lines leave after consuming the positive tax-exempt lines. A discount line's own taxable flag does not matter.
- **Refusals:** an optional discount line or a price below -1,000,000.00 gives 400.
- **Zero totals:** a total of zero is allowed, and such an invoice is paid when sent.

**Example:** 100 taxable, 2 × 10 tax-exempt and a 30 discount line at 10% tax. The discount line consumes the 20 exempt value, then 10 of taxable value, so the subtotal is 90, tax 9.00 and the total 99.00.

Discount lines carry through conversion, job invoices, per-visit pricing of recurring jobs and the portal. PDFs print them with negative amounts and "Discount" in the tax column; staff pages and the portal label them "Discount".

## Tests

`tests/integration/percentage-discounts.test.mjs`, `tests/integration/discount-lines.test.mjs` and `apps/api/src/common/percentage-discount.test.ts`.

## Not supported

- Catalog items with negative prices. Enter a discount line on the document instead.

Tax rates and groups are described in [taxes.md](taxes.md).
