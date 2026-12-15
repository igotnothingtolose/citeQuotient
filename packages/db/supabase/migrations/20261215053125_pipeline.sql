CREATE TYPE "public"."alert_kind" AS ENUM('balance_low', 'payment_required', 'ip_not_allowed', 'failure_rate', 'queue_delay', 'daily_spend');--> statement-breakpoint
CREATE TYPE "public"."answer_status" AS ENUM('ok', 'no_answer', 'no_ai_overview', 'error');--> statement-breakpoint
CREATE TYPE "public"."check_status" AS ENUM('open', 'complete', 'partial');--> statement-breakpoint
CREATE TYPE "public"."dead_letter_state" AS ENUM('dead', 'retry_requested', 'discard_requested', 'retried', 'discarded');--> statement-breakpoint
CREATE TYPE "public"."engine" AS ENUM('chatgpt', 'gemini', 'ai_overview', 'ai_mode');--> statement-breakpoint
CREATE TYPE "public"."fetch_method" AS ENUM('own', 'content_parsing', 'content_parsing_js');--> statement-breakpoint
CREATE TYPE "public"."page_status" AS ENUM('ok', 'pdf', 'video', 'not_checked');--> statement-breakpoint
CREATE TYPE "public"."provider" AS ENUM('dataforseo');--> statement-breakpoint
CREATE TYPE "public"."provider_queue" AS ENUM('standard', 'priority', 'live');--> statement-breakpoint
CREATE TYPE "public"."task_state" AS ENUM('pending', 'posting', 'posted', 'collected', 'failed');--> statement-breakpoint
CREATE TYPE "public"."usage_kind" AS ENUM('answer', 'page_fetch', 'llm_call', 'audit');--> statement-breakpoint
CREATE TABLE "answer_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"prompt_version_id" uuid NOT NULL,
	"check_id" uuid,
	"audit_id" uuid,
	"engine" "engine" NOT NULL,
	"run_index" smallint NOT NULL,
	"cache_key" text NOT NULL,
	"task_id" uuid NOT NULL,
	"answer_id" uuid,
	"answered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "answer_links_check_or_audit" CHECK (("answer_links"."check_id" is null) <> ("answer_links"."audit_id" is null)),
	CONSTRAINT "answer_links_answered" CHECK (("answer_links"."answer_id" is null) = ("answer_links"."answered_at" is null))
);
--> statement-breakpoint
CREATE TABLE "answers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"task_id" uuid NOT NULL,
	"provider" "provider" NOT NULL,
	"engine" "engine" NOT NULL,
	"model_label" text,
	"location_code" integer NOT NULL,
	"language_code" text NOT NULL,
	"device" text NOT NULL,
	"captured_at" timestamp with time zone,
	"prompt_text" text NOT NULL,
	"cache_key" text NOT NULL,
	"run_index" smallint NOT NULL,
	"status" "answer_status" NOT NULL,
	"status_code" integer,
	"status_message" text,
	"markdown" text DEFAULT '' NOT NULL,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"fanout_queries" text[] DEFAULT '{}'::text[] NOT NULL,
	"provider_brand_entities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"local_businesses" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"searched_domains" text[] DEFAULT '{}'::text[] NOT NULL,
	"check_url" text,
	"raw_object_key" text NOT NULL,
	"raw_bytes" integer NOT NULL,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "answers_citations_array" CHECK (jsonb_typeof("answers"."citations") = 'array'),
	CONSTRAINT "answers_entities_array" CHECK (jsonb_typeof("answers"."provider_brand_entities") = 'array'),
	CONSTRAINT "answers_local_businesses_array" CHECK (jsonb_typeof("answers"."local_businesses") = 'array'),
	CONSTRAINT "answers_raw_bytes_positive" CHECK ("answers"."raw_bytes" > 0),
	CONSTRAINT "answers_ok_has_text" CHECK ("answers"."status" <> 'ok' or char_length("answers"."markdown") > 0)
);
--> statement-breakpoint
CREATE TABLE "checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"prompt_version_id" uuid NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"posted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"status" "check_status" DEFAULT 'open' NOT NULL,
	"runs_expected" smallint NOT NULL,
	"runs_returned" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "checks_id_project_id_key" UNIQUE("id","project_id"),
	CONSTRAINT "checks_runs_range" CHECK ("checks"."runs_expected" >= 1 and "checks"."runs_returned" between 0 and "checks"."runs_expected"),
	CONSTRAINT "checks_closed_state" CHECK (("checks"."status" = 'open') = ("checks"."closed_at" is null))
);
--> statement-breakpoint
CREATE TABLE "dead_letters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"queue" text NOT NULL,
	"job_id" text NOT NULL,
	"job_name" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error" text NOT NULL,
	"attempts" integer NOT NULL,
	"failed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"state" "dead_letter_state" DEFAULT 'dead' NOT NULL,
	"requested_by" uuid,
	"requested_at" timestamp with time zone,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ops_alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "alert_kind" NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"message" text NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"raised_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"times_seen" integer DEFAULT 1 NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "ops_flags" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_snapshots" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "ops_snapshots_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"taken_at" timestamp with time zone DEFAULT now() NOT NULL,
	"queues" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"balance_micros" bigint,
	"daily_spend_micros" bigint DEFAULT 0 NOT NULL,
	"daily_budget_micros" bigint,
	"failure_rates" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"dead_letters" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "page_fetches" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "page_fetches_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"page_id" uuid,
	"url" text NOT NULL,
	"method" "fetch_method" NOT NULL,
	"status" "page_status" NOT NULL,
	"reason" text,
	"http_status" integer,
	"elapsed_ms" integer DEFAULT 0 NOT NULL,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"normalized_url" text NOT NULL,
	"url" text NOT NULL,
	"final_url" text,
	"method" "fetch_method" NOT NULL,
	"status" "page_status" NOT NULL,
	"reason" text,
	"http_status" integer,
	"content_type" text,
	"title" text,
	"text" text,
	"json_ld" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"truncated" boolean DEFAULT false NOT NULL,
	"bytes" integer DEFAULT 0 NOT NULL,
	"elapsed_ms" integer DEFAULT 0 NOT NULL,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "pages_json_ld_array" CHECK (jsonb_typeof("pages"."json_ld") = 'array'),
	CONSTRAINT "pages_reason_when_not_checked" CHECK (("pages"."status" = 'not_checked') = ("pages"."reason" is not null))
);
--> statement-breakpoint
CREATE TABLE "platform_admins" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "robots_cache" (
	"origin" text PRIMARY KEY NOT NULL,
	"body" text,
	"http_status" integer,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"unique_key" text NOT NULL,
	"provider" "provider" DEFAULT 'dataforseo' NOT NULL,
	"provider_task_id" text,
	"engine" "engine" NOT NULL,
	"queue" "provider_queue" NOT NULL,
	"run_index" smallint NOT NULL,
	"attempt" smallint DEFAULT 1 NOT NULL,
	"retry_of" uuid,
	"cache_key" text NOT NULL,
	"prompt_text" text NOT NULL,
	"location_code" integer NOT NULL,
	"language_code" text NOT NULL,
	"device" text NOT NULL,
	"state" "task_state" DEFAULT 'pending' NOT NULL,
	"not_before" timestamp with time zone,
	"post_attempts" smallint DEFAULT 0 NOT NULL,
	"claimed_at" timestamp with time zone,
	"posted_at" timestamp with time zone,
	"pingback_at" timestamp with time zone,
	"fetched_at" timestamp with time zone,
	"fetch_count" integer DEFAULT 0 NOT NULL,
	"status_code" integer,
	"status_message" text,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tasks_run_index_range" CHECK ("tasks"."run_index" between 1 and 20),
	CONSTRAINT "tasks_attempt_range" CHECK ("tasks"."attempt" between 1 and 2),
	CONSTRAINT "tasks_cache_key_format" CHECK ("tasks"."cache_key" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "tasks_prompt_text_length" CHECK (char_length(btrim("tasks"."prompt_text")) between 1 and 500),
	CONSTRAINT "tasks_cost_not_negative" CHECK ("tasks"."cost_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "usage_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "usage_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"workspace_id" uuid NOT NULL,
	"project_id" uuid,
	"kind" "usage_kind" NOT NULL,
	"quantity" integer DEFAULT 1 NOT NULL,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"answer_id" uuid,
	"source" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_events_quantity_positive" CHECK ("usage_events"."quantity" > 0),
	CONSTRAINT "usage_events_cost_not_negative" CHECK ("usage_events"."cost_micros" >= 0)
);
--> statement-breakpoint
ALTER TABLE "answer_links" ADD CONSTRAINT "answer_links_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_links" ADD CONSTRAINT "answer_links_answer_id_answers_id_fk" FOREIGN KEY ("answer_id") REFERENCES "public"."answers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_links" ADD CONSTRAINT "answer_links_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_links" ADD CONSTRAINT "answer_links_prompt_fk" FOREIGN KEY ("prompt_version_id","project_id") REFERENCES "public"."prompts"("id","project_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_links" ADD CONSTRAINT "answer_links_check_fk" FOREIGN KEY ("check_id","project_id") REFERENCES "public"."checks"("id","project_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answers" ADD CONSTRAINT "answers_task_id_tasks_id_fk" FOREIGN KEY ("task_id") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checks" ADD CONSTRAINT "checks_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checks" ADD CONSTRAINT "checks_prompt_fk" FOREIGN KEY ("prompt_version_id","project_id") REFERENCES "public"."prompts"("id","project_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dead_letters" ADD CONSTRAINT "dead_letters_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "page_fetches" ADD CONSTRAINT "page_fetches_page_id_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."pages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_admins" ADD CONSTRAINT "platform_admins_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_retry_of_fk" FOREIGN KEY ("retry_of") REFERENCES "public"."tasks"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_answer_id_answers_id_fk" FOREIGN KEY ("answer_id") REFERENCES "public"."answers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "answer_links_check_run_key" ON "answer_links" USING btree ("check_id","engine","run_index") WHERE "answer_links"."check_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "answer_links_audit_run_key" ON "answer_links" USING btree ("audit_id","engine","run_index") WHERE "answer_links"."audit_id" is not null;--> statement-breakpoint
CREATE INDEX "answer_links_task_id_idx" ON "answer_links" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "answer_links_answer_id_idx" ON "answer_links" USING btree ("answer_id");--> statement-breakpoint
CREATE INDEX "answer_links_project_id_idx" ON "answer_links" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "answers_task_id_key" ON "answers" USING btree ("task_id");--> statement-breakpoint
CREATE INDEX "answers_cache_key_idx" ON "answers" USING btree ("cache_key","run_index");--> statement-breakpoint
CREATE UNIQUE INDEX "checks_prompt_scheduled_key" ON "checks" USING btree ("prompt_version_id","scheduled_for");--> statement-breakpoint
CREATE INDEX "checks_project_id_idx" ON "checks" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "checks_open_idx" ON "checks" USING btree ("posted_at") WHERE "checks"."status" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "dead_letters_open_job_key" ON "dead_letters" USING btree ("queue","job_id") WHERE "dead_letters"."state" in ('dead', 'retry_requested', 'discard_requested');--> statement-breakpoint
CREATE INDEX "dead_letters_failed_at_idx" ON "dead_letters" USING btree ("failed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "ops_alerts_one_open" ON "ops_alerts" USING btree ("kind","subject") WHERE "ops_alerts"."resolved_at" is null;--> statement-breakpoint
CREATE INDEX "ops_alerts_raised_at_idx" ON "ops_alerts" USING btree ("raised_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ops_snapshots_taken_at_idx" ON "ops_snapshots" USING btree ("taken_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "page_fetches_fetched_at_idx" ON "page_fetches" USING btree ("fetched_at");--> statement-breakpoint
CREATE UNIQUE INDEX "pages_normalized_url_key" ON "pages" USING btree ("normalized_url");--> statement-breakpoint
CREATE UNIQUE INDEX "tasks_unique_key_key" ON "tasks" USING btree ("unique_key");--> statement-breakpoint
CREATE UNIQUE INDEX "tasks_provider_task_id_key" ON "tasks" USING btree ("provider","provider_task_id") WHERE "tasks"."provider_task_id" is not null;--> statement-breakpoint
CREATE INDEX "tasks_state_idx" ON "tasks" USING btree ("state","engine","queue");--> statement-breakpoint
CREATE INDEX "tasks_cache_key_idx" ON "tasks" USING btree ("cache_key","run_index");--> statement-breakpoint
CREATE INDEX "tasks_posted_at_idx" ON "tasks" USING btree ("posted_at");--> statement-breakpoint
CREATE UNIQUE INDEX "usage_events_source_key" ON "usage_events" USING btree ("source");--> statement-breakpoint
CREATE INDEX "usage_events_workspace_occurred_idx" ON "usage_events" USING btree ("workspace_id","occurred_at");--> statement-breakpoint
CREATE INDEX "usage_events_answer_id_idx" ON "usage_events" USING btree ("answer_id");