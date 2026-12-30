-- A custom activity label may have a description and an icon. Open Fieldwork offers its own fixed set of icons.
-- Built-in activities have neither.
ALTER TABLE "TimeCategory" ADD COLUMN "description" TEXT, ADD COLUMN "icon" TEXT;
ALTER TABLE "TimeCategory" ADD CONSTRAINT "TimeCategory_details_check" CHECK (
  ("description" IS NULL OR (char_length("description") BETWEEN 1 AND 200 AND btrim("description") <> ''))
  AND ("icon" IS NULL OR "icon" IN ('briefcase', 'wrench', 'truck', 'package', 'phone', 'clipboard', 'leaf', 'hammer', 'coffee', 'users', 'droplets', 'sprout'))
  AND (NOT "builtIn" OR ("description" IS NULL AND "icon" IS NULL))
);
