CREATE TYPE "public"."setup_request_kind" AS ENUM('domain', 'rival');--> statement-breakpoint
CREATE TYPE "public"."setup_request_state" AS ENUM('pending', 'running', 'done', 'failed');--> statement-breakpoint
CREATE TABLE "setup_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" "setup_request_kind" NOT NULL,
	"input" text NOT NULL,
	"state" "setup_request_state" DEFAULT 'pending' NOT NULL,
	"result" jsonb,
	"requested_by" uuid DEFAULT auth.uid() NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	CONSTRAINT "setup_requests_input_length" CHECK (char_length("setup_requests"."input") between 1 and 500),
	CONSTRAINT "setup_requests_result" CHECK (("setup_requests"."state" = 'done') = ("setup_requests"."result" is not null)),
	CONSTRAINT "setup_requests_attempts" CHECK ("setup_requests"."attempts" >= 0)
);
--> statement-breakpoint
ALTER TABLE "setup_requests" ADD CONSTRAINT "setup_requests_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "setup_requests" ADD CONSTRAINT "setup_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "auth"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "setup_requests_workspace_idx" ON "setup_requests" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "setup_requests_requested_by_idx" ON "setup_requests" USING btree ("requested_by","created_at");--> statement-breakpoint
CREATE INDEX "setup_requests_waiting_idx" ON "setup_requests" USING btree ("created_at") WHERE "setup_requests"."state" in ('pending', 'running');