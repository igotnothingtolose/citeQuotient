CREATE TYPE "public"."screenshot_state" AS ENUM('pending', 'running', 'done', 'failed');--> statement-breakpoint
ALTER TYPE "public"."usage_kind" ADD VALUE 'screenshot';--> statement-breakpoint
CREATE TABLE "screenshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"link_id" uuid NOT NULL,
	"state" "screenshot_state" DEFAULT 'pending' NOT NULL,
	"requested_by" uuid DEFAULT auth.uid(),
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"image_key" text,
	"image_type" text,
	"image_bytes" integer,
	"failure" text,
	CONSTRAINT "screenshots_image" CHECK (("screenshots"."state" = 'done') = ("screenshots"."image_key" is not null)),
	CONSTRAINT "screenshots_image_shape" CHECK ("screenshots"."image_key" is null or ("screenshots"."image_type" in ('image/png', 'image/jpeg', 'image/webp') and "screenshots"."image_bytes" > 0)),
	CONSTRAINT "screenshots_failure" CHECK (("screenshots"."state" = 'failed') = ("screenshots"."failure" is not null)),
	CONSTRAINT "screenshots_attempts" CHECK ("screenshots"."attempts" >= 0),
	CONSTRAINT "screenshots_cost_not_negative" CHECK ("screenshots"."cost_micros" >= 0)
);
--> statement-breakpoint
ALTER TABLE "screenshots" ADD CONSTRAINT "screenshots_link_id_answer_links_id_fk" FOREIGN KEY ("link_id") REFERENCES "public"."answer_links"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "screenshots" ADD CONSTRAINT "screenshots_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "screenshots" ADD CONSTRAINT "screenshots_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "screenshots_live_link_key" ON "screenshots" USING btree ("link_id") WHERE "screenshots"."state" <> 'failed';--> statement-breakpoint
CREATE INDEX "screenshots_workspace_idx" ON "screenshots" USING btree ("workspace_id","requested_at");--> statement-breakpoint
CREATE INDEX "screenshots_waiting_idx" ON "screenshots" USING btree ("requested_at") WHERE "screenshots"."state" in ('pending', 'running');