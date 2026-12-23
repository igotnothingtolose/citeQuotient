CREATE TYPE "public"."client_link_kind" AS ENUM('report', 'view');--> statement-breakpoint
CREATE TYPE "public"."delivery_state" AS ENUM('due', 'sent', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."recipient_pause" AS ENUM('bounced', 'complained', 'unsubscribed');--> statement-breakpoint
CREATE TYPE "public"."report_kind" AS ENUM('monthly', 'weekly');--> statement-breakpoint
CREATE TYPE "public"."report_send_day" AS ENUM('first_of_month', 'second_working_day', 'monday', 'friday');--> statement-breakpoint
CREATE TYPE "public"."report_state" AS ENUM('preparing', 'held', 'released', 'discarded', 'failed');--> statement-breakpoint
CREATE TYPE "public"."report_trigger" AS ENUM('schedule', 'person');--> statement-breakpoint
CREATE TYPE "public"."view_section" AS ENUM('tiles', 'trend', 'prompts', 'perception', 'matrix', 'fixes');--> statement-breakpoint
CREATE TABLE "client_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"kind" "report_kind" NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"trigger" "report_trigger" NOT NULL,
	"requested_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"send_on" date,
	"hold" boolean NOT NULL,
	"state" "report_state" DEFAULT 'preparing' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"claimed_at" timestamp with time zone,
	"made_at" timestamp with time zone,
	"failure" text,
	"released_at" timestamp with time zone,
	"released_by" uuid,
	"report" jsonb,
	"branding" jsonb,
	"baseline" boolean DEFAULT false NOT NULL,
	"comments" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"pdf_state" "audit_pdf_state" DEFAULT 'none' NOT NULL,
	"pdf_attempts" smallint DEFAULT 0 NOT NULL,
	"pdf_claimed_at" timestamp with time zone,
	"pdf_key" text,
	"pdf_bytes" integer,
	CONSTRAINT "client_reports_id_project_id_key" UNIQUE("id","project_id"),
	CONSTRAINT "client_reports_period" CHECK ("client_reports"."period_to" > "client_reports"."period_from"),
	CONSTRAINT "client_reports_send_on" CHECK (("client_reports"."trigger" = 'schedule') = ("client_reports"."send_on" is not null)),
	CONSTRAINT "client_reports_made" CHECK ("client_reports"."state" not in ('held', 'released') or ("client_reports"."report" is not null and "client_reports"."branding" is not null and "client_reports"."made_at" is not null)),
	CONSTRAINT "client_reports_released" CHECK (("client_reports"."state" = 'released') = ("client_reports"."released_at" is not null)),
	CONSTRAINT "client_reports_failed" CHECK (("client_reports"."state" = 'failed') = ("client_reports"."failure" is not null)),
	CONSTRAINT "client_reports_comments" CHECK (jsonb_typeof("client_reports"."comments") = 'object'),
	CONSTRAINT "client_reports_pdf" CHECK (("client_reports"."pdf_state" <> 'ready' or "client_reports"."pdf_key" is not null) and ("client_reports"."pdf_state" = 'none' or ("client_reports"."state" = 'released' and "client_reports"."kind" = 'monthly'))),
	CONSTRAINT "client_reports_attempts" CHECK ("client_reports"."attempts" >= 0 and "client_reports"."pdf_attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "report_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"report_id" uuid NOT NULL,
	"recipient_id" uuid,
	"email" text NOT NULL,
	"name" text,
	"round" smallint DEFAULT 1 NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"state" "delivery_state" DEFAULT 'due' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"claimed_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"provider_id" text,
	"with_pdf" boolean DEFAULT false NOT NULL,
	"failure" text,
	"delivered_at" timestamp with time zone,
	"bounced_at" timestamp with time zone,
	"complained_at" timestamp with time zone,
	"opens" integer DEFAULT 0 NOT NULL,
	"last_opened_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_deliveries_sent" CHECK (("report_deliveries"."state" = 'sent') = ("report_deliveries"."sent_at" is not null)),
	CONSTRAINT "report_deliveries_failed" CHECK (("report_deliveries"."state" = 'failed') = ("report_deliveries"."failure" is not null)),
	CONSTRAINT "report_deliveries_counts" CHECK ("report_deliveries"."round" >= 1 and "report_deliveries"."attempts" >= 0 and "report_deliveries"."opens" >= 0)
);
--> statement-breakpoint
CREATE TABLE "report_recipients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"note" text,
	"time_zone" text NOT NULL,
	"paused" "recipient_pause",
	"paused_at" timestamp with time zone,
	"paused_note" text,
	"told_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"unsubscribe_token" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_recipients_email_format" CHECK ("report_recipients"."email" = lower(btrim("report_recipients"."email")) and char_length("report_recipients"."email") <= 254 and "report_recipients"."email" ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
	CONSTRAINT "report_recipients_lengths" CHECK (coalesce(char_length(btrim("report_recipients"."name")), 1) between 1 and 80 and coalesce(char_length(btrim("report_recipients"."note")), 1) between 1 and 120),
	CONSTRAINT "report_recipients_time_zone" CHECK ("report_recipients"."time_zone" ~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$' and char_length("report_recipients"."time_zone") <= 64),
	CONSTRAINT "report_recipients_paused" CHECK (("report_recipients"."paused" is null) = ("report_recipients"."paused_at" is null)),
	CONSTRAINT "report_recipients_removed" CHECK ("report_recipients"."removed_at" is null or "report_recipients"."paused" is not null),
	CONSTRAINT "report_recipients_unsubscribe" CHECK ("report_recipients"."unsubscribe_token" ~ '^[A-Za-z0-9_-]{43}$')
);
--> statement-breakpoint
CREATE TABLE "report_schedules" (
	"project_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" "report_kind" NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"send_on" "report_send_day" NOT NULL,
	"hold" boolean DEFAULT true NOT NULL,
	"since" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "report_schedules_project_id_kind_pk" PRIMARY KEY("project_id","kind"),
	CONSTRAINT "report_schedules_day" CHECK (("report_schedules"."kind" = 'monthly') = ("report_schedules"."send_on" in ('first_of_month', 'second_working_day')))
);
--> statement-breakpoint
ALTER TABLE "client_links" DROP CONSTRAINT "client_links_token_hash_format";--> statement-breakpoint
ALTER TABLE "client_links" ADD COLUMN "kind" "client_link_kind" NOT NULL;--> statement-breakpoint
ALTER TABLE "client_links" ADD COLUMN "report_id" uuid;--> statement-breakpoint
ALTER TABLE "client_links" ADD COLUMN "token" text NOT NULL;--> statement-breakpoint
ALTER TABLE "client_links" ADD COLUMN "agency_path" text NOT NULL;--> statement-breakpoint
ALTER TABLE "client_links" ADD COLUMN "sections" "view_section"[];--> statement-breakpoint
ALTER TABLE "client_links" ADD COLUMN "passcode_hash" text;--> statement-breakpoint
ALTER TABLE "client_links" ADD COLUMN "has_passcode" boolean GENERATED ALWAYS AS (passcode_hash is not null) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "client_links" ADD COLUMN "passcode_tries" smallint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "client_links" ADD COLUMN "passcode_locked_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "client_links" ADD COLUMN "views" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "client_links" ADD COLUMN "last_viewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspace_branding" ADD COLUMN "sender_name" text;--> statement-breakpoint
ALTER TABLE "workspace_branding" ADD COLUMN "reply_to" text;--> statement-breakpoint
ALTER TABLE "client_reports" ADD CONSTRAINT "client_reports_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_reports" ADD CONSTRAINT "client_reports_released_by_users_id_fk" FOREIGN KEY ("released_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "client_reports" ADD CONSTRAINT "client_reports_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_recipient_id_report_recipients_id_fk" FOREIGN KEY ("recipient_id") REFERENCES "public"."report_recipients"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_report_fk" FOREIGN KEY ("report_id","project_id") REFERENCES "public"."client_reports"("id","project_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_recipients" ADD CONSTRAINT "report_recipients_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_recipients" ADD CONSTRAINT "report_recipients_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "client_reports_draft_key" ON "client_reports" USING btree ("project_id","kind","period_from") WHERE "client_reports"."state" in ('preparing', 'held', 'failed');--> statement-breakpoint
CREATE UNIQUE INDEX "client_reports_scheduled_key" ON "client_reports" USING btree ("project_id","kind","period_from") WHERE "client_reports"."trigger" = 'schedule';--> statement-breakpoint
CREATE INDEX "client_reports_project_idx" ON "client_reports" USING btree ("project_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "client_reports_workspace_idx" ON "client_reports" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "client_reports_waiting_idx" ON "client_reports" USING btree ("created_at") WHERE "client_reports"."state" = 'preparing' or "client_reports"."pdf_state" = 'pending';--> statement-breakpoint
CREATE INDEX "client_reports_requested_by_idx" ON "client_reports" USING btree ("requested_by");--> statement-breakpoint
CREATE INDEX "client_reports_released_by_idx" ON "client_reports" USING btree ("released_by");--> statement-breakpoint
CREATE UNIQUE INDEX "report_deliveries_address_key" ON "report_deliveries" USING btree ("report_id","email","round");--> statement-breakpoint
CREATE UNIQUE INDEX "report_deliveries_provider_id_key" ON "report_deliveries" USING btree ("provider_id") WHERE "report_deliveries"."provider_id" is not null;--> statement-breakpoint
CREATE INDEX "report_deliveries_due_idx" ON "report_deliveries" USING btree ("due_at") WHERE "report_deliveries"."state" = 'due';--> statement-breakpoint
CREATE INDEX "report_deliveries_project_idx" ON "report_deliveries" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "report_deliveries_workspace_idx" ON "report_deliveries" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "report_deliveries_recipient_id_idx" ON "report_deliveries" USING btree ("recipient_id");--> statement-breakpoint
CREATE UNIQUE INDEX "report_recipients_email_key" ON "report_recipients" USING btree ("project_id","email");--> statement-breakpoint
CREATE UNIQUE INDEX "report_recipients_unsubscribe_key" ON "report_recipients" USING btree ("unsubscribe_token");--> statement-breakpoint
CREATE INDEX "report_recipients_address_idx" ON "report_recipients" USING btree ("workspace_id","email");--> statement-breakpoint
CREATE INDEX "report_recipients_created_by_idx" ON "report_recipients" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "report_schedules_workspace_idx" ON "report_schedules" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "report_schedules_updated_by_idx" ON "report_schedules" USING btree ("updated_by");--> statement-breakpoint
ALTER TABLE "client_links" ADD CONSTRAINT "client_links_report_fk" FOREIGN KEY ("report_id","project_id") REFERENCES "public"."client_reports"("id","project_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "client_links_report_id_key" ON "client_links" USING btree ("report_id") WHERE "client_links"."report_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "client_links_one_view_key" ON "client_links" USING btree ("project_id") WHERE "client_links"."kind" = 'view' and "client_links"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "client_links_created_by_idx" ON "client_links" USING btree ("created_by");--> statement-breakpoint
ALTER TABLE "client_links" ADD CONSTRAINT "client_links_token_format" CHECK ("client_links"."token" ~ '^[A-Za-z0-9_-]{43}$' and "client_links"."token_hash" ~ '^[0-9a-f]{64}$');--> statement-breakpoint
ALTER TABLE "client_links" ADD CONSTRAINT "client_links_agency_path" CHECK (char_length("client_links"."agency_path") <= 40 and "client_links"."agency_path" ~ '^[a-z0-9]+(-[a-z0-9]+)*$');--> statement-breakpoint
ALTER TABLE "client_links" ADD CONSTRAINT "client_links_opens" CHECK (("client_links"."kind" = 'report') = ("client_links"."report_id" is not null) and ("client_links"."kind" = 'view') = ("client_links"."sections" is not null));--> statement-breakpoint
ALTER TABLE "client_links" ADD CONSTRAINT "client_links_sections" CHECK ("client_links"."sections" is null or cardinality("client_links"."sections") >= 1);--> statement-breakpoint
ALTER TABLE "client_links" ADD CONSTRAINT "client_links_passcode" CHECK ("client_links"."passcode_hash" is null or "client_links"."kind" = 'view');--> statement-breakpoint
ALTER TABLE "client_links" ADD CONSTRAINT "client_links_counts" CHECK ("client_links"."views" >= 0 and "client_links"."passcode_tries" >= 0);--> statement-breakpoint
ALTER TABLE "workspace_branding" ADD CONSTRAINT "workspace_branding_sender_name" CHECK ("workspace_branding"."sender_name" is null or (char_length("workspace_branding"."sender_name") between 1 and 80 and "workspace_branding"."sender_name" !~ '[<>"@[:cntrl:]]'));--> statement-breakpoint
ALTER TABLE "workspace_branding" ADD CONSTRAINT "workspace_branding_reply_to" CHECK ("workspace_branding"."reply_to" is null or (char_length("workspace_branding"."reply_to") <= 254 and "workspace_branding"."reply_to" ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'));