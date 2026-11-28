-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "purchaseProb" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "MlModel" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "decision" TEXT NOT NULL DEFAULT '',
    "trainedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "examples" INTEGER NOT NULL,
    "positives" INTEGER NOT NULL,
    "features" TEXT[],
    "model" JSONB NOT NULL,
    "calibration" JSONB NOT NULL,
    "metrics" JSONB NOT NULL,

    CONSTRAINT "MlModel_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerScore" (
    "id" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "probability" DOUBLE PRECISION NOT NULL,
    "modelId" TEXT NOT NULL,
    "factors" JSONB NOT NULL,
    "scoredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerScore_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContentAsset" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "companyId" TEXT,
    "projectId" TEXT,
    "stage" TEXT NOT NULL,
    "unitType" TEXT NOT NULL DEFAULT '',
    "language" TEXT NOT NULL DEFAULT '',
    "format" TEXT NOT NULL DEFAULT 'image',
    "platform" "Platform" NOT NULL DEFAULT 'META',
    "accountId" TEXT,
    "creativeExternalId" TEXT NOT NULL DEFAULT '',
    "adId" TEXT,
    "name" TEXT NOT NULL,
    "headline" TEXT NOT NULL DEFAULT '',
    "body" TEXT NOT NULL DEFAULT '',
    "cta" TEXT NOT NULL DEFAULT '',
    "thumbnail" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "notes" TEXT NOT NULL DEFAULT '',
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ContentAsset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FollowUp" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '',
    "customerIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "evidence" JSONB NOT NULL DEFAULT '[]',
    "source" TEXT NOT NULL DEFAULT 'next-actions',
    "status" TEXT NOT NULL DEFAULT 'open',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "FollowUp_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MlModel_clientId_target_status_idx" ON "MlModel"("clientId", "target", "status");

-- CreateIndex
CREATE INDEX "CustomerScore_target_probability_idx" ON "CustomerScore"("target", "probability");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerScore_customerId_target_key" ON "CustomerScore"("customerId", "target");

-- CreateIndex
CREATE INDEX "ContentAsset_clientId_stage_status_idx" ON "ContentAsset"("clientId", "stage", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ContentAsset_clientId_creativeExternalId_key" ON "ContentAsset"("clientId", "creativeExternalId");

-- CreateIndex
CREATE INDEX "FollowUp_clientId_status_idx" ON "FollowUp"("clientId", "status");

-- AddForeignKey
ALTER TABLE "MlModel" ADD CONSTRAINT "MlModel_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerScore" ADD CONSTRAINT "CustomerScore_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContentAsset" ADD CONSTRAINT "ContentAsset_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FollowUp" ADD CONSTRAINT "FollowUp_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "Client"("id") ON DELETE CASCADE ON UPDATE CASCADE;
