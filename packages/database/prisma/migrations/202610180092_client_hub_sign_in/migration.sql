-- Clients sign in to the client hub by email, without a password, and the company can put a client hub log-in button
-- on its website. Each company gets a public sign-in page at /client-hub/<key>, where a client enters their email
-- address to be sent a fresh link. The key is not a secret (it is published on the website); an administrator can
-- replace it, which retires the old page. Existing companies each get their own random key (the default is evaluated
-- per row).
ALTER TABLE "Company" ADD COLUMN "clientHubKey" TEXT NOT NULL DEFAULT replace(gen_random_uuid()::text, '-', '');
CREATE UNIQUE INDEX "Company_clientHubKey_key" ON "Company"("clientHubKey");
ALTER TABLE "Company" ADD CONSTRAINT "Company_clientHubKey_format_check" CHECK ("clientHubKey" ~ '^[0-9a-f]{32}$');
