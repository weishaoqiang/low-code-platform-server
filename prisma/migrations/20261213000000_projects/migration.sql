-- CreateTable
CREATE TABLE "projects" (
    "project_id" UUID NOT NULL,
    "owner_id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "description" VARCHAR(500),
    "document" JSONB NOT NULL,
    "page_count" INTEGER NOT NULL DEFAULT 0,
    "cover_url" VARCHAR(2048),
    "is_favorite" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3),

    CONSTRAINT "projects_pkey" PRIMARY KEY ("project_id")
);

-- CreateIndex
CREATE INDEX "projects_owner_id_deleted_at_updated_at_idx" ON "projects"("owner_id", "deleted_at", "updated_at");

-- CreateIndex
CREATE INDEX "projects_owner_id_is_favorite_idx" ON "projects"("owner_id", "is_favorite");

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;
