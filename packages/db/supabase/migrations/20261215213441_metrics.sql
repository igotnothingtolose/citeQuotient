CREATE TYPE "public"."metric_grain" AS ENUM('prompt', 'week');--> statement-breakpoint
CREATE TYPE "public"."metric_name" AS ENUM('mention_rate', 'share_of_voice', 'share_of_voice_weighted', 'average_position', 'citation_rate', 'citation_share', 'sentiment_positive', 'sentiment_neutral', 'sentiment_negative', 'cited_not_named', 'coverage', 'source_business_profile', 'source_own', 'source_rival', 'source_community', 'source_third_party', 'cell', 'gap_rate', 'head_to_head', 'client_labels', 'open_questions', 'model_two_labels', 'model_label_changed');--> statement-breakpoint
CREATE TYPE "public"."metric_state" AS ENUM('not_checked', 'no_answer', 'no_ai_overview', 'not_enough_runs', 'not_mentioned', 'not_enough_mentions', 'no_non_branded_prompts');--> statement-breakpoint
CREATE TYPE "public"."metric_verdict" AS ENUM('real_change', 'within_normal_swing', 'too_early_to_tell', 'baseline');--> statement-breakpoint
CREATE TYPE "public"."noise_engine" AS ENUM('chatgpt', 'gemini', 'ai_overview', 'ai_mode', 'all');--> statement-breakpoint
CREATE TYPE "public"."noise_metric" AS ENUM('mention_rate', 'share_of_voice', 'average_position', 'citation_rate', 'citation_share');--> statement-breakpoint
CREATE TYPE "public"."noise_source" AS ENUM('repeat', 'tracking');--> statement-breakpoint
CREATE TABLE "metric_requests" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "metric_requests_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"week" date NOT NULL,
	"reasons" text[] DEFAULT '{}'::text[] NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"rows_written" integer,
	"error" text,
	CONSTRAINT "metric_requests_week_monday" CHECK (extract(isodow from "metric_requests"."week") = 1),
	CONSTRAINT "metric_requests_finished" CHECK ("metric_requests"."finished_at" is null or "metric_requests"."started_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "metric_values" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "metric_values_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"week" date NOT NULL,
	"grain" "metric_grain" NOT NULL,
	"check_id" uuid,
	"checked_on" date,
	"prompt_version_id" uuid,
	"engine" "engine",
	"intent" "prompt_intent",
	"language" "language",
	"branded" boolean DEFAULT false NOT NULL,
	"brand_id" uuid,
	"model_label" text,
	"metric" "metric_name" NOT NULL,
	"value" double precision,
	"state" "metric_state",
	"numerator" double precision,
	"denominator" double precision,
	"range_low" double precision,
	"range_high" double precision,
	"bootstrap_low" double precision,
	"bootstrap_high" double precision,
	"interval_low" double precision,
	"interval_high" double precision,
	"runs" smallint NOT NULL,
	"n_valid" integer NOT NULL,
	"n_requested" integer NOT NULL,
	"coverage" double precision,
	"model_labels" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"llm_failed" integer DEFAULT 0 NOT NULL,
	"llm_unavailable" integer DEFAULT 0 NOT NULL,
	"pending" integer DEFAULT 0 NOT NULL,
	"verdict" "metric_verdict",
	"noise_band" double precision,
	"detail" jsonb,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "metric_values_series_key" UNIQUE NULLS NOT DISTINCT("project_id","week","grain","check_id","engine","intent","language","branded","brand_id","model_label","metric"),
	CONSTRAINT "metric_values_value_or_state" CHECK (("metric_values"."value" is null) <> ("metric_values"."state" is null)),
	CONSTRAINT "metric_values_grain_scope" CHECK (("metric_values"."grain" = 'prompt') = ("metric_values"."check_id" is not null and "metric_values"."prompt_version_id" is not null and "metric_values"."checked_on" is not null)),
	CONSTRAINT "metric_values_week_monday" CHECK (extract(isodow from "metric_values"."week") = 1),
	CONSTRAINT "metric_values_counts" CHECK ("metric_values"."runs" >= 0 and "metric_values"."n_valid" >= 0 and "metric_values"."n_requested" >= "metric_values"."n_valid"),
	CONSTRAINT "metric_values_verdict_value" CHECK ("metric_values"."verdict" is null or "metric_values"."value" is not null)
);
--> statement-breakpoint
CREATE TABLE "noise_params" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "noise_params_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"engine" "noise_engine" NOT NULL,
	"metric" "noise_metric" NOT NULL,
	"rho" double precision,
	"sigma" double precision,
	"rho_clusters" integer NOT NULL,
	"sigma_changes" integer NOT NULL,
	"weeks" smallint NOT NULL,
	"source" "noise_source" NOT NULL,
	"estimated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "noise_params_rho_range" CHECK ("noise_params"."rho" is null or "noise_params"."rho" between 0 and 1),
	CONSTRAINT "noise_params_sigma_positive" CHECK ("noise_params"."sigma" is null or "noise_params"."sigma" >= 0),
	CONSTRAINT "noise_params_sizes" CHECK ("noise_params"."rho_clusters" >= 0 and "noise_params"."sigma_changes" >= 0 and "noise_params"."weeks" >= 0)
);
--> statement-breakpoint
ALTER TABLE "metric_requests" ADD CONSTRAINT "metric_requests_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metric_values" ADD CONSTRAINT "metric_values_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metric_values" ADD CONSTRAINT "metric_values_check_fk" FOREIGN KEY ("check_id","project_id") REFERENCES "public"."checks"("id","project_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metric_values" ADD CONSTRAINT "metric_values_prompt_fk" FOREIGN KEY ("prompt_version_id","project_id") REFERENCES "public"."prompts"("id","project_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metric_values" ADD CONSTRAINT "metric_values_brand_fk" FOREIGN KEY ("brand_id","project_id") REFERENCES "public"."brands"("id","project_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "metric_requests_open_key" ON "metric_requests" USING btree ("project_id","week") WHERE "metric_requests"."started_at" is null;--> statement-breakpoint
CREATE INDEX "metric_requests_waiting_idx" ON "metric_requests" USING btree ("requested_at") WHERE "metric_requests"."finished_at" is null;--> statement-breakpoint
CREATE INDEX "metric_values_project_week_idx" ON "metric_values" USING btree ("project_id","week");--> statement-breakpoint
CREATE INDEX "metric_values_check_id_idx" ON "metric_values" USING btree ("check_id");--> statement-breakpoint
CREATE INDEX "noise_params_latest_idx" ON "noise_params" USING btree ("engine","metric","estimated_at");