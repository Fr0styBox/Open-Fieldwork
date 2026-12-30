-- Granular office permissions. Existing users keep NULL, which the API reads as the manager
-- preset for office users; administrators and field users never store settings.
ALTER TABLE "User" ADD COLUMN "permissions" JSONB;

-- SQL-only invariant: exactly the known keys and values, settings for office users only, and the permission dependencies,
-- so no stored row can grant a permission whose prerequisites are off.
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
    AND "permissions"->>'schedule' IN ('VIEW_ALL','EDIT_ALL')
    AND "permissions"->>'timesheets' IN ('OWN','ALL')
    AND jsonb_typeof("permissions"->'showPricing') = 'boolean'
    AND jsonb_typeof("permissions"->'payments') = 'boolean'
    AND jsonb_typeof("permissions"->'jobCosting') = 'boolean'
    AND jsonb_typeof("permissions"->'reports') = 'boolean'
    AND jsonb_typeof("permissions"->'clientCommunications') = 'boolean'
    -- Show pricing comes before editing quotes or invoices, payments, job costing and reports.
    AND ("permissions"->>'quotes' = 'VIEW' OR ("permissions"->>'showPricing')::boolean)
    AND ("permissions"->>'invoices' = 'VIEW' OR ("permissions"->>'showPricing')::boolean)
    -- Editing jobs needs schedule editing.
    AND ("permissions"->>'jobs' = 'VIEW' OR "permissions"->>'schedule' = 'EDIT_ALL')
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
