-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "Platform" ADD VALUE 'DV360';
ALTER TYPE "Platform" ADD VALUE 'STACKADAPT';

-- AlterTable
ALTER TABLE "Client" ADD COLUMN     "retentionMonths" INTEGER NOT NULL DEFAULT 25;
