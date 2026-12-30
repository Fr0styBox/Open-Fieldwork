-- Staff password reset requests. The emailed link's token never reaches the database: a row keeps only its SHA-256
-- hash, made when the email is composed.
CREATE TABLE "PasswordReset" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "requestedById" TEXT,
    "tokenHash" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "tokenIssuedAt" TIMESTAMP(3),
    "usedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    CONSTRAINT "PasswordReset_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PasswordReset_tokenHash_key" ON "PasswordReset"("tokenHash");
CREATE INDEX "PasswordReset_userId_requestedAt_idx" ON "PasswordReset"("userId", "requestedAt");
ALTER TABLE "PasswordReset" ADD CONSTRAINT "PasswordReset_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PasswordReset" ADD CONSTRAINT "PasswordReset_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PasswordReset" ADD CONSTRAINT "PasswordReset_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The person and the administrator who sent the link belong to the request's company.
ALTER TABLE "PasswordReset" ADD CONSTRAINT "PasswordReset_user_scope_fkey" FOREIGN KEY ("companyId", "userId") REFERENCES "User"("companyId", "id") ON DELETE CASCADE;
ALTER TABLE "PasswordReset" ADD CONSTRAINT "PasswordReset_requester_scope_fkey" FOREIGN KEY ("companyId", "requestedById") REFERENCES "User"("companyId", "id") ON DELETE SET NULL ("requestedById");

-- A link lives at most a day; a token hash is hex; a link is used only after it was made; a request is used or revoked,
-- never both; an administrator never sends a link to themselves.
ALTER TABLE "PasswordReset" ADD CONSTRAINT "PasswordReset_state_check" CHECK (
  "expiresAt" > "requestedAt" AND "expiresAt" <= "requestedAt" + interval '24 hours'
  AND ("tokenHash" IS NULL OR "tokenHash" ~ '^[0-9a-f]{64}$')
  AND (("tokenHash" IS NULL) = ("tokenIssuedAt" IS NULL))
  AND ("usedAt" IS NULL OR "tokenHash" IS NOT NULL)
  AND NOT ("usedAt" IS NOT NULL AND "revokedAt" IS NOT NULL)
  AND ("requestedById" IS NULL OR "requestedById" <> "userId"));

-- At most one open request per person: a newer request or a completed reset revokes the others.
CREATE UNIQUE INDEX "PasswordReset_one_open_key" ON "PasswordReset"("userId") WHERE "usedAt" IS NULL AND "revokedAt" IS NULL;

-- Only the link may change while a request is open (a retried email makes a new one), and a request closes once, by use
-- or revocation; a closed request never changes again. Deleting the person removes their requests.
CREATE FUNCTION "fieldwork_password_reset_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id <> OLD.id OR NEW."companyId" <> OLD."companyId" OR NEW."userId" <> OLD."userId"
     OR NEW."requestedAt" <> OLD."requestedAt" OR NEW."expiresAt" <> OLD."expiresAt"
     OR (NEW."requestedById" IS DISTINCT FROM OLD."requestedById" AND NEW."requestedById" IS NOT NULL) THEN
    RAISE EXCEPTION 'PasswordReset_append_only: a reset request keeps its person, sender and times' USING ERRCODE = '55000', CONSTRAINT = 'PasswordReset_append_only';
  END IF;
  IF (OLD."usedAt" IS NOT NULL OR OLD."revokedAt" IS NOT NULL) AND (
     NEW."tokenHash" IS DISTINCT FROM OLD."tokenHash" OR NEW."tokenIssuedAt" IS DISTINCT FROM OLD."tokenIssuedAt"
     OR NEW."usedAt" IS DISTINCT FROM OLD."usedAt" OR NEW."revokedAt" IS DISTINCT FROM OLD."revokedAt") THEN
    RAISE EXCEPTION 'PasswordReset_append_only: a used or revoked reset request is final' USING ERRCODE = '55000', CONSTRAINT = 'PasswordReset_append_only';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "PasswordReset_append_only_guard" BEFORE UPDATE ON "PasswordReset" FOR EACH ROW EXECUTE FUNCTION "fieldwork_password_reset_guard"();
