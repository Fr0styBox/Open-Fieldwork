-- UTM tags on request and online booking links. A client created by an online submission keeps the link's utm_source,
-- utm_medium, utm_campaign, utm_term and utm_content (first touch), shown as the clients report's UTM columns; the
-- source also fills the lead source.
ALTER TABLE "Client" ADD COLUMN "utmSource" TEXT, ADD COLUMN "utmMedium" TEXT, ADD COLUMN "utmCampaign" TEXT, ADD COLUMN "utmTerm" TEXT, ADD COLUMN "utmContent" TEXT;

ALTER TABLE "Client" ADD CONSTRAINT "Client_utm_check" CHECK (
  ("utmSource" IS NULL OR (length("utmSource") BETWEEN 1 AND 200 AND "utmSource" = btrim("utmSource")))
  AND ("utmMedium" IS NULL OR (length("utmMedium") BETWEEN 1 AND 200 AND "utmMedium" = btrim("utmMedium")))
  AND ("utmCampaign" IS NULL OR (length("utmCampaign") BETWEEN 1 AND 200 AND "utmCampaign" = btrim("utmCampaign")))
  AND ("utmTerm" IS NULL OR (length("utmTerm") BETWEEN 1 AND 200 AND "utmTerm" = btrim("utmTerm")))
  AND ("utmContent" IS NULL OR (length("utmContent") BETWEEN 1 AND 200 AND "utmContent" = btrim("utmContent")))
);
