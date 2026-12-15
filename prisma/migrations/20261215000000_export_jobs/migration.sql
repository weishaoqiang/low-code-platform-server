-- CreateTable
CREATE TABLE "export_jobs" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "key" UUID NOT NULL,
    "projectVersion" INTEGER NOT NULL,
    "templateVersion" TEXT NOT NULL,
    "environmentId" TEXT,
    "deploymentOrigin" TEXT,
    "snapshot" JSONB,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "stage" TEXT,
    "failureCode" TEXT,
    "fileName" TEXT NOT NULL,
    "sizeBytes" INTEGER,
    "sha256" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3),

    CONSTRAINT "export_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "export_jobs_status_createdAt_idx" ON "export_jobs"("status", "createdAt");

-- CreateIndex
CREATE INDEX "export_jobs_finishedAt_idx" ON "export_jobs"("finishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "export_jobs_userId_projectId_key_key" ON "export_jobs"("userId", "projectId", "key");

-- AddForeignKey
ALTER TABLE "export_jobs" ADD CONSTRAINT "export_jobs_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("project_id") ON DELETE CASCADE ON UPDATE CASCADE;
