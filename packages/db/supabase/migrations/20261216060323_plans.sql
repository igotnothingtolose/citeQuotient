CREATE TYPE "public"."plan_audience" AS ENUM('agency', 'brand', 'any');--> statement-breakpoint
CREATE TYPE "public"."plan_kind" AS ENUM('free', 'paid', 'custom', 'trial', 'pilot');--> statement-breakpoint
CREATE TABLE "plans" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"kind" "plan_kind" NOT NULL,
	"audience" "plan_audience" NOT NULL,
	"sort" smallint NOT NULL,
	"is_public" boolean DEFAULT false NOT NULL,
	"self_serve" boolean DEFAULT false NOT NULL,
	"price_inr_minor" bigint,
	"price_usd_minor" bigint,
	"price_gbp_minor" bigint,
	"projects_limit" integer,
	"prompts_limit" integer,
	"daily_prompts_limit" integer,
	"audits_limit" integer,
	"tracking" boolean NOT NULL,
	"white_label" boolean NOT NULL,
	"days" smallint,
	"blurb" text NOT NULL,
	"features" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plans_id_format" CHECK ("plans"."id" ~ '^[a-z][a-z0-9_]{1,31}$'),
	CONSTRAINT "plans_name_length" CHECK (char_length(btrim("plans"."name")) between 1 and 60),
	CONSTRAINT "plans_prices_not_negative" CHECK (coalesce("plans"."price_inr_minor", 0) >= 0 and coalesce("plans"."price_usd_minor", 0) >= 0 and coalesce("plans"."price_gbp_minor", 0) >= 0),
	CONSTRAINT "plans_limits_not_negative" CHECK (coalesce("plans"."projects_limit", 0) >= 0 and coalesce("plans"."prompts_limit", 0) >= 0 and coalesce("plans"."daily_prompts_limit", 0) >= 0 and coalesce("plans"."audits_limit", 0) >= 0),
	CONSTRAINT "plans_days_for_timed_plans" CHECK (("plans"."days" is not null) = ("plans"."kind" in ('trial', 'pilot')) and coalesce("plans"."days", 1) > 0)
);
--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "plan_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "plan_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workspaces" ADD COLUMN "custom_limits" jsonb;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workspaces_plan_id_idx" ON "workspaces" USING btree ("plan_id");--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_plan_dates" CHECK (("workspaces"."plan_id" is not null or ("workspaces"."plan_started_at" is null and "workspaces"."plan_ends_at" is null)) and ("workspaces"."plan_ends_at" is null or "workspaces"."plan_started_at" is not null));--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_custom_limits_object" CHECK ("workspaces"."custom_limits" is null or jsonb_typeof("workspaces"."custom_limits") = 'object');