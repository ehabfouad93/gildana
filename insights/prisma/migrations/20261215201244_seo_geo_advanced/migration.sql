-- AlterTable
ALTER TABLE "AiVisibility" ADD COLUMN     "sources" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "GeoAudit" ADD COLUMN     "pages" JSONB;

-- AlterTable
ALTER TABLE "SeoCrawl" ADD COLUMN     "competitor" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "Site" ADD COLUMN     "autoCrawl" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "competitors" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "path" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE "AiBotHit" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "bot" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "status" INTEGER NOT NULL,
    "hits" INTEGER NOT NULL,

    CONSTRAINT "AiBotHit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiBotHit_siteId_day_idx" ON "AiBotHit"("siteId", "day");

-- CreateIndex
CREATE UNIQUE INDEX "AiBotHit_siteId_day_bot_path_status_key" ON "AiBotHit"("siteId", "day", "bot", "path", "status");

-- AddForeignKey
ALTER TABLE "AiBotHit" ADD CONSTRAINT "AiBotHit_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable
ALTER TABLE "SeoPage" ADD COLUMN     "aiSuggestion" JSONB;

ALTER TABLE "SeoPage" ADD COLUMN     "lastmod" TEXT NOT NULL DEFAULT '';
