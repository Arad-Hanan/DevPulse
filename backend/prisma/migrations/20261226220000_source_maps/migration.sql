-- CreateTable
CREATE TABLE "UploadToken" (
    "projectId" UUID NOT NULL,
    "hash" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UploadToken_pkey" PRIMARY KEY ("projectId")
);

-- CreateTable
CREATE TABLE "SourceMap" (
    "id" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "release" TEXT NOT NULL,
    "file" TEXT NOT NULL,
    "content" BYTEA NOT NULL,
    "size" INTEGER NOT NULL,
    "uploadedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SourceMap_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "UploadToken_hash_key" ON "UploadToken"("hash");

-- CreateIndex
CREATE INDEX "SourceMap_uploadedAt_idx" ON "SourceMap"("uploadedAt");

-- CreateIndex
CREATE UNIQUE INDEX "SourceMap_projectId_release_file_key" ON "SourceMap"("projectId", "release", "file");

-- AddForeignKey
ALTER TABLE "UploadToken" ADD CONSTRAINT "UploadToken_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceMap" ADD CONSTRAINT "SourceMap_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

