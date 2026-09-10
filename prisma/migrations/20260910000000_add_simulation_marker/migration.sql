-- AlterTable
ALTER TABLE "campaign_leads" ADD COLUMN     "is_simulated" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "generation_jobs" ADD COLUMN     "is_simulated" BOOLEAN NOT NULL DEFAULT false;

