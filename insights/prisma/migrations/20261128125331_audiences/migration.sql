-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "nextAction" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "nextDays" INTEGER,
ADD COLUMN     "nextProb" DOUBLE PRECISION,
ADD COLUMN     "nextStep" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "nextWhy" JSONB;

-- AlterTable
ALTER TABLE "CustomerIdentifier" ADD COLUMN     "visitorKey" TEXT;

-- CreateTable
CREATE TABLE "Audience" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "companyId" TEXT,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "rule" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "consentPurpose" TEXT NOT NULL DEFAULT 'ads',
    "template" TEXT NOT NULL DEFAULT '',
    "journeyId" TEXT,
    "size" INTEGER NOT NULL DEFAULT 0,
    "lastEvaluatedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Audience_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AudienceMember" (
    "id" TEXT NOT NULL,
    "audienceId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "enteredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leftAt" TIMESTAMP(3),

    CONSTRAINT "AudienceMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AudienceDestination" (
    "id" TEXT NOT NULL,
    "audienceId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "externalId" TEXT NOT NULL DEFAULT '',
    "name" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "sentCount" INTEGER NOT NULL DEFAULT 0,
    "matchedLow" INTEGER,
    "matchedHigh" INTEGER,
    "matchNote" TEXT NOT NULL DEFAULT '',
    "lastSyncAt" TIMESTAMP(3),
    "nextSyncAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AudienceDestination_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DestinationMember" (
    "destinationId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "phoneHashes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "emailHashes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DestinationMember_pkey" PRIMARY KEY ("destinationId","customerId")
);

-- CreateTable
CREATE TABLE "AudienceSyncBatch" (
    "id" TEXT NOT NULL,
    "destinationId" TEXT NOT NULL,
    "added" INTEGER NOT NULL DEFAULT 0,
    "removed" INTEGER NOT NULL DEFAULT 0,
    "identifiers" INTEGER NOT NULL DEFAULT 0,
    "skippedNoConsent" INTEGER NOT NULL DEFAULT 0,
    "skippedNoContact" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL,
    "error" TEXT NOT NULL DEFAULT '',
    "response" JSONB,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "AudienceSyncBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Journey" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "companyId" TEXT,
    "name" TEXT NOT NULL,
    "template" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "steps" JSONB NOT NULL,
    "exitRule" JSONB,
    "accountId" TEXT,
    "activatedAt" TIMESTAMP(3),
    "activatedById" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Journey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JourneyEnrollment" (
    "id" TEXT NOT NULL,
    "journeyId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "step" INTEGER NOT NULL,
    "enteredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "stepAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "exitedAt" TIMESTAMP(3),
    "exitReason" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "JourneyEnrollment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmConnection" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "companyId" TEXT,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "secretEnc" TEXT NOT NULL,
    "mapping" JSONB NOT NULL DEFAULT '{}',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "received" INTEGER NOT NULL DEFAULT 0,
    "lastEventAt" TIMESTAMP(3),
    "lastError" TEXT NOT NULL DEFAULT '',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CrmConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmDelivery" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL,
    "eventType" TEXT NOT NULL DEFAULT '',
    "customerId" TEXT,
    "error" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "CrmDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConversionSetting" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "platform" "Platform" NOT NULL,
    "destination" TEXT NOT NULL,
    "events" JSONB NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "since" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent" INTEGER NOT NULL DEFAULT 0,
    "lastSentAt" TIMESTAMP(3),
    "lastError" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConversionSetting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ConversionSend" (
    "id" TEXT NOT NULL,
    "settingId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "error" TEXT NOT NULL DEFAULT '',
    "response" JSONB,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ConversionSend_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PredictionModel" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "trainedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "windowDays" INTEGER NOT NULL,
    "people" INTEGER NOT NULL,
    "cells" JSONB NOT NULL,

    CONSTRAINT "PredictionModel_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Audience_clientId_idx" ON "Audience"("clientId");

-- CreateIndex
CREATE INDEX "AudienceMember_audienceId_leftAt_idx" ON "AudienceMember"("audienceId", "leftAt");

-- CreateIndex
CREATE INDEX "AudienceMember_customerId_idx" ON "AudienceMember"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "AudienceMember_audienceId_customerId_key" ON "AudienceMember"("audienceId", "customerId");

-- CreateIndex
CREATE INDEX "AudienceDestination_status_nextSyncAt_idx" ON "AudienceDestination"("status", "nextSyncAt");

-- CreateIndex
CREATE UNIQUE INDEX "AudienceDestination_audienceId_accountId_key" ON "AudienceDestination"("audienceId", "accountId");

-- CreateIndex
CREATE INDEX "AudienceSyncBatch_destinationId_startedAt_idx" ON "AudienceSyncBatch"("destinationId", "startedAt");

-- CreateIndex
CREATE INDEX "Journey_clientId_idx" ON "Journey"("clientId");

-- CreateIndex
CREATE INDEX "JourneyEnrollment_journeyId_step_idx" ON "JourneyEnrollment"("journeyId", "step");

-- CreateIndex
CREATE UNIQUE INDEX "JourneyEnrollment_journeyId_customerId_key" ON "JourneyEnrollment"("journeyId", "customerId");

-- CreateIndex
CREATE INDEX "CrmConnection_clientId_idx" ON "CrmConnection"("clientId");

-- CreateIndex
CREATE INDEX "CrmDelivery_connectionId_receivedAt_idx" ON "CrmDelivery"("connectionId", "receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ConversionSetting_accountId_destination_key" ON "ConversionSetting"("accountId", "destination");

-- CreateIndex
CREATE UNIQUE INDEX "ConversionSend_settingId_eventId_key" ON "ConversionSend"("settingId", "eventId");

-- CreateIndex
CREATE INDEX "PredictionModel_clientId_trainedAt_idx" ON "PredictionModel"("clientId", "trainedAt");

-- CreateIndex
CREATE INDEX "CustomerIdentifier_visitorKey_idx" ON "CustomerIdentifier"("visitorKey");

-- AddForeignKey
ALTER TABLE "Audience" ADD CONSTRAINT "Audience_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AudienceMember" ADD CONSTRAINT "AudienceMember_audienceId_fkey" FOREIGN KEY ("audienceId") REFERENCES "Audience"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AudienceMember" ADD CONSTRAINT "AudienceMember_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AudienceDestination" ADD CONSTRAINT "AudienceDestination_audienceId_fkey" FOREIGN KEY ("audienceId") REFERENCES "Audience"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AudienceDestination" ADD CONSTRAINT "AudienceDestination_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "AdAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DestinationMember" ADD CONSTRAINT "DestinationMember_destinationId_fkey" FOREIGN KEY ("destinationId") REFERENCES "AudienceDestination"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AudienceSyncBatch" ADD CONSTRAINT "AudienceSyncBatch_destinationId_fkey" FOREIGN KEY ("destinationId") REFERENCES "AudienceDestination"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Journey" ADD CONSTRAINT "Journey_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JourneyEnrollment" ADD CONSTRAINT "JourneyEnrollment_journeyId_fkey" FOREIGN KEY ("journeyId") REFERENCES "Journey"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JourneyEnrollment" ADD CONSTRAINT "JourneyEnrollment_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmConnection" ADD CONSTRAINT "CrmConnection_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CrmDelivery" ADD CONSTRAINT "CrmDelivery_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "CrmConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversionSetting" ADD CONSTRAINT "ConversionSetting_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversionSetting" ADD CONSTRAINT "ConversionSetting_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "AdAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ConversionSend" ADD CONSTRAINT "ConversionSend_settingId_fkey" FOREIGN KEY ("settingId") REFERENCES "ConversionSetting"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PredictionModel" ADD CONSTRAINT "PredictionModel_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;
