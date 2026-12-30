-- Notes levels (JOBS, VIEW_ALL, EDIT_ALL, DELETE_ALL) and menu visibility for clients, requests, quotes, jobs and
-- invoices. Stored office settings gain both. Nobody loses anything: before this, an office user wrote and deleted
-- notes wherever they could edit the record, so anyone who could edit any area gets DELETE_ALL; a view-only seat gets
-- VIEW_ALL; every area stays on the menu. Unstored office users read as the Manager preset.

ALTER TABLE "User" DROP CONSTRAINT "User_permissions_check";

UPDATE "User" SET "permissions" = "permissions"
  || jsonb_build_object('notes', CASE
       WHEN "permissions"->>'clients' <> 'VIEW' OR "permissions"->>'requests' <> 'VIEW' OR "permissions"->>'quotes' <> 'VIEW'
         OR "permissions"->>'jobs' <> 'VIEW' OR "permissions"->>'invoices' <> 'VIEW' THEN 'DELETE_ALL'
       ELSE 'VIEW_ALL' END)
  || jsonb_build_object('menu', jsonb_build_object('clients', true, 'requests', true, 'quotes', true, 'jobs', true, 'invoices', true))
WHERE "permissions" IS NOT NULL;

ALTER TABLE "User" ADD CONSTRAINT "User_permissions_check" CHECK (
  "permissions" IS NULL OR (
    "role" = 'OFFICE'
    AND jsonb_typeof("permissions") = 'object'
    AND "permissions" ?& ARRAY['clients','requests','quotes','jobs','invoices','schedule','timesheets','showPricing','payments','jobCosting','reports','clientCommunications','filesAndMedia','notes','menu']
    AND ("permissions" - ARRAY['clients','requests','quotes','jobs','invoices','schedule','timesheets','showPricing','payments','jobCosting','reports','clientCommunications','filesAndMedia','notes','menu']) = '{}'::jsonb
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
    -- notes levels, and the menu: exactly the five areas, each on or off.
    AND "permissions"->>'notes' IN ('JOBS','VIEW_ALL','EDIT_ALL','DELETE_ALL')
    AND jsonb_typeof("permissions"->'menu') = 'object'
    AND ("permissions"->'menu') ?& ARRAY['clients','requests','quotes','jobs','invoices']
    AND (("permissions"->'menu') - ARRAY['clients','requests','quotes','jobs','invoices']) = '{}'::jsonb
    AND jsonb_typeof("permissions"->'menu'->'clients') = 'boolean'
    AND jsonb_typeof("permissions"->'menu'->'requests') = 'boolean'
    AND jsonb_typeof("permissions"->'menu'->'quotes') = 'boolean'
    AND jsonb_typeof("permissions"->'menu'->'jobs') = 'boolean'
    AND jsonb_typeof("permissions"->'menu'->'invoices') = 'boolean'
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
