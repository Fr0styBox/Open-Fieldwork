-- Named crews of team members, used to assign work and filter the schedule. A team member belongs to at most one
-- crew. Visits keep their own assignees, so changing or deleting a crew never changes work already scheduled.

-- CreateTable
CREATE TABLE "Crew" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Crew_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrewMember" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "crewId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrewMember_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Crew_companyId_idx" ON "Crew"("companyId");

-- CreateIndex
CREATE UNIQUE INDEX "CrewMember_userId_key" ON "CrewMember"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CrewMember_crewId_userId_key" ON "CrewMember"("crewId", "userId");

-- AddForeignKey
ALTER TABLE "Crew" ADD CONSTRAINT "Crew_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrewMember" ADD CONSTRAINT "CrewMember_crewId_fkey" FOREIGN KEY ("crewId") REFERENCES "Crew"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrewMember" ADD CONSTRAINT "CrewMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- Invariants Prisma cannot express.
-- A crew has a name (1–80 characters, unique per company ignoring case).
ALTER TABLE "Crew" ADD CONSTRAINT "Crew_name_check" CHECK (length(btrim("name")) BETWEEN 1 AND 80 AND "name" = btrim("name"));
CREATE UNIQUE INDEX "Crew_company_name_key" ON "Crew"("companyId", lower("name"));
-- Members are team members of the crew's own company.
CREATE UNIQUE INDEX "Crew_scope_key" ON "Crew"("companyId", "id");
ALTER TABLE "CrewMember" ADD CONSTRAINT "CrewMember_crew_scope_fkey" FOREIGN KEY ("companyId", "crewId") REFERENCES "Crew"("companyId", "id") ON DELETE CASCADE;
ALTER TABLE "CrewMember" ADD CONSTRAINT "CrewMember_user_scope_fkey" FOREIGN KEY ("companyId", "userId") REFERENCES "User"("companyId", "id") ON DELETE CASCADE;
