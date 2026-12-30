-- An off level for requests, quotes, jobs and invoices. An office user can now have one of these areas off (NONE): no
-- list, record, report or nested view of it. Clients stay at least viewable (every other area hangs off a client). No
-- stored row changes. The check is rewritten so that NONE never counts as editing: pricing and job editing rules
-- compare against the editing levels, payments need editing quotes or invoices, and job costing needs viewing jobs.

ALTER TABLE "User" DROP CONSTRAINT "User_permissions_check";

ALTER TABLE "User" ADD CONSTRAINT "User_permissions_check" CHECK (
  "permissions" IS NULL OR (
    "role" = 'OFFICE'
    AND jsonb_typeof("permissions") = 'object'
    AND "permissions" ?& ARRAY['clients','requests','quotes','jobs','invoices','schedule','timesheets','showPricing','payments','jobCosting','reports','clientCommunications','filesAndMedia','notes','menu']
    AND ("permissions" - ARRAY['clients','requests','quotes','jobs','invoices','schedule','timesheets','showPricing','payments','jobCosting','reports','clientCommunications','filesAndMedia','notes','menu']) = '{}'::jsonb
    AND "permissions"->>'clients' IN ('VIEW','EDIT','DELETE')
    AND "permissions"->>'requests' IN ('NONE','VIEW','EDIT','DELETE')
    AND "permissions"->>'quotes' IN ('NONE','VIEW','EDIT','DELETE')
    AND "permissions"->>'jobs' IN ('NONE','VIEW','EDIT','DELETE')
    AND "permissions"->>'invoices' IN ('NONE','VIEW','EDIT','DELETE')
    AND "permissions"->>'schedule' IN ('VIEW_OWN','COMPLETE_OWN','EDIT_OWN','VIEW_ALL','EDIT_ALL')
    AND "permissions"->>'timesheets' IN ('OWN','ALL')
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
    AND ("permissions"->>'jobs' IN ('NONE','VIEW') OR "permissions"->>'schedule' IN ('EDIT_OWN','EDIT_ALL'))
    -- Payments need pricing, client editing and quote or invoice editing.
    AND (NOT ("permissions"->>'payments')::boolean OR (
      ("permissions"->>'showPricing')::boolean
      AND "permissions"->>'clients' IN ('EDIT','DELETE')
      AND ("permissions"->>'quotes' IN ('EDIT','DELETE') OR "permissions"->>'invoices' IN ('EDIT','DELETE'))))
    -- Job costing needs pricing, everyone's timesheets and viewing jobs; reports need pricing.
    AND (NOT ("permissions"->>'jobCosting')::boolean OR (("permissions"->>'showPricing')::boolean AND "permissions"->>'timesheets' = 'ALL' AND "permissions"->>'jobs' <> 'NONE'))
    AND (NOT ("permissions"->>'reports')::boolean OR ("permissions"->>'showPricing')::boolean)
  )
);
