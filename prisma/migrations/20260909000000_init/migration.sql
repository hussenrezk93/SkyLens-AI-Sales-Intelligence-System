-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "user_role" AS ENUM ('ADMIN', 'SALES');

-- CreateEnum
CREATE TYPE "language" AS ENUM ('AR', 'EN');

-- CreateEnum
CREATE TYPE "target_type" AS ENUM ('B2B', 'B2C');

-- CreateEnum
CREATE TYPE "quality_mode" AS ENUM ('HIGH_QUALITY', 'BALANCED', 'MORE_LEADS');

-- CreateEnum
CREATE TYPE "campaign_status" AS ENUM ('DRAFT', 'READY', 'GENERATING', 'PARTIAL', 'COMPLETED', 'FAILED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "qualification_status" AS ENUM ('QUALIFIED', 'REVIEW', 'LOW_PRIORITY');

-- CreateEnum
CREATE TYPE "verification_status" AS ENUM ('VERIFIED', 'PARTIALLY_VERIFIED', 'NEEDS_REVIEW');

-- CreateEnum
CREATE TYPE "sales_state" AS ENUM ('NEW', 'READY_TO_CONTACT', 'CONTACT_ATTEMPTED', 'FOLLOW_UP_NEEDED', 'NEGOTIATING', 'CLOSED_WON', 'CLOSED_LOST');

-- CreateEnum
CREATE TYPE "outcome_type" AS ENUM ('WON', 'LOST', 'INTERESTED', 'FOLLOW_UP', 'NOT_INTERESTED', 'NO_ANSWER', 'WRONG_FIT', 'EXISTING_PROVIDER', 'COULD_NOT_REACH');

-- CreateEnum
CREATE TYPE "reason_code" AS ENUM ('PRICE', 'TIMING', 'NO_NEED', 'WRONG_FIT', 'EXISTING_PROVIDER', 'NO_BUDGET', 'NO_DECISION_MAKER', 'WRONG_CONTACT', 'BAD_CONTACT_DETAILS', 'NOT_THE_RIGHT_INDUSTRY', 'COMPANY_TOO_SMALL', 'COMPANY_TOO_LARGE', 'WRONG_LOCATION', 'OTHER');

-- CreateEnum
CREATE TYPE "contact_verification_status" AS ENUM ('VERIFIED', 'UNVERIFIED', 'INVALID');

-- CreateEnum
CREATE TYPE "connector_provider" AS ENUM ('WEB_SEARCH', 'COMPANY_WEBSITE', 'BUSINESS_DIRECTORY', 'MAPS_BUSINESS_DATABASE', 'PUBLIC_BUSINESS_API', 'SOCIAL_SOURCE', 'CUSTOM');

-- CreateEnum
CREATE TYPE "connector_status" AS ENUM ('ACTIVE', 'INACTIVE', 'ERROR');

-- CreateEnum
CREATE TYPE "generation_stage" AS ENUM ('QUEUED', 'DISCOVERY', 'ENRICHMENT', 'VERIFICATION', 'SCORING', 'FINALIZING', 'DONE');

-- CreateEnum
CREATE TYPE "generation_job_status" AS ENUM ('QUEUED', 'RUNNING', 'PARTIAL', 'COMPLETED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "source_run_status" AS ENUM ('RUNNING', 'SUCCEEDED', 'FAILED', 'RATE_LIMITED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "feedback_session_status" AS ENUM ('PENDING', 'IN_PROGRESS', 'COMPLETED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "feedback_question_type" AS ENUM ('SINGLE_CHOICE', 'MULTI_CHOICE', 'FREE_TEXT', 'BOOLEAN', 'DATE', 'SCALE');

-- CreateEnum
CREATE TYPE "learning_signal_type" AS ENUM ('WRONG_FIT_REASON', 'WIN_DRIVER', 'LOSS_DRIVER', 'CONTACT_QUALITY', 'TIMING', 'PRICE_SENSITIVITY', 'EXISTING_PROVIDER', 'ICP_ADJUSTMENT', 'SOURCE_QUALITY', 'EVIDENCE_QUALITY', 'OTHER');

-- CreateEnum
CREATE TYPE "pattern_stage" AS ENUM ('NEW_SIGNAL', 'EMERGING_PATTERN', 'STRONG_PATTERN', 'CONFIRMED_INSIGHT');

-- CreateEnum
CREATE TYPE "insight_status" AS ENUM ('NEW', 'ACCEPTED', 'IGNORED');

-- CreateEnum
CREATE TYPE "confidence_level" AS ENUM ('LOW', 'MEDIUM', 'HIGH');

-- CreateEnum
CREATE TYPE "ai_operation_type" AS ENUM ('BRAIN_STRUCTURING', 'SEARCH_STRATEGY', 'DISCOVERY', 'ENRICHMENT', 'VERIFICATION', 'SCORING', 'COPILOT', 'FEEDBACK_QUESTIONS', 'FEEDBACK_CLASSIFICATION', 'LEARNING_AGGREGATION', 'OTHER');

-- CreateEnum
CREATE TYPE "lead_event_type" AS ENUM ('GENERATED', 'ENRICHED', 'VERIFIED', 'SCORED', 'VIEWED', 'COPILOT_USED', 'CONTACT_ATTEMPTED', 'OUTCOME_RECORDED', 'FEEDBACK_COMPLETED', 'SALES_STATE_CHANGED', 'FOLLOW_UP_SCHEDULED', 'REAPPEARED_IN_CAMPAIGN', 'NOTE_ADDED');

-- CreateTable
CREATE TABLE "companies" (
    "company_id" TEXT NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "industry" VARCHAR(120),
    "website" VARCHAR(500),
    "language" "language" NOT NULL DEFAULT 'AR',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "companies_pkey" PRIMARY KEY ("company_id")
);

-- CreateTable
CREATE TABLE "users" (
    "user_id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "email" VARCHAR(255) NOT NULL,
    "password_hash" VARCHAR(255) NOT NULL,
    "role" "user_role" NOT NULL DEFAULT 'SALES',
    "language" "language" NOT NULL DEFAULT 'AR',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "last_login_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "refresh_tokens" (
    "token_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "token_hash" VARCHAR(128) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "user_agent" VARCHAR(400),
    "ip_address" VARCHAR(64),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("token_id")
);

-- CreateTable
CREATE TABLE "company_brains" (
    "brain_id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "profile_json" JSONB NOT NULL DEFAULT '{}',
    "icp_json" JSONB NOT NULL DEFAULT '{}',
    "in_scope_rules" JSONB NOT NULL DEFAULT '[]',
    "out_scope_rules" JSONB NOT NULL DEFAULT '[]',
    "sales_knowledge" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "company_brains_pkey" PRIMARY KEY ("brain_id")
);

-- CreateTable
CREATE TABLE "services" (
    "service_id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "price_range" VARCHAR(120),
    "problem_solved" TEXT,
    "key_benefit" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "services_pkey" PRIMARY KEY ("service_id")
);

-- CreateTable
CREATE TABLE "campaigns" (
    "campaign_id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "service_id" TEXT NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "goal" TEXT,
    "target_type" "target_type" NOT NULL DEFAULT 'B2B',
    "target_filters_json" JSONB NOT NULL DEFAULT '{}',
    "quality_mode" "quality_mode" NOT NULL DEFAULT 'BALANCED',
    "requested_leads" INTEGER NOT NULL DEFAULT 50,
    "status" "campaign_status" NOT NULL DEFAULT 'DRAFT',
    "estimated_cost" DECIMAL(12,4),
    "estimated_seconds" INTEGER,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("campaign_id")
);

-- CreateTable
CREATE TABLE "budgets" (
    "budget_id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "month" DATE NOT NULL,
    "monthly_limit" DECIMAL(12,2) NOT NULL,
    "spent_amount" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "hard_limit" DECIMAL(12,2),
    "currency" VARCHAR(3) NOT NULL DEFAULT 'USD',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "budgets_pkey" PRIMARY KEY ("budget_id")
);

-- CreateTable
CREATE TABLE "source_connectors" (
    "connector_id" TEXT NOT NULL,
    "company_id" TEXT,
    "name" VARCHAR(150) NOT NULL,
    "provider" "connector_provider" NOT NULL,
    "status" "connector_status" NOT NULL DEFAULT 'ACTIVE',
    "config_json" JSONB NOT NULL DEFAULT '{}',
    "last_error_at" TIMESTAMP(3),
    "last_error_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "source_connectors_pkey" PRIMARY KEY ("connector_id")
);

-- CreateTable
CREATE TABLE "campaign_sources" (
    "campaign_source_id" TEXT NOT NULL,
    "campaign_id" TEXT NOT NULL,
    "connector_id" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "campaign_sources_pkey" PRIMARY KEY ("campaign_source_id")
);

-- CreateTable
CREATE TABLE "leads" (
    "lead_id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "company_name" VARCHAR(300) NOT NULL,
    "website" VARCHAR(500),
    "industry" VARCHAR(150),
    "size" VARCHAR(60),
    "location" VARCHAR(200),
    "description" TEXT,
    "canonical_key" VARCHAR(300) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "leads_pkey" PRIMARY KEY ("lead_id")
);

-- CreateTable
CREATE TABLE "campaign_leads" (
    "campaign_lead_id" TEXT NOT NULL,
    "campaign_id" TEXT NOT NULL,
    "lead_id" TEXT NOT NULL,
    "generation_job_id" TEXT,
    "score" INTEGER,
    "qualification_status" "qualification_status" NOT NULL DEFAULT 'REVIEW',
    "verification_status" "verification_status" NOT NULL DEFAULT 'NEEDS_REVIEW',
    "current_sales_state" "sales_state" NOT NULL DEFAULT 'NEW',
    "potential_need" TEXT,
    "score_components_json" JSONB,
    "why_this_lead" TEXT,
    "strong_signals_json" JSONB NOT NULL DEFAULT '[]',
    "weak_signals_json" JSONB NOT NULL DEFAULT '[]',
    "applied_rule_ids_json" JSONB NOT NULL DEFAULT '[]',
    "pipeline_stage" "generation_stage" NOT NULL DEFAULT 'QUEUED',
    "generated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "last_contacted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "campaign_leads_pkey" PRIMARY KEY ("campaign_lead_id")
);

-- CreateTable
CREATE TABLE "lead_evidence" (
    "evidence_id" TEXT NOT NULL,
    "campaign_lead_id" TEXT NOT NULL,
    "source_run_id" TEXT,
    "claim" TEXT NOT NULL,
    "source_url" VARCHAR(1000),
    "source_name" VARCHAR(200),
    "evidence_date" TIMESTAMP(3),
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_evidence_pkey" PRIMARY KEY ("evidence_id")
);

-- CreateTable
CREATE TABLE "lead_contacts" (
    "contact_id" TEXT NOT NULL,
    "lead_id" TEXT NOT NULL,
    "name" VARCHAR(200),
    "role" VARCHAR(200),
    "business_email" VARCHAR(320),
    "business_phone" VARCHAR(60),
    "profile_url" VARCHAR(1000),
    "verified_status" "contact_verification_status" NOT NULL DEFAULT 'UNVERIFIED',
    "is_decision_maker" BOOLEAN NOT NULL DEFAULT false,
    "source_url" VARCHAR(1000),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lead_contacts_pkey" PRIMARY KEY ("contact_id")
);

-- CreateTable
CREATE TABLE "lead_history" (
    "history_id" TEXT NOT NULL,
    "campaign_lead_id" TEXT NOT NULL,
    "user_id" TEXT,
    "event_type" "lead_event_type" NOT NULL,
    "event_data_json" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_history_pkey" PRIMARY KEY ("history_id")
);

-- CreateTable
CREATE TABLE "generation_jobs" (
    "job_id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "campaign_id" TEXT NOT NULL,
    "status" "generation_job_status" NOT NULL DEFAULT 'QUEUED',
    "stage" "generation_stage" NOT NULL DEFAULT 'QUEUED',
    "quality_mode" "quality_mode" NOT NULL,
    "requested_leads" INTEGER NOT NULL,
    "completed_leads" INTEGER NOT NULL DEFAULT 0,
    "discovered_leads" INTEGER NOT NULL DEFAULT 0,
    "failed_leads" INTEGER NOT NULL DEFAULT 0,
    "qualified_leads" INTEGER NOT NULL DEFAULT 0,
    "stage_progress_json" JSONB NOT NULL DEFAULT '{}',
    "estimated_cost" DECIMAL(12,4),
    "actual_cost" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "estimated_seconds" INTEGER,
    "first_lead_ready_at" TIMESTAMP(3),
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "error_message" TEXT,
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "idempotency_key" VARCHAR(120),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "generation_jobs_pkey" PRIMARY KEY ("job_id")
);

-- CreateTable
CREATE TABLE "source_runs" (
    "source_run_id" TEXT NOT NULL,
    "job_id" TEXT NOT NULL,
    "connector_id" TEXT NOT NULL,
    "status" "source_run_status" NOT NULL DEFAULT 'RUNNING',
    "stage" "generation_stage" NOT NULL DEFAULT 'DISCOVERY',
    "request_payload_json" JSONB NOT NULL DEFAULT '{}',
    "result_count" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "duration_ms" INTEGER,

    CONSTRAINT "source_runs_pkey" PRIMARY KEY ("source_run_id")
);

-- CreateTable
CREATE TABLE "sales_outcomes" (
    "outcome_id" TEXT NOT NULL,
    "campaign_lead_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "outcome_type" "outcome_type" NOT NULL,
    "reason_code" "reason_code",
    "free_text_note" TEXT,
    "follow_up_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sales_outcomes_pkey" PRIMARY KEY ("outcome_id")
);

-- CreateTable
CREATE TABLE "feedback_sessions" (
    "session_id" TEXT NOT NULL,
    "outcome_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "status" "feedback_session_status" NOT NULL DEFAULT 'PENDING',
    "ai_summary_json" JSONB,
    "question_count" INTEGER NOT NULL DEFAULT 0,
    "max_questions" INTEGER NOT NULL DEFAULT 5,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "feedback_sessions_pkey" PRIMARY KEY ("session_id")
);

-- CreateTable
CREATE TABLE "feedback_answers" (
    "answer_id" TEXT NOT NULL,
    "session_id" TEXT NOT NULL,
    "question_text" TEXT NOT NULL,
    "question_type" "feedback_question_type" NOT NULL,
    "question_options_json" JSONB NOT NULL DEFAULT '[]',
    "answer_text" TEXT,
    "structured_value_json" JSONB,
    "sequence_no" INTEGER NOT NULL,
    "answered_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "feedback_answers_pkey" PRIMARY KEY ("answer_id")
);

-- CreateTable
CREATE TABLE "learning_signals" (
    "signal_id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "campaign_lead_id" TEXT,
    "insight_id" TEXT,
    "signal_type" "learning_signal_type" NOT NULL,
    "subject" VARCHAR(300) NOT NULL,
    "value_json" JSONB NOT NULL DEFAULT '{}',
    "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0.5,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "learning_signals_pkey" PRIMARY KEY ("signal_id")
);

-- CreateTable
CREATE TABLE "learning_insights" (
    "insight_id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "service_id" TEXT,
    "pattern_key" VARCHAR(300) NOT NULL,
    "summary" TEXT NOT NULL,
    "stage" "pattern_stage" NOT NULL DEFAULT 'NEW_SIGNAL',
    "confidence_level" "confidence_level" NOT NULL DEFAULT 'LOW',
    "status" "insight_status" NOT NULL DEFAULT 'NEW',
    "signal_count" INTEGER NOT NULL DEFAULT 0,
    "proposed_rule_json" JSONB,
    "accepted_by_user_id" TEXT,
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "learning_insights_pkey" PRIMARY KEY ("insight_id")
);

-- CreateTable
CREATE TABLE "ai_usage_logs" (
    "usage_id" TEXT NOT NULL,
    "company_id" TEXT NOT NULL,
    "campaign_id" TEXT,
    "campaign_lead_id" TEXT,
    "job_id" TEXT,
    "operation_type" "ai_operation_type" NOT NULL,
    "provider" VARCHAR(40) NOT NULL DEFAULT 'mock',
    "model" VARCHAR(120),
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "search_calls" INTEGER NOT NULL DEFAULT 0,
    "token_cost" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "search_cost" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "total_cost" DECIMAL(12,6) NOT NULL DEFAULT 0,
    "duration_ms" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_usage_logs_pkey" PRIMARY KEY ("usage_id")
);

-- CreateIndex
CREATE INDEX "companies_is_active_idx" ON "companies"("is_active");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE INDEX "users_company_id_is_active_idx" ON "users"("company_id", "is_active");

-- CreateIndex
CREATE INDEX "users_company_id_role_idx" ON "users"("company_id", "role");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "refresh_tokens_user_id_revoked_at_idx" ON "refresh_tokens"("user_id", "revoked_at");

-- CreateIndex
CREATE INDEX "refresh_tokens_expires_at_idx" ON "refresh_tokens"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "company_brains_company_id_key" ON "company_brains"("company_id");

-- CreateIndex
CREATE INDEX "services_company_id_is_active_idx" ON "services"("company_id", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "services_company_id_name_key" ON "services"("company_id", "name");

-- CreateIndex
CREATE INDEX "campaigns_company_id_status_idx" ON "campaigns"("company_id", "status");

-- CreateIndex
CREATE INDEX "campaigns_company_id_created_at_idx" ON "campaigns"("company_id", "created_at");

-- CreateIndex
CREATE INDEX "campaigns_service_id_idx" ON "campaigns"("service_id");

-- CreateIndex
CREATE UNIQUE INDEX "budgets_company_id_month_key" ON "budgets"("company_id", "month");

-- CreateIndex
CREATE INDEX "source_connectors_status_idx" ON "source_connectors"("status");

-- CreateIndex
CREATE UNIQUE INDEX "source_connectors_company_id_name_key" ON "source_connectors"("company_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_sources_campaign_id_connector_id_key" ON "campaign_sources"("campaign_id", "connector_id");

-- CreateIndex
CREATE INDEX "leads_company_id_industry_idx" ON "leads"("company_id", "industry");

-- CreateIndex
CREATE INDEX "leads_company_id_location_idx" ON "leads"("company_id", "location");

-- CreateIndex
CREATE UNIQUE INDEX "leads_company_id_canonical_key_key" ON "leads"("company_id", "canonical_key");

-- CreateIndex
CREATE INDEX "campaign_leads_campaign_id_score_idx" ON "campaign_leads"("campaign_id", "score" DESC);

-- CreateIndex
CREATE INDEX "campaign_leads_campaign_id_qualification_status_idx" ON "campaign_leads"("campaign_id", "qualification_status");

-- CreateIndex
CREATE INDEX "campaign_leads_campaign_id_current_sales_state_idx" ON "campaign_leads"("campaign_id", "current_sales_state");

-- CreateIndex
CREATE INDEX "campaign_leads_lead_id_idx" ON "campaign_leads"("lead_id");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_leads_campaign_id_lead_id_key" ON "campaign_leads"("campaign_id", "lead_id");

-- CreateIndex
CREATE INDEX "lead_evidence_campaign_lead_id_idx" ON "lead_evidence"("campaign_lead_id");

-- CreateIndex
CREATE INDEX "lead_contacts_lead_id_is_decision_maker_idx" ON "lead_contacts"("lead_id", "is_decision_maker");

-- CreateIndex
CREATE INDEX "lead_history_campaign_lead_id_created_at_idx" ON "lead_history"("campaign_lead_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "generation_jobs_idempotency_key_key" ON "generation_jobs"("idempotency_key");

-- CreateIndex
CREATE INDEX "generation_jobs_company_id_status_idx" ON "generation_jobs"("company_id", "status");

-- CreateIndex
CREATE INDEX "generation_jobs_campaign_id_created_at_idx" ON "generation_jobs"("campaign_id", "created_at");

-- CreateIndex
CREATE INDEX "source_runs_job_id_status_idx" ON "source_runs"("job_id", "status");

-- CreateIndex
CREATE INDEX "source_runs_connector_id_started_at_idx" ON "source_runs"("connector_id", "started_at");

-- CreateIndex
CREATE INDEX "sales_outcomes_campaign_lead_id_created_at_idx" ON "sales_outcomes"("campaign_lead_id", "created_at");

-- CreateIndex
CREATE INDEX "sales_outcomes_user_id_created_at_idx" ON "sales_outcomes"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "sales_outcomes_outcome_type_idx" ON "sales_outcomes"("outcome_type");

-- CreateIndex
CREATE UNIQUE INDEX "feedback_sessions_outcome_id_key" ON "feedback_sessions"("outcome_id");

-- CreateIndex
CREATE INDEX "feedback_sessions_user_id_status_idx" ON "feedback_sessions"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "feedback_answers_session_id_sequence_no_key" ON "feedback_answers"("session_id", "sequence_no");

-- CreateIndex
CREATE INDEX "learning_signals_company_id_signal_type_subject_idx" ON "learning_signals"("company_id", "signal_type", "subject");

-- CreateIndex
CREATE INDEX "learning_signals_company_id_created_at_idx" ON "learning_signals"("company_id", "created_at");

-- CreateIndex
CREATE INDEX "learning_insights_company_id_status_idx" ON "learning_insights"("company_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "learning_insights_company_id_pattern_key_key" ON "learning_insights"("company_id", "pattern_key");

-- CreateIndex
CREATE INDEX "ai_usage_logs_company_id_created_at_idx" ON "ai_usage_logs"("company_id", "created_at");

-- CreateIndex
CREATE INDEX "ai_usage_logs_campaign_id_idx" ON "ai_usage_logs"("campaign_id");

-- CreateIndex
CREATE INDEX "ai_usage_logs_company_id_operation_type_idx" ON "ai_usage_logs"("company_id", "operation_type");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("company_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("user_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "company_brains" ADD CONSTRAINT "company_brains_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("company_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "services" ADD CONSTRAINT "services_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("company_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("company_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("service_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_created_by_user_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("company_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "source_connectors" ADD CONSTRAINT "source_connectors_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("company_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_sources" ADD CONSTRAINT "campaign_sources_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("campaign_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_sources" ADD CONSTRAINT "campaign_sources_connector_id_fkey" FOREIGN KEY ("connector_id") REFERENCES "source_connectors"("connector_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leads" ADD CONSTRAINT "leads_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("company_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_leads" ADD CONSTRAINT "campaign_leads_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("campaign_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_leads" ADD CONSTRAINT "campaign_leads_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("lead_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_leads" ADD CONSTRAINT "campaign_leads_generation_job_id_fkey" FOREIGN KEY ("generation_job_id") REFERENCES "generation_jobs"("job_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_evidence" ADD CONSTRAINT "lead_evidence_campaign_lead_id_fkey" FOREIGN KEY ("campaign_lead_id") REFERENCES "campaign_leads"("campaign_lead_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_evidence" ADD CONSTRAINT "lead_evidence_source_run_id_fkey" FOREIGN KEY ("source_run_id") REFERENCES "source_runs"("source_run_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_contacts" ADD CONSTRAINT "lead_contacts_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("lead_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_history" ADD CONSTRAINT "lead_history_campaign_lead_id_fkey" FOREIGN KEY ("campaign_lead_id") REFERENCES "campaign_leads"("campaign_lead_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_history" ADD CONSTRAINT "lead_history_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generation_jobs" ADD CONSTRAINT "generation_jobs_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("company_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "generation_jobs" ADD CONSTRAINT "generation_jobs_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("campaign_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "source_runs" ADD CONSTRAINT "source_runs_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "generation_jobs"("job_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "source_runs" ADD CONSTRAINT "source_runs_connector_id_fkey" FOREIGN KEY ("connector_id") REFERENCES "source_connectors"("connector_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_outcomes" ADD CONSTRAINT "sales_outcomes_campaign_lead_id_fkey" FOREIGN KEY ("campaign_lead_id") REFERENCES "campaign_leads"("campaign_lead_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sales_outcomes" ADD CONSTRAINT "sales_outcomes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feedback_sessions" ADD CONSTRAINT "feedback_sessions_outcome_id_fkey" FOREIGN KEY ("outcome_id") REFERENCES "sales_outcomes"("outcome_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feedback_sessions" ADD CONSTRAINT "feedback_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "feedback_answers" ADD CONSTRAINT "feedback_answers_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "feedback_sessions"("session_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learning_signals" ADD CONSTRAINT "learning_signals_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("company_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learning_signals" ADD CONSTRAINT "learning_signals_campaign_lead_id_fkey" FOREIGN KEY ("campaign_lead_id") REFERENCES "campaign_leads"("campaign_lead_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learning_signals" ADD CONSTRAINT "learning_signals_insight_id_fkey" FOREIGN KEY ("insight_id") REFERENCES "learning_insights"("insight_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learning_insights" ADD CONSTRAINT "learning_insights_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("company_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learning_insights" ADD CONSTRAINT "learning_insights_service_id_fkey" FOREIGN KEY ("service_id") REFERENCES "services"("service_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learning_insights" ADD CONSTRAINT "learning_insights_accepted_by_user_id_fkey" FOREIGN KEY ("accepted_by_user_id") REFERENCES "users"("user_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_usage_logs" ADD CONSTRAINT "ai_usage_logs_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "companies"("company_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_usage_logs" ADD CONSTRAINT "ai_usage_logs_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("campaign_id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_usage_logs" ADD CONSTRAINT "ai_usage_logs_campaign_lead_id_fkey" FOREIGN KEY ("campaign_lead_id") REFERENCES "campaign_leads"("campaign_lead_id") ON DELETE SET NULL ON UPDATE CASCADE;

