-- One annual revenue target per company and calendar year, greater than zero. Setting goals only for the current and
-- next year is an API rule (it depends on the company time zone).

-- CreateTable
CREATE TABLE "RevenueGoal" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "createdById" TEXT NOT NULL,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RevenueGoal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RevenueGoal_companyId_year_key" ON "RevenueGoal"("companyId", "year");

-- AddForeignKey
ALTER TABLE "RevenueGoal" ADD CONSTRAINT "RevenueGoal_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- One goal per year (the unique index above), each greater than zero.
ALTER TABLE "RevenueGoal" ADD CONSTRAINT "RevenueGoal_amount_check" CHECK ("amountCents" > 0 AND "year" BETWEEN 2000 AND 2200);
