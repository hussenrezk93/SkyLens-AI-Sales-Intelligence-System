-- AlterTable
ALTER TABLE "campaign_leads" ADD COLUMN     "copilot_generated_at" TIMESTAMP(3),
ADD COLUMN     "copilot_json" JSONB,
ADD COLUMN     "copilot_model" VARCHAR(120);

