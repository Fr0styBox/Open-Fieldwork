# Job PDFs and client signatures

A job can be downloaded as a PDF, and office staff can collect the client's signature on it. Collecting a signature opens a signature pad, can email the client a copy, and saves the signed PDF in the job's internal notes.

## Routes

All routes are under `/api/v1`, use cookie authentication and are for office users. Field users get 403, and another company's job gives 404. Writes need a JSON body.

| Route                                       | Permission               | Effect                                                                                                                                                               |
| ------------------------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /jobs/:id/pdf`                         | jobs VIEW + Show pricing | The job as it stands: number, status, client, property, items with prices, discount, tax and **Job total**. The job title stays internal, and a job has no due date. |
| `GET /jobs/:id/signatures`                  | jobs VIEW + Show pricing | Returns `{id, signerName, signedAt, recordedBy}[]`, newest first.                                                                                                    |
| `POST /jobs/:id/signatures`                 | jobs EDIT + Show pricing | Body `{signerName (1–120), image (PNG data URL), sendCopy?}`. Records the signature.                                                                                 |
| `GET /jobs/:id/signatures/:signatureId/pdf` | jobs VIEW + Show pricing | The signed PDF.                                                                                                                                                      |

## Rules

1. **The image.** It must be a PNG (`data:image/png;base64,…`) of at most 1 MiB that decodes as a real image. The same bounded decoder as checklist images is used. Anything else gives 400. In the web dialog, the client draws on the signature pad ("Use drawing"), or staff upload a PNG.
2. **What is kept.** The signature row stores:
   - the signer's name and the time;
   - who recorded it;
   - the PNG;
   - a snapshot of the job PDF's content at that moment (client, property, items, totals and company details).

   Rows are append-only: the database refuses edits and removals (`JobSignature_append_only_check`). A job can be signed again later; each signature keeps its own version.

3. **The signed PDF** is rendered from the snapshot plus the signature: "Client signature", the image, "Signed by <name>", and the date and time in the company time zone. Later job edits never change it. Only the current company branding is re-read.
4. **Internal notes.** Each signature adds a job note: "Client signature: signed by <name> on <date>. The signed job PDF is under Signatures on this job." It also says when a copy was sent. Audited as `job.signed`.
5. **Send a copy.** `sendCopy` needs the client communications switch and a client email; with no email the request returns 409. It queues `job.signature_copy`. The worker renders the signed PDF and emails it to the client's billing recipients for the job's property, through the configured mail mode ([mail-delivery.md](mail-delivery.md)).
6. **Deleting.** A signed job cannot be deleted. Its signatures are listed among the records that keep it, and the database restricts it too.

## Not supported

- Field users collecting signatures.
- Listing the visits on the job PDF.
