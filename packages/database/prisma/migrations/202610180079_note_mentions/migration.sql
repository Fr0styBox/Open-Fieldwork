-- A note can mention teammates, one by one or every administrator at once (@admins); each person mentioned has the
-- note in their mentions feed until they read it, and the note shows who has read it. A person is mentioned once per
-- note.
CREATE UNIQUE INDEX "Note_companyId_id_key" ON "Note"("companyId", "id");

CREATE TABLE "NoteMention" (
  "id" TEXT NOT NULL,
  "companyId" TEXT NOT NULL,
  "noteId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "viaAdmins" BOOLEAN NOT NULL DEFAULT false,
  "mentionedById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "readAt" TIMESTAMP(3),
  CONSTRAINT "NoteMention_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "NoteMention_note_scope_fkey" FOREIGN KEY ("companyId", "noteId") REFERENCES "Note"("companyId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "NoteMention_user_scope_fkey" FOREIGN KEY ("companyId", "userId") REFERENCES "User"("companyId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "NoteMention_mentioner_scope_fkey" FOREIGN KEY ("companyId", "mentionedById") REFERENCES "User"("companyId", "id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "NoteMention_read_check" CHECK ("readAt" IS NULL OR "readAt" >= "createdAt" - interval '1 minute')
);
CREATE UNIQUE INDEX "NoteMention_noteId_userId_key" ON "NoteMention"("noteId", "userId");
CREATE INDEX "NoteMention_companyId_userId_readAt_idx" ON "NoteMention"("companyId", "userId", "readAt");
