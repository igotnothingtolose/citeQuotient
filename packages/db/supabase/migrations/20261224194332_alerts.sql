CREATE TYPE "public"."alert_cadence" AS ENUM('weekly', 'daily');--> statement-breakpoint
CREATE TYPE "public"."alert_channel" AS ENUM('email', 'slack');--> statement-breakpoint
CREATE TYPE "public"."alert_closing" AS ENUM('rival_added', 'alias_added', 'name_ignored', 'facts_updated', 'rule_off', 'recovered', 'new_level', 'not_seen', 'not_comparable', 'note');--> statement-breakpoint
CREATE TYPE "public"."alert_notice_state" AS ENUM('due', 'sent', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."alert_rule" AS ENUM('sov_drop', 'new_rival', 'wrong_fact', 'engine_changed');--> statement-breakpoint
CREATE TYPE "public"."alert_telling" AS ENUM('new', 'worse', 'still');--> statement-breakpoint
CREATE TABLE "alert_checks" (
	"project_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"cadence" "alert_cadence" NOT NULL,
	"checked_on" date NOT NULL,
	"judged_at" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" jsonb NOT NULL,
	CONSTRAINT "alert_checks_project_id_cadence_checked_on_pk" PRIMARY KEY("project_id","cadence","checked_on"),
	CONSTRAINT "alert_checks_outcome" CHECK (jsonb_typeof("alert_checks"."outcome") = 'object')
);
--> statement-breakpoint
CREATE TABLE "alert_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"alert_id" uuid NOT NULL,
	"told_on" date NOT NULL,
	"told" "alert_telling" NOT NULL,
	"channel" "alert_channel" NOT NULL,
	"user_id" uuid,
	"slack_channel_id" text,
	"slack_channel_name" text,
	"slack_failure" text,
	"due_at" timestamp with time zone NOT NULL,
	"state" "alert_notice_state" DEFAULT 'due' NOT NULL,
	"message_id" uuid,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"claimed_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"provider_id" text,
	"failure" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alert_notices_place" CHECK (("alert_notices"."channel" = 'email') = ("alert_notices"."user_id" is not null) and ("alert_notices"."channel" = 'slack') = ("alert_notices"."slack_channel_id" is not null) and ("alert_notices"."slack_channel_id" is null) = ("alert_notices"."slack_channel_name" is null)),
	CONSTRAINT "alert_notices_sent" CHECK (("alert_notices"."state" = 'sent') = ("alert_notices"."sent_at" is not null)),
	CONSTRAINT "alert_notices_failed" CHECK (("alert_notices"."state" = 'failed') = ("alert_notices"."failure" is not null)),
	CONSTRAINT "alert_notices_attempts" CHECK ("alert_notices"."attempts" >= 0)
);
--> statement-breakpoint
CREATE TABLE "alert_recipients" (
	"project_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alert_recipients_project_id_user_id_pk" PRIMARY KEY("project_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "alert_settings" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"sov_drop" boolean DEFAULT true NOT NULL,
	"new_rival" boolean DEFAULT true NOT NULL,
	"wrong_fact" boolean DEFAULT true NOT NULL,
	"quiet_from" smallint DEFAULT 21,
	"slack_channel_id" text,
	"slack_channel_name" text,
	"slack_failure" text,
	"slack_failed_at" timestamp with time zone,
	"muted_until" timestamp with time zone,
	"muted_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "alert_settings_quiet_from" CHECK ("alert_settings"."quiet_from" between 18 and 23),
	CONSTRAINT "alert_settings_slack_channel" CHECK (("alert_settings"."slack_channel_id" is null) = ("alert_settings"."slack_channel_name" is null) and "alert_settings"."slack_channel_id" ~ '^[A-Z0-9]{2,32}$' and char_length("alert_settings"."slack_channel_name") between 1 and 80),
	CONSTRAINT "alert_settings_slack_failure" CHECK (("alert_settings"."slack_failure" is null) = ("alert_settings"."slack_failed_at" is null) and ("alert_settings"."slack_failure" is null or "alert_settings"."slack_channel_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "alerts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid,
	"rule" "alert_rule" NOT NULL,
	"key" text NOT NULL,
	"facts" jsonb NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen_on" date NOT NULL,
	"told_on" date,
	"told_facts" jsonb,
	"quiet_checks" smallint DEFAULT 0 NOT NULL,
	"closed_at" timestamp with time zone,
	"closing" "alert_closing",
	"closed_by" uuid,
	CONSTRAINT "alerts_id_workspace_id_key" UNIQUE("id","workspace_id"),
	CONSTRAINT "alerts_key_length" CHECK (char_length("alerts"."key") between 1 and 200),
	CONSTRAINT "alerts_facts" CHECK (jsonb_typeof("alerts"."facts") = 'object' and coalesce(jsonb_typeof("alerts"."told_facts"), 'object') = 'object'),
	CONSTRAINT "alerts_told" CHECK (("alerts"."told_on" is null) = ("alerts"."told_facts" is null)),
	CONSTRAINT "alerts_closed" CHECK (("alerts"."closed_at" is null) = ("alerts"."closing" is null)),
	CONSTRAINT "alerts_engine_note" CHECK (("alerts"."rule" = 'engine_changed') = ("alerts"."project_id" is null) and ("alerts"."project_id" is not null or "alerts"."closed_at" is not null)),
	CONSTRAINT "alerts_quiet_checks" CHECK ("alerts"."quiet_checks" >= 0)
);
--> statement-breakpoint
CREATE TABLE "slack_connections" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"team_id" text NOT NULL,
	"team_name" text NOT NULL,
	"bot_user_id" text NOT NULL,
	"token_box" text,
	"connected_by" uuid,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"lost_at" timestamp with time zone,
	"lost_reason" text,
	"told_at" timestamp with time zone,
	CONSTRAINT "slack_connections_names" CHECK ("slack_connections"."team_id" ~ '^[A-Z0-9]{2,32}$' and "slack_connections"."bot_user_id" ~ '^[A-Z0-9]{2,32}$' and char_length(btrim("slack_connections"."team_name")) between 1 and 255),
	CONSTRAINT "slack_connections_token_box" CHECK (char_length("slack_connections"."token_box") between 20 and 2000),
	CONSTRAINT "slack_connections_lost" CHECK (("slack_connections"."lost_at" is null) = ("slack_connections"."token_box" is not null) and ("slack_connections"."lost_at" is null) = ("slack_connections"."lost_reason" is null) and ("slack_connections"."told_at" is null or "slack_connections"."lost_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "members" ADD COLUMN "time_zone" text;--> statement-breakpoint
ALTER TABLE "alert_checks" ADD CONSTRAINT "alert_checks_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_notices" ADD CONSTRAINT "alert_notices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_notices" ADD CONSTRAINT "alert_notices_alert_fk" FOREIGN KEY ("alert_id","workspace_id") REFERENCES "public"."alerts"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_recipients" ADD CONSTRAINT "alert_recipients_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_recipients" ADD CONSTRAINT "alert_recipients_member_fk" FOREIGN KEY ("workspace_id","user_id") REFERENCES "public"."members"("workspace_id","user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_settings" ADD CONSTRAINT "alert_settings_muted_by_users_id_fk" FOREIGN KEY ("muted_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alert_settings" ADD CONSTRAINT "alert_settings_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "alerts" ADD CONSTRAINT "alerts_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_connections" ADD CONSTRAINT "slack_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "slack_connections" ADD CONSTRAINT "slack_connections_connected_by_users_id_fk" FOREIGN KEY ("connected_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "alert_checks_workspace_idx" ON "alert_checks" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "alert_notices_email_due_key" ON "alert_notices" USING btree ("alert_id","user_id") WHERE "alert_notices"."state" = 'due' and "alert_notices"."channel" = 'email';--> statement-breakpoint
CREATE UNIQUE INDEX "alert_notices_slack_due_key" ON "alert_notices" USING btree ("alert_id","slack_channel_id") WHERE "alert_notices"."state" = 'due' and "alert_notices"."channel" = 'slack';--> statement-breakpoint
CREATE INDEX "alert_notices_due_idx" ON "alert_notices" USING btree ("due_at") WHERE "alert_notices"."state" = 'due';--> statement-breakpoint
CREATE INDEX "alert_notices_alert_idx" ON "alert_notices" USING btree ("alert_id","told_on");--> statement-breakpoint
CREATE INDEX "alert_notices_message_idx" ON "alert_notices" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "alert_notices_workspace_idx" ON "alert_notices" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "alert_notices_user_id_idx" ON "alert_notices" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "alert_recipients_member_idx" ON "alert_recipients" USING btree ("workspace_id","user_id");--> statement-breakpoint
CREATE INDEX "alert_settings_workspace_idx" ON "alert_settings" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "alert_settings_muted_by_idx" ON "alert_settings" USING btree ("muted_by");--> statement-breakpoint
CREATE UNIQUE INDEX "alerts_open_key" ON "alerts" USING btree ("project_id","key") WHERE "alerts"."closed_at" is null;--> statement-breakpoint
CREATE INDEX "alerts_key_idx" ON "alerts" USING btree ("workspace_id","key","seen_on");--> statement-breakpoint
CREATE INDEX "alerts_project_idx" ON "alerts" USING btree ("project_id","opened_at");--> statement-breakpoint
CREATE INDEX "alerts_workspace_idx" ON "alerts" USING btree ("workspace_id","opened_at");--> statement-breakpoint
CREATE INDEX "alerts_closed_by_idx" ON "alerts" USING btree ("closed_by");--> statement-breakpoint
CREATE INDEX "slack_connections_team_idx" ON "slack_connections" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "slack_connections_connected_by_idx" ON "slack_connections" USING btree ("connected_by");--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_time_zone" CHECK ("members"."time_zone" ~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$' and char_length("members"."time_zone") <= 64);