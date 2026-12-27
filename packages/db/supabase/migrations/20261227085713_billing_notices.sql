CREATE TYPE "public"."billing_notice_kind" AS ENUM('founding', 'renewal', 'reminder', 'overdue', 'paused', 'ended', 'closing');--> statement-breakpoint
CREATE TYPE "public"."billing_notice_state" AS ENUM('due', 'sent', 'failed');--> statement-breakpoint
CREATE TABLE "billing_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" "billing_notice_kind" NOT NULL,
	"about" text NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"state" "billing_notice_state" DEFAULT 'due' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"claimed_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"failure" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_notices_about" CHECK (char_length("billing_notices"."about") between 1 and 60),
	CONSTRAINT "billing_notices_sent" CHECK (("billing_notices"."state" = 'sent') = ("billing_notices"."sent_at" is not null)),
	CONSTRAINT "billing_notices_failed" CHECK (("billing_notices"."state" = 'failed') = ("billing_notices"."failure" is not null)),
	CONSTRAINT "billing_notices_failure" CHECK (char_length("billing_notices"."failure") between 1 and 300)
);
--> statement-breakpoint
ALTER TABLE "billing_notices" ADD CONSTRAINT "billing_notices_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_notices_occasion_key" ON "billing_notices" USING btree ("workspace_id","kind","about");--> statement-breakpoint
CREATE INDEX "billing_notices_due_idx" ON "billing_notices" USING btree ("due_at") WHERE "billing_notices"."state" = 'due';