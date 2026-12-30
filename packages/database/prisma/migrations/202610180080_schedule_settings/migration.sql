-- Each person's own schedule settings: the week view's appointment layout (nested or stacked), completed appointment
-- styling (grayed out or strikethrough), the day view's orientation (vertical or horizontal) and Show weekends. Null
-- keeps the defaults (nested, grayed out, vertical, weekends shown).
ALTER TABLE "User" ADD COLUMN "scheduleSettings" JSONB;

CREATE FUNCTION "fieldwork_schedule_settings_valid"(settings JSONB) RETURNS BOOLEAN LANGUAGE sql IMMUTABLE AS $$
  SELECT settings IS NULL OR (
    jsonb_typeof(settings) = 'object'
    AND settings ?& ARRAY['appointmentLayout', 'completedStyle', 'dayOrientation', 'showWeekends']
    AND (SELECT count(*) FROM jsonb_object_keys(settings)) = 4
    AND settings->>'appointmentLayout' IN ('NESTED', 'STACKED')
    AND settings->>'completedStyle' IN ('GRAYED', 'STRIKETHROUGH')
    AND settings->>'dayOrientation' IN ('VERTICAL', 'HORIZONTAL')
    AND jsonb_typeof(settings->'showWeekends') = 'boolean'
  )
$$;

ALTER TABLE "User" ADD CONSTRAINT "User_schedule_settings_check" CHECK ("fieldwork_schedule_settings_valid"("scheduleSettings"));
