CREATE TYPE "public"."citation_kind" AS ENUM('website', 'business_profile');--> statement-breakpoint
CREATE TYPE "public"."fix_priority" AS ENUM('normal', 'low');--> statement-breakpoint
CREATE TYPE "public"."fix_status" AS ENUM('todo', 'in_progress', 'done', 'won');--> statement-breakpoint
CREATE TYPE "public"."fix_type" AS ENUM('get_listed', 'comparison_page', 'add_faq', 'add_schema', 'update_fact', 'unblock_crawler', 'refresh_page', 'community');--> statement-breakpoint
CREATE TYPE "public"."page_decider" AS ENUM('search', 'model', 'person');--> statement-breakpoint
CREATE TYPE "public"."page_verdict" AS ENUM('rivals_not_you', 'names_you', 'no_rivals', 'not_sure', 'not_checked');--> statement-breakpoint
CREATE TYPE "public"."source_request_kind" AS ENUM('page_check', 'site_check', 'brief');--> statement-breakpoint
CREATE TYPE "public"."source_request_state" AS ENUM('pending', 'running', 'done', 'failed');--> statement-breakpoint
CREATE TABLE "cited_sites" (
	"project_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"site" text NOT NULL,
	"kind" "citation_kind" NOT NULL,
	"class" "citation_class" NOT NULL,
	"subtype" "source_subtype",
	"brand_id" uuid,
	"review_brand_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"answers" integer NOT NULL,
	"naming" integer NOT NULL,
	"prompt_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"engines" "engine"[] DEFAULT '{}'::public.engine[] NOT NULL,
	"link_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	CONSTRAINT "cited_sites_project_id_site_pk" PRIMARY KEY("project_id","site"),
	CONSTRAINT "cited_sites_counts" CHECK ("cited_sites"."answers" >= 1 and "cited_sites"."naming" between 0 and "cited_sites"."answers")
);
--> statement-breakpoint
CREATE TABLE "fix_targets" (
	"fix_id" uuid NOT NULL,
	"prompt_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"engines" "engine"[],
	CONSTRAINT "fix_targets_fix_id_prompt_id_pk" PRIMARY KEY("fix_id","prompt_id"),
	CONSTRAINT "fix_targets_engines" CHECK ("fix_targets"."engines" is null or cardinality("fix_targets"."engines") >= 1)
);
--> statement-breakpoint
CREATE TABLE "fixes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"type" "fix_type" NOT NULL,
	"title" text NOT NULL,
	"page_url" text,
	"source_page_id" uuid,
	"finding" text,
	"finding_note" text,
	"priority" "fix_priority" DEFAULT 'normal' NOT NULL,
	"status" "fix_status" DEFAULT 'todo' NOT NULL,
	"owner_role" text,
	"owner_id" uuid,
	"due_on" date,
	"notes" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"brief" jsonb,
	"brief_at" timestamp with time zone,
	"done_at" timestamp with time zone,
	"won_at" timestamp with time zone,
	"won_by" uuid,
	"won_note" text,
	"evidence" jsonb,
	"evidence_at" timestamp with time zone,
	"won_supported" boolean DEFAULT false NOT NULL,
	"dismissed_weeks" smallint,
	CONSTRAINT "fixes_id_project_id_key" UNIQUE("id","project_id"),
	CONSTRAINT "fixes_title_length" CHECK (char_length(btrim("fixes"."title")) between 1 and 200),
	CONSTRAINT "fixes_page_url" CHECK ("fixes"."page_url" is null or (char_length("fixes"."page_url") <= 2000 and "fixes"."page_url" ~ '^https?://')),
	CONSTRAINT "fixes_owner_role_length" CHECK ("fixes"."owner_role" is null or char_length(btrim("fixes"."owner_role")) between 1 and 60),
	CONSTRAINT "fixes_notes_length" CHECK (char_length("fixes"."notes") <= 4000),
	CONSTRAINT "fixes_won_note_length" CHECK (char_length("fixes"."won_note") <= 1000),
	CONSTRAINT "fixes_done" CHECK (("fixes"."status" in ('done', 'won')) = ("fixes"."done_at" is not null)),
	CONSTRAINT "fixes_won" CHECK (("fixes"."status" = 'won') = ("fixes"."won_at" is not null)),
	CONSTRAINT "fixes_won_why" CHECK ("fixes"."status" <> 'won' or "fixes"."won_supported" or char_length(btrim(coalesce("fixes"."won_note", ''))) > 0),
	CONSTRAINT "fixes_evidence" CHECK ("fixes"."evidence" is null or "fixes"."done_at" is not null),
	CONSTRAINT "fixes_brief" CHECK (("fixes"."brief" is null) = ("fixes"."brief_at" is null))
);
--> statement-breakpoint
CREATE TABLE "site_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"pages" smallint NOT NULL,
	"findings" jsonb NOT NULL,
	CONSTRAINT "site_checks_pages" CHECK ("site_checks"."pages" >= 0),
	CONSTRAINT "site_checks_findings" CHECK (jsonb_typeof("site_checks"."findings") = 'object')
);
--> statement-breakpoint
CREATE TABLE "source_pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"page_key" text NOT NULL,
	"url" text NOT NULL,
	"title" text,
	"host" text,
	"site" text NOT NULL,
	"class" "citation_class" NOT NULL,
	"subtype" "source_subtype",
	"answers" integer DEFAULT 0 NOT NULL,
	"previous_answers" integer,
	"score" integer DEFAULT 0 NOT NULL,
	"prompt_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"engines" "engine"[] DEFAULT '{}'::public.engine[] NOT NULL,
	"link_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"verdict" "page_verdict",
	"decided_by" "page_decider",
	"reason" text,
	"page_kind" text,
	"named" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"snippet" text,
	"payment_note" text,
	"checked_at" timestamp with time zone,
	"recheck_at" timestamp with time zone,
	"brands_key" text,
	"gap_since" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"names_us_at" timestamp with time zone,
	"names_us_by" uuid,
	CONSTRAINT "source_pages_counts" CHECK ("source_pages"."answers" >= 0 and "source_pages"."previous_answers" >= 0 and "source_pages"."score" >= 0),
	CONSTRAINT "source_pages_named" CHECK (jsonb_typeof("source_pages"."named") = 'array'),
	CONSTRAINT "source_pages_page_kind" CHECK ("source_pages"."page_kind" is null or "source_pages"."page_kind" in ('page', 'video', 'pdf')),
	CONSTRAINT "source_pages_checked" CHECK (("source_pages"."verdict" is null) = ("source_pages"."checked_at" is null) and ("source_pages"."verdict" is null or "source_pages"."verdict" = 'not_checked') = ("source_pages"."decided_by" is null)),
	CONSTRAINT "source_pages_proof" CHECK ("source_pages"."verdict" <> 'rivals_not_you' or "source_pages"."snippet" is not null)
);
--> statement-breakpoint
CREATE TABLE "source_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" "source_request_kind" NOT NULL,
	"page_id" uuid,
	"fix_id" uuid,
	"fresh" boolean DEFAULT false NOT NULL,
	"state" "source_request_state" DEFAULT 'pending' NOT NULL,
	"requested_by" uuid,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"failure" text,
	CONSTRAINT "source_requests_target" CHECK (("source_requests"."kind" = 'page_check') = ("source_requests"."page_id" is not null) and ("source_requests"."kind" = 'brief') = ("source_requests"."fix_id" is not null)),
	CONSTRAINT "source_requests_failure" CHECK (("source_requests"."state" = 'failed') = ("source_requests"."failure" is not null)),
	CONSTRAINT "source_requests_attempts" CHECK ("source_requests"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "source_snapshots" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"window_from" date NOT NULL,
	"window_to" date NOT NULL,
	"answers" integer NOT NULL,
	"previous_answers" integer NOT NULL,
	"basis" jsonb NOT NULL,
	"other_brands" text[] DEFAULT '{}'::text[] NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "source_snapshots_window" CHECK ("source_snapshots"."window_from" < "source_snapshots"."window_to"),
	CONSTRAINT "source_snapshots_answers" CHECK ("source_snapshots"."answers" >= 0 and "source_snapshots"."previous_answers" >= 0)
);
--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "last_modified" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "other_text" text;--> statement-breakpoint
ALTER TABLE "cited_sites" ADD CONSTRAINT "cited_sites_brand_id_brands_id_fk" FOREIGN KEY ("brand_id") REFERENCES "public"."brands"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cited_sites" ADD CONSTRAINT "cited_sites_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fix_targets" ADD CONSTRAINT "fix_targets_fix_fk" FOREIGN KEY ("fix_id","project_id") REFERENCES "public"."fixes"("id","project_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fix_targets" ADD CONSTRAINT "fix_targets_prompt_fk" FOREIGN KEY ("prompt_id","project_id") REFERENCES "public"."prompts"("id","project_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fix_targets" ADD CONSTRAINT "fix_targets_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixes" ADD CONSTRAINT "fixes_source_page_id_source_pages_id_fk" FOREIGN KEY ("source_page_id") REFERENCES "public"."source_pages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixes" ADD CONSTRAINT "fixes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixes" ADD CONSTRAINT "fixes_won_by_users_id_fk" FOREIGN KEY ("won_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixes" ADD CONSTRAINT "fixes_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_checks" ADD CONSTRAINT "site_checks_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_pages" ADD CONSTRAINT "source_pages_names_us_by_users_id_fk" FOREIGN KEY ("names_us_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_pages" ADD CONSTRAINT "source_pages_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_requests" ADD CONSTRAINT "source_requests_page_id_source_pages_id_fk" FOREIGN KEY ("page_id") REFERENCES "public"."source_pages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_requests" ADD CONSTRAINT "source_requests_fix_id_fixes_id_fk" FOREIGN KEY ("fix_id") REFERENCES "public"."fixes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_requests" ADD CONSTRAINT "source_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_requests" ADD CONSTRAINT "source_requests_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_snapshots" ADD CONSTRAINT "source_snapshots_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "cited_sites_brand_id_idx" ON "cited_sites" USING btree ("brand_id");--> statement-breakpoint
CREATE INDEX "fix_targets_prompt_idx" ON "fix_targets" USING btree ("prompt_id","project_id");--> statement-breakpoint
CREATE INDEX "fix_targets_project_idx" ON "fix_targets" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fixes_finding_key" ON "fixes" USING btree ("project_id","finding") WHERE "fixes"."finding" is not null and "fixes"."status" <> 'won';--> statement-breakpoint
CREATE UNIQUE INDEX "fixes_source_page_key" ON "fixes" USING btree ("source_page_id") WHERE "fixes"."source_page_id" is not null and "fixes"."status" <> 'won';--> statement-breakpoint
CREATE INDEX "fixes_project_idx" ON "fixes" USING btree ("project_id","status");--> statement-breakpoint
CREATE INDEX "fixes_workspace_idx" ON "fixes" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "fixes_source_page_id_idx" ON "fixes" USING btree ("source_page_id");--> statement-breakpoint
CREATE INDEX "fixes_owner_idx" ON "fixes" USING btree ("workspace_id","owner_id");--> statement-breakpoint
CREATE INDEX "fixes_created_by_idx" ON "fixes" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "fixes_won_by_idx" ON "fixes" USING btree ("won_by");--> statement-breakpoint
CREATE INDEX "site_checks_project_idx" ON "site_checks" USING btree ("project_id","checked_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "source_pages_project_key" ON "source_pages" USING btree ("project_id","page_key");--> statement-breakpoint
CREATE INDEX "source_pages_site_idx" ON "source_pages" USING btree ("project_id","site");--> statement-breakpoint
CREATE INDEX "source_pages_names_us_by_idx" ON "source_pages" USING btree ("names_us_by");--> statement-breakpoint
CREATE UNIQUE INDEX "source_requests_open_page_key" ON "source_requests" USING btree ("page_id") WHERE "source_requests"."kind" = 'page_check' and "source_requests"."state" in ('pending', 'running');--> statement-breakpoint
CREATE UNIQUE INDEX "source_requests_open_site_key" ON "source_requests" USING btree ("project_id") WHERE "source_requests"."kind" = 'site_check' and "source_requests"."state" in ('pending', 'running');--> statement-breakpoint
CREATE UNIQUE INDEX "source_requests_open_brief_key" ON "source_requests" USING btree ("fix_id") WHERE "source_requests"."kind" = 'brief' and "source_requests"."state" in ('pending', 'running');--> statement-breakpoint
CREATE INDEX "source_requests_waiting_idx" ON "source_requests" USING btree ("created_at") WHERE "source_requests"."state" in ('pending', 'running');--> statement-breakpoint
CREATE INDEX "source_requests_project_idx" ON "source_requests" USING btree ("project_id","kind","created_at");--> statement-breakpoint
CREATE INDEX "source_requests_workspace_idx" ON "source_requests" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "source_requests_page_id_idx" ON "source_requests" USING btree ("page_id");--> statement-breakpoint
CREATE INDEX "source_requests_fix_id_idx" ON "source_requests" USING btree ("fix_id");--> statement-breakpoint
CREATE INDEX "source_requests_requested_by_idx" ON "source_requests" USING btree ("requested_by");