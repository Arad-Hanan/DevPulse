-- DropIndex
DROP INDEX "Event_issueId_timestamp_idx";

-- CreateIndex
CREATE INDEX "Event_issueId_timestamp_id_idx" ON "Event"("issueId", "timestamp" DESC, "id" DESC);
