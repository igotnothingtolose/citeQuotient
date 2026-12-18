CREATE TYPE "public"."audit_pdf_state" AS ENUM('none', 'pending', 'ready', 'failed');--> statement-breakpoint
CREATE TYPE "public"."audit_state" AS ENUM('drafting', 'review', 'collecting', 'scoring', 'published', 'failed');--> statement-breakpoint
CREATE TYPE "public"."project_kind" AS ENUM('tracking', 'audit');--> statement-breakpoint
CREATE TABLE "audits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"created_by" uuid DEFAULT auth.uid(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"domain" text NOT NULL,
	"brand_name" text NOT NULL,
	"category" text NOT NULL,
	"market" "market" NOT NULL,
	"language" "language" NOT NULL,
	"rivals" text[] DEFAULT '{}'::text[] NOT NULL,
	"question_count" smallint NOT NULL,
	"run_at_once" boolean DEFAULT true NOT NULL,
	"settings_key" text NOT NULL,
	"questions_key" text,
	"questions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"state" "audit_state" DEFAULT 'drafting' NOT NULL,
	"started_at" timestamp with time zone,
	"submitted_at" timestamp with time zone,
	"live_at" timestamp with time zone,
	"pages_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"failure" text,
	"stage_claimed_at" timestamp with time zone,
	"stage_attempts" smallint DEFAULT 0 NOT NULL,
	"site" jsonb,
	"timing" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"answers_requested" smallint,
	"answers_returned" smallint,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"report" jsonb,
	"branding" jsonb,
	"link_token" text,
	"link_hash" text,
	"link_expires_at" timestamp with time zone,
	"link_views" integer DEFAULT 0 NOT NULL,
	"last_viewed_at" timestamp with time zone,
	"pdf_state" "audit_pdf_state" DEFAULT 'none' NOT NULL,
	"pdf_attempts" smallint DEFAULT 0 NOT NULL,
	"pdf_claimed_at" timestamp with time zone,
	"pdf_key" text,
	"pdf_bytes" integer,
	"tracked_project_id" uuid,
	CONSTRAINT "audits_id_project_id_key" UNIQUE("id","project_id"),
	CONSTRAINT "audits_domain_format" CHECK ("audits"."domain" ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),
	CONSTRAINT "audits_brand_name_length" CHECK (char_length(btrim("audits"."brand_name")) between 1 and 120),
	CONSTRAINT "audits_category_length" CHECK (char_length(btrim("audits"."category")) between 1 and 120),
	CONSTRAINT "audits_rivals_count" CHECK (cardinality("audits"."rivals") <= 5),
	CONSTRAINT "audits_question_count" CHECK ("audits"."question_count" between 15 and 25),
	CONSTRAINT "audits_questions_array" CHECK (jsonb_typeof("audits"."questions") = 'array'),
	CONSTRAINT "audits_settings_key_format" CHECK ("audits"."settings_key" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "audits_questions_key_format" CHECK ("audits"."questions_key" is null or "audits"."questions_key" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "audits_started" CHECK ("audits"."state" in ('drafting', 'review', 'failed') or "audits"."started_at" is not null),
	CONSTRAINT "audits_published" CHECK (("audits"."state" = 'published') = ("audits"."published_at" is not null) and ("audits"."state" <> 'published' or ("audits"."report" is not null and "audits"."branding" is not null and "audits"."link_token" is not null and "audits"."link_expires_at" is not null))),
	CONSTRAINT "audits_failed" CHECK (("audits"."state" = 'failed') = ("audits"."failed_at" is not null) and ("audits"."state" = 'failed') = ("audits"."failure" is not null)),
	CONSTRAINT "audits_link_format" CHECK (("audits"."link_token" is null) = ("audits"."link_hash" is null) and ("audits"."link_token" is null or ("audits"."link_token" ~ '^[A-Za-z0-9_-]{43}$' and "audits"."link_hash" ~ '^[0-9a-f]{64}$'))),
	CONSTRAINT "audits_pdf" CHECK (("audits"."pdf_state" = 'ready') = ("audits"."pdf_key" is not null) and ("audits"."pdf_state" = 'none' or "audits"."state" = 'published')),
	CONSTRAINT "audits_counts" CHECK ("audits"."stage_attempts" >= 0 and "audits"."pdf_attempts" >= 0 and "audits"."link_views" >= 0 and "audits"."cost_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "workspace_branding" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"display_name" text,
	"accent" text,
	"logo" text,
	"footer" text,
	"cta_label" text,
	"cta_url" text,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_branding_lengths" CHECK (coalesce(char_length(btrim("workspace_branding"."display_name")), 1) between 1 and 120 and coalesce(char_length(btrim("workspace_branding"."footer")), 1) between 1 and 200 and coalesce(char_length(btrim("workspace_branding"."cta_label")), 1) between 1 and 80),
	CONSTRAINT "workspace_branding_accent" CHECK ("workspace_branding"."accent" is null or "workspace_branding"."accent" ~ '^#[0-9a-f]{6}$'),
	CONSTRAINT "workspace_branding_logo" CHECK ("workspace_branding"."logo" is null or (char_length("workspace_branding"."logo") <= 300000 and "workspace_branding"."logo" ~ '^data:image/(png|jpeg|webp|svg[+]xml)[[:punct:]]base64,[A-Za-z0-9+/]+=*$')),
	CONSTRAINT "workspace_branding_cta_url" CHECK ("workspace_branding"."cta_url" is null or (char_length("workspace_branding"."cta_url") <= 500 and "workspace_branding"."cta_url" ~ '^https?://[^[:space:]]+$'))
);
--> statement-breakpoint
DROP INDEX "answer_links_audit_run_key";--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "kind" "project_kind" DEFAULT 'tracking' NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "live_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "audits" ADD CONSTRAINT "audits_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audits" ADD CONSTRAINT "audits_tracked_project_id_projects_id_fk" FOREIGN KEY ("tracked_project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audits" ADD CONSTRAINT "audits_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_branding" ADD CONSTRAINT "workspace_branding_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_branding" ADD CONSTRAINT "workspace_branding_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "audits_project_id_key" ON "audits" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "audits_link_hash_key" ON "audits" USING btree ("link_hash") WHERE "audits"."link_hash" is not null;--> statement-breakpoint
CREATE INDEX "audits_workspace_created_idx" ON "audits" USING btree ("workspace_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "audits_settings_idx" ON "audits" USING btree ("workspace_id","settings_key","created_at");--> statement-breakpoint
CREATE INDEX "audits_running_idx" ON "audits" USING btree ("created_at") WHERE "audits"."state" in ('drafting', 'collecting', 'scoring') or "audits"."pdf_state" = 'pending';--> statement-breakpoint
ALTER TABLE "answer_links" ADD CONSTRAINT "answer_links_audit_fk" FOREIGN KEY ("audit_id","project_id") REFERENCES "public"."audits"("id","project_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "answer_links_audit_run_key" ON "answer_links" USING btree ("audit_id","prompt_version_id","engine","run_index") WHERE "answer_links"."audit_id" is not null;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_audit_archived" CHECK ("projects"."kind" <> 'audit' or "projects"."status" = 'archived');