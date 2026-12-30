-- Optional authenticator-app MFA, off by default for everyone. No row means MFA is off; nothing here turns it on for
-- anybody.
CREATE TABLE "UserMfa" (
    "userId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "secretSealed" TEXT,
    "enabledAt" TIMESTAMP(3),
    "lastUsedStep" INTEGER,
    "pendingSecretSealed" TEXT,
    "pendingExpiresAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "UserMfa_pkey" PRIMARY KEY ("userId")
);
CREATE TABLE "MfaRecoveryCode" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "usedAt" TIMESTAMP(3),
    CONSTRAINT "MfaRecoveryCode_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "MfaChallenge" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "usedAt" TIMESTAMP(3),
    CONSTRAINT "MfaChallenge_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "MfaRecoveryCode_userId_codeHash_key" ON "MfaRecoveryCode"("userId", "codeHash");
CREATE UNIQUE INDEX "MfaChallenge_tokenHash_key" ON "MfaChallenge"("tokenHash");
CREATE INDEX "MfaChallenge_userId_createdAt_idx" ON "MfaChallenge"("userId", "createdAt");
ALTER TABLE "UserMfa" ADD CONSTRAINT "UserMfa_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MfaRecoveryCode" ADD CONSTRAINT "MfaRecoveryCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MfaChallenge" ADD CONSTRAINT "MfaChallenge_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- The MFA row names the person's own company.
ALTER TABLE "UserMfa" ADD CONSTRAINT "UserMfa_user_scope_fkey" FOREIGN KEY ("companyId", "userId") REFERENCES "User"("companyId", "id") ON DELETE CASCADE;

-- On means a sealed secret and its enrollment time together; a pending enrollment has its secret and expiry together and
-- lasts at most ten minutes; sealed values use the v1 AES-256-GCM format, never a plain secret; a used step is positive.
ALTER TABLE "UserMfa" ADD CONSTRAINT "UserMfa_state_check" CHECK (
  (("secretSealed" IS NULL) = ("enabledAt" IS NULL))
  AND (("pendingSecretSealed" IS NULL) = ("pendingExpiresAt" IS NULL))
  AND ("secretSealed" IS NULL OR "secretSealed" ~ '^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$')
  AND ("pendingSecretSealed" IS NULL OR "pendingSecretSealed" ~ '^v1:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$')
  AND ("pendingExpiresAt" IS NULL OR "pendingExpiresAt" <= "updatedAt" + interval '10 minutes')
  AND ("lastUsedStep" IS NULL OR "lastUsedStep" > 0)
  AND ("lastUsedStep" IS NULL OR "secretSealed" IS NOT NULL));
ALTER TABLE "MfaRecoveryCode" ADD CONSTRAINT "MfaRecoveryCode_hash_check" CHECK ("codeHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "MfaChallenge" ADD CONSTRAINT "MfaChallenge_state_check" CHECK (
  "tokenHash" ~ '^[0-9a-f]{64}$' AND "expiresAt" > "createdAt" AND "expiresAt" <= "createdAt" + interval '10 minutes'
  AND "attempts" BETWEEN 0 AND 5);

-- A used recovery code stays used; its hash never changes.
CREATE FUNCTION "fieldwork_mfa_recovery_code_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."userId" <> OLD."userId" OR NEW."codeHash" <> OLD."codeHash" OR NEW."createdAt" <> OLD."createdAt"
     OR (OLD."usedAt" IS NOT NULL AND NEW."usedAt" IS DISTINCT FROM OLD."usedAt") THEN
    RAISE EXCEPTION 'MfaRecoveryCode_single_use: a recovery code is used once and never changes' USING ERRCODE = '55000', CONSTRAINT = 'MfaRecoveryCode_single_use';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "MfaRecoveryCode_single_use_guard" BEFORE UPDATE ON "MfaRecoveryCode" FOR EACH ROW EXECUTE FUNCTION "fieldwork_mfa_recovery_code_guard"();
