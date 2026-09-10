-- DropForeignKey
ALTER TABLE "campaigns" DROP CONSTRAINT "campaigns_created_by_user_id_fkey";

-- DropForeignKey
ALTER TABLE "campaigns" DROP CONSTRAINT "campaigns_service_id_fkey";

-- DropForeignKey
ALTER TABLE "feedback_sessions" DROP CONSTRAINT "feedback_sessions_user_id_fkey";

-- DropForeignKey
ALTER TABLE "sales_outcomes" DROP CONSTRAINT "sales_outcomes_user_id_fkey";

-- AlterTable
ALTER TABLE "campaigns" ALTER COLUMN "created_by_user_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "feedback_sessions" ALTER COLUMN "user_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "sales_outcomes" ALTER COLUMN "user_id" DROP NOT NULL;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("service_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_outcomes" ADD CONSTRAINT "sales_outcomes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feedback_sessions" ADD CONSTRAINT "feedback_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;

