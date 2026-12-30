-- A files and media switch allows or restricts access to the files and media of client profiles. Office settings gain
-- a filesAndMedia switch. A stored row that is exactly the Viewer preset gets it off and stays the Viewer preset
-- (which leaves it off; the client gallery only arrived with migration 052); every other stored row gets it on.
-- Unstored office users read as the Manager preset, which has it on.

ALTER TABLE "User" DROP CONSTRAINT "User_permissions_check";

UPDATE "User" SET "permissions" = "permissions" || jsonb_build_object('filesAndMedia', "permissions" <> '{"clients": "VIEW", "requests": "VIEW", "quotes": "VIEW", "jobs": "VIEW", "invoices": "VIEW", "schedule": "VIEW_ALL", "timesheets": "OWN", "showPricing": true, "payments": false, "jobCosting": false, "reports": false, "clientCommunications": false}'::jsonb)
WHERE "permissions" IS NOT NULL;

ALTER TABLE "User" ADD CONSTRAINT "User_permissions_check" CHECK (
  "permissions" IS NULL OR (
    "role" = 'OFFICE'
    AND jsonb_typeof("permissions") = 'object'
    AND "permissions" ?& ARRAY['clients','requests','quotes','jobs','invoices','schedule','timesheets','showPricing','payments','jobCosting','reports','clientCommunications','filesAndMedia']
    AND ("permissions" - ARRAY['clients','requests','quotes','jobs','invoices','schedule','timesheets','showPricing','payments','jobCosting','reports','clientCommunications','filesAndMedia']) = '{}'::jsonb
    AND "permissions"->>'clients' IN ('VIEW','EDIT','DELETE')
    AND "permissions"->>'requests' IN ('VIEW','EDIT','DELETE')
    AND "permissions"->>'quotes' IN ('VIEW','EDIT','DELETE')
    AND "permissions"->>'jobs' IN ('VIEW','EDIT','DELETE')
    AND "permissions"->>'invoices' IN ('VIEW','EDIT','DELETE')
    AND "permissions"->>'schedule' IN ('VIEW_OWN','COMPLETE_OWN','EDIT_OWN','VIEW_ALL','EDIT_ALL')
    AND "permissions"->>'timesheets' IN ('OWN','ALL')
    AND jsonb_typeof("permissions"->'showPricing') = 'boolean'
    AND jsonb_typeof("permissions"->'payments') = 'boolean'
    AND jsonb_typeof("permissions"->'jobCosting') = 'boolean'
    AND jsonb_typeof("permissions"->'reports') = 'boolean'
    AND jsonb_typeof("permissions"->'clientCommunications') = 'boolean'
    AND jsonb_typeof("permissions"->'filesAndMedia') = 'boolean'
    -- Show pricing comes before editing quotes or invoices, payments, job costing and reports.
    AND ("permissions"->>'quotes' = 'VIEW' OR ("permissions"->>'showPricing')::boolean)
    AND ("permissions"->>'invoices' = 'VIEW' OR ("permissions"->>'showPricing')::boolean)
    -- Editing jobs needs editing at least one's own schedule.
    AND ("permissions"->>'jobs' = 'VIEW' OR "permissions"->>'schedule' IN ('EDIT_OWN','EDIT_ALL'))
    -- Payments need pricing, client editing and quote or invoice editing.
    AND (NOT ("permissions"->>'payments')::boolean OR (
      ("permissions"->>'showPricing')::boolean
      AND "permissions"->>'clients' <> 'VIEW'
      AND ("permissions"->>'quotes' <> 'VIEW' OR "permissions"->>'invoices' <> 'VIEW')))
    -- Job costing needs pricing and everyone's timesheets; reports need pricing.
    AND (NOT ("permissions"->>'jobCosting')::boolean OR (("permissions"->>'showPricing')::boolean AND "permissions"->>'timesheets' = 'ALL'))
    AND (NOT ("permissions"->>'reports')::boolean OR ("permissions"->>'showPricing')::boolean)
  )
);
