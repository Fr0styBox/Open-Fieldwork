-- Expenses are off, own or everyone's; time tracking gains a timers-only level; and the schedule gains DELETE_ALL
-- (deleting from everyone's schedule). Nobody loses anything: every stored office row gets everyone's expenses (what
-- office users could do), and users who edit everyone's schedule keep deleting from it (DELETE_ALL). Job costing now
-- also needs everyone's expenses.

ALTER TABLE "User" DROP CONSTRAINT "User_permissions_check";

UPDATE "User" SET "permissions" = jsonb_set(
    "permissions" || jsonb_build_object('expenses', 'ALL'),
    '{schedule}',
    CASE WHEN "permissions"->>'schedule' = 'EDIT_ALL' THEN '"DELETE_ALL"'::jsonb ELSE "permissions"->'schedule' END)
WHERE "permissions" IS NOT NULL;

ALTER TABLE "User" ADD CONSTRAINT "User_permissions_check" CHECK (
  "permissions" IS NULL OR (
    "role" = 'OFFICE'
    AND jsonb_typeof("permissions") = 'object'
    AND "permissions" ?& ARRAY['clients','requests','quotes','jobs','invoices','schedule','timesheets','expenses','showPricing','payments','jobCosting','reports','clientCommunications','filesAndMedia','notes','menu']
    AND ("permissions" - ARRAY['clients','requests','quotes','jobs','invoices','schedule','timesheets','expenses','showPricing','payments','jobCosting','reports','clientCommunications','filesAndMedia','notes','menu']) = '{}'::jsonb
    AND "permissions"->>'clients' IN ('VIEW','EDIT','DELETE')
    AND "permissions"->>'requests' IN ('NONE','VIEW','EDIT','DELETE')
    AND "permissions"->>'quotes' IN ('NONE','VIEW','EDIT','DELETE')
    AND "permissions"->>'jobs' IN ('NONE','VIEW','EDIT','DELETE')
    AND "permissions"->>'invoices' IN ('NONE','VIEW','EDIT','DELETE')
    AND "permissions"->>'schedule' IN ('VIEW_OWN','COMPLETE_OWN','EDIT_OWN','VIEW_ALL','EDIT_ALL','DELETE_ALL')
    AND "permissions"->>'timesheets' IN ('TIMERS','OWN','ALL')
    AND "permissions"->>'expenses' IN ('NONE','OWN','ALL')
    AND jsonb_typeof("permissions"->'showPricing') = 'boolean'
    AND jsonb_typeof("permissions"->'payments') = 'boolean'
    AND jsonb_typeof("permissions"->'jobCosting') = 'boolean'
    AND jsonb_typeof("permissions"->'reports') = 'boolean'
    AND jsonb_typeof("permissions"->'clientCommunications') = 'boolean'
    AND jsonb_typeof("permissions"->'filesAndMedia') = 'boolean'
    AND "permissions"->>'notes' IN ('RECORDS','JOBS','VIEW_ALL','EDIT_ALL','DELETE_ALL')
    AND jsonb_typeof("permissions"->'menu') = 'object'
    AND ("permissions"->'menu') ?& ARRAY['clients','requests','quotes','jobs','invoices']
    AND (("permissions"->'menu') - ARRAY['clients','requests','quotes','jobs','invoices']) = '{}'::jsonb
    AND jsonb_typeof("permissions"->'menu'->'clients') = 'boolean'
    AND jsonb_typeof("permissions"->'menu'->'requests') = 'boolean'
    AND jsonb_typeof("permissions"->'menu'->'quotes') = 'boolean'
    AND jsonb_typeof("permissions"->'menu'->'jobs') = 'boolean'
    AND jsonb_typeof("permissions"->'menu'->'invoices') = 'boolean'
    -- Show pricing comes before editing quotes or invoices, payments, job costing and reports.
    AND ("permissions"->>'quotes' IN ('NONE','VIEW') OR ("permissions"->>'showPricing')::boolean)
    AND ("permissions"->>'invoices' IN ('NONE','VIEW') OR ("permissions"->>'showPricing')::boolean)
    -- Editing jobs needs editing at least one's own schedule.
    AND ("permissions"->>'jobs' IN ('NONE','VIEW') OR "permissions"->>'schedule' IN ('EDIT_OWN','EDIT_ALL','DELETE_ALL'))
    -- Payments need pricing, client editing and quote or invoice editing.
    AND (NOT ("permissions"->>'payments')::boolean OR (
      ("permissions"->>'showPricing')::boolean
      AND "permissions"->>'clients' IN ('EDIT','DELETE')
      AND ("permissions"->>'quotes' IN ('EDIT','DELETE') OR "permissions"->>'invoices' IN ('EDIT','DELETE'))))
    -- Job costing needs pricing, everyone's timesheets and expenses, and viewing jobs; reports need pricing.
    AND (NOT ("permissions"->>'jobCosting')::boolean OR (("permissions"->>'showPricing')::boolean AND "permissions"->>'timesheets' = 'ALL' AND "permissions"->>'expenses' = 'ALL' AND "permissions"->>'jobs' <> 'NONE'))
    AND (NOT ("permissions"->>'reports')::boolean OR ("permissions"->>'showPricing')::boolean)
  )
);
