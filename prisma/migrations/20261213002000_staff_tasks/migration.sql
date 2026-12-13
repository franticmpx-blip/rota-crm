CREATE TABLE "Task" ("id" TEXT NOT NULL PRIMARY KEY, "tenantId" TEXT NOT NULL, "title" TEXT NOT NULL, "description" TEXT, "dueAt" DATETIME, "status" TEXT NOT NULL DEFAULT 'OPEN', "ownerEmail" TEXT NOT NULL, "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL);
CREATE INDEX "Task_tenantId_status_dueAt_idx" ON "Task"("tenantId", "status", "dueAt");
CREATE INDEX "Task_tenantId_ownerEmail_createdAt_idx" ON "Task"("tenantId", "ownerEmail", "createdAt");
