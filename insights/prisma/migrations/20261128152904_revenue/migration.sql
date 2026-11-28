-- CreateTable
CREATE TABLE "AttributionRecord" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "outcomeEventId" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "touchKey" TEXT NOT NULL,
    "touchKind" TEXT NOT NULL,
    "platform" "Platform",
    "channel" TEXT NOT NULL,
    "campaignId" TEXT,
    "adSetId" TEXT,
    "adId" TEXT,
    "projectId" TEXT,
    "credit" DOUBLE PRECISION NOT NULL,
    "value" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT '',
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "touchAt" TIMESTAMP(3),

    CONSTRAINT "AttributionRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Experiment" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "audienceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "holdoutPct" INTEGER NOT NULL DEFAULT 10,
    "metric" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Experiment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AttributionRecord_clientId_model_occurredAt_idx" ON "AttributionRecord"("clientId", "model", "occurredAt");

-- CreateIndex
CREATE INDEX "AttributionRecord_campaignId_idx" ON "AttributionRecord"("campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "AttributionRecord_outcomeEventId_model_touchKey_key" ON "AttributionRecord"("outcomeEventId", "model", "touchKey");

-- CreateIndex
CREATE INDEX "Experiment_clientId_idx" ON "Experiment"("clientId");

-- CreateIndex
CREATE INDEX "Experiment_audienceId_status_idx" ON "Experiment"("audienceId", "status");

-- AddForeignKey
ALTER TABLE "Experiment" ADD CONSTRAINT "Experiment_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Experiment" ADD CONSTRAINT "Experiment_audienceId_fkey" FOREIGN KEY ("audienceId") REFERENCES "Audience"("id") ON DELETE CASCADE ON UPDATE CASCADE;
