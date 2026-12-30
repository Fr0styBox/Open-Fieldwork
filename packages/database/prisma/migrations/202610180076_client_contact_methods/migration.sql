-- A client's primary contact can have several phone numbers and email addresses, each with a type (phones: Main,
-- Work, Mobile, Home, Fax, Other, and whether it receives messages; emails: Main, Work, Personal, Other). The first
-- phone and email stay in "phone" and "email" (every document, reminder and recipient rule reads them) and gain their
-- type here; the others are kept in order in "otherPhones" and "otherEmails".
ALTER TABLE "Client"
  ADD COLUMN "phoneType" TEXT NOT NULL DEFAULT 'MAIN',
  ADD COLUMN "phoneReceivesMessages" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "emailType" TEXT NOT NULL DEFAULT 'MAIN',
  ADD COLUMN "otherPhones" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "otherEmails" JSONB NOT NULL DEFAULT '[]';

-- Each extra phone is {"number": 1–50 trimmed characters, "type": a phone type, "receivesMessages": boolean}; each extra
-- email is {"address": an address of at most 320 characters, "type": an email type}; at most ten of each, no other keys.
CREATE FUNCTION "fieldwork_client_phones_valid"(phones JSONB) RETURNS BOOLEAN LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_typeof(phones) = 'array' AND jsonb_array_length(phones) <= 10 AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(phones) AS item
    WHERE jsonb_typeof(item) <> 'object'
       OR (SELECT count(*) FROM jsonb_object_keys(item)) <> 3
       OR jsonb_typeof(item -> 'number') IS DISTINCT FROM 'string'
       OR length(item ->> 'number') NOT BETWEEN 1 AND 50
       OR item ->> 'number' <> btrim(item ->> 'number')
       OR (item ->> 'type') IS NULL OR (item ->> 'type') NOT IN ('MAIN', 'WORK', 'MOBILE', 'HOME', 'FAX', 'OTHER')
       OR jsonb_typeof(item -> 'receivesMessages') IS DISTINCT FROM 'boolean'
  )
$$;
CREATE FUNCTION "fieldwork_client_emails_valid"(emails JSONB) RETURNS BOOLEAN LANGUAGE sql IMMUTABLE AS $$
  SELECT jsonb_typeof(emails) = 'array' AND jsonb_array_length(emails) <= 10 AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(emails) AS item
    WHERE jsonb_typeof(item) <> 'object'
       OR (SELECT count(*) FROM jsonb_object_keys(item)) <> 2
       OR jsonb_typeof(item -> 'address') IS DISTINCT FROM 'string'
       OR length(item ->> 'address') NOT BETWEEN 3 AND 320
       OR (item ->> 'address') !~ '^[^@\s]+@[^@\s]+$'
       OR (item ->> 'type') IS NULL OR (item ->> 'type') NOT IN ('MAIN', 'WORK', 'PERSONAL', 'OTHER')
  )
$$;

ALTER TABLE "Client" ADD CONSTRAINT "Client_contact_methods_check" CHECK (
  "phoneType" IN ('MAIN', 'WORK', 'MOBILE', 'HOME', 'FAX', 'OTHER')
  AND "emailType" IN ('MAIN', 'WORK', 'PERSONAL', 'OTHER')
  AND (NOT "phoneReceivesMessages" OR coalesce("phone", '') <> '')
  AND "fieldwork_client_phones_valid"("otherPhones")
  AND "fieldwork_client_emails_valid"("otherEmails")
  -- Extras follow a primary: no extra phone without a phone, no extra email without an email.
  AND (coalesce("phone", '') <> '' OR "otherPhones" = '[]'::jsonb)
  AND (coalesce("email", '') <> '' OR "otherEmails" = '[]'::jsonb)
);
