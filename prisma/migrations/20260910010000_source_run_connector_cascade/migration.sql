-- DropForeignKey
ALTER TABLE "source_runs" DROP CONSTRAINT "source_runs_connector_id_fkey";

-- AddForeignKey
ALTER TABLE "source_runs" ADD CONSTRAINT "source_runs_connector_id_fkey" FOREIGN KEY ("connector_id") REFERENCES "source_connectors"("connector_id") ON DELETE CASCADE ON UPDATE CASCADE;

