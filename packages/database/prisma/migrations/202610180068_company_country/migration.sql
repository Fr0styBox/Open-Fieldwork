-- The company's country, which sets the currency (and, for Australian companies with a tax ID, the invoice title). An
-- ISO 3166-1 alpha-2 code; null until an administrator chooses one, so existing companies keep their currency.

ALTER TABLE "Company" ADD COLUMN "country" TEXT;
ALTER TABLE "Company" ADD CONSTRAINT "Company_country_check" CHECK ("country" IS NULL OR "country" ~ '^[A-Z]{2}$');
