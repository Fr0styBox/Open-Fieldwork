-- Office users can be limited to their own schedule. The new levels VIEW_OWN, COMPLETE_OWN and EDIT_OWN (the items
-- they are assigned to, including the date and time) stand beside the existing VIEW_ALL and EDIT_ALL. Editing jobs
-- now needs at least EDIT_OWN; this replaces the stricter earlier rule that editing jobs needs everyone's schedule.
-- Stored settings are unchanged; every existing row satisfies the new rule.

ALTER TABLE "User" DROP CONSTRAINT "User_permissions_check";
ALTER TABLE "User" ADD CONSTRAINT "User_permissions_check" CHECK (
  "permissions" IS NULL OR (
    "role" = 'OFFICE'
    AND jsonb_typeof("permissions") = 'object'
    AND "permissions" ?& ARRAY['clients','requests','quotes','jobs','invoices','schedule','timesheets','showPricing','payments','jobCosting','reports','clientCommunications']
    AND ("permissions" - ARRAY['clients','requests','quotes','jobs','invoices','schedule','timesheets','showPricing','payments','jobCosting','reports','clientCommunications']) = '{}'::jsonb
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
