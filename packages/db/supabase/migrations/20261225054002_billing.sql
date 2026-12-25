CREATE TYPE "public"."billing_collection" AS ENUM('auto', 'link');--> statement-breakpoint
CREATE TYPE "public"."billing_currency" AS ENUM('INR', 'USD', 'GBP');--> statement-breakpoint
CREATE TYPE "public"."billing_interval" AS ENUM('month', 'year');--> statement-breakpoint
CREATE TYPE "public"."billing_provider" AS ENUM('razorpay', 'razorpay_international');--> statement-breakpoint
CREATE TYPE "public"."subscription_status" AS ENUM('trialing', 'active', 'past_due', 'paused', 'cancelled');--> statement-breakpoint
CREATE TABLE "plan_prices" (
	"plan_id" text NOT NULL,
	"currency" "billing_currency" NOT NULL,
	"interval" "billing_interval" NOT NULL,
	"founding" boolean NOT NULL,
	"amount_minor" bigint NOT NULL,
	CONSTRAINT "plan_prices_plan_id_currency_interval_founding_pk" PRIMARY KEY("plan_id","currency","interval","founding"),
	CONSTRAINT "plan_prices_not_the_list_price" CHECK ("plan_prices"."interval" = 'year' or "plan_prices"."founding"),
	CONSTRAINT "plan_prices_positive" CHECK ("plan_prices"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"plan_id" text NOT NULL,
	"status" "subscription_status" NOT NULL,
	"currency" "billing_currency" NOT NULL,
	"interval" "billing_interval",
	"price_minor" bigint,
	"founding" boolean DEFAULT false NOT NULL,
	"founding_until" date,
	"started_at" timestamp with time zone NOT NULL,
	"period_start" timestamp with time zone,
	"period_end" timestamp with time zone,
	"anchor_day" smallint,
	"paid_until" timestamp with time zone,
	"collection" "billing_collection",
	"provider" "billing_provider",
	"provider_customer_id" text,
	"provider_subscription_id" text,
	"method_label" text,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"cancel_reason" text,
	"next_plan_id" text,
	"next_interval" "billing_interval",
	"next_founding" boolean,
	"past_due_since" timestamp with time zone,
	"paused_at" timestamp with time zone,
	"closes_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_billed" CHECK ("subscriptions"."price_minor" is null or ("subscriptions"."price_minor" > 0 and num_nulls("subscriptions"."interval", "subscriptions"."period_start", "subscriptions"."period_end", "subscriptions"."anchor_day", "subscriptions"."paid_until", "subscriptions"."collection", "subscriptions"."provider") = 0)),
	CONSTRAINT "subscriptions_not_billed" CHECK ("subscriptions"."price_minor" is not null or ("subscriptions"."status" in ('trialing', 'active') and num_nonnulls("subscriptions"."interval", "subscriptions"."anchor_day", "subscriptions"."paid_until", "subscriptions"."collection", "subscriptions"."provider", "subscriptions"."provider_subscription_id", "subscriptions"."next_plan_id", "subscriptions"."past_due_since", "subscriptions"."paused_at", "subscriptions"."closes_at") = 0 and not "subscriptions"."founding" and not "subscriptions"."cancel_at_period_end")),
	CONSTRAINT "subscriptions_trial_has_an_end" CHECK ("subscriptions"."status" <> 'trialing' or "subscriptions"."period_end" is not null),
	CONSTRAINT "subscriptions_period" CHECK ("subscriptions"."price_minor" is null or "subscriptions"."period_end" > "subscriptions"."period_start"),
	CONSTRAINT "subscriptions_anchor_day" CHECK ("subscriptions"."anchor_day" between 1 and 31),
	CONSTRAINT "subscriptions_founding_until" CHECK ("subscriptions"."founding" = ("subscriptions"."founding_until" is not null)),
	CONSTRAINT "subscriptions_next" CHECK (num_nonnulls("subscriptions"."next_plan_id", "subscriptions"."next_interval", "subscriptions"."next_founding") in (0, 3)),
	CONSTRAINT "subscriptions_past_due" CHECK ("subscriptions"."status" <> 'past_due' or "subscriptions"."past_due_since" is not null),
	CONSTRAINT "subscriptions_paused" CHECK ("subscriptions"."status" <> 'paused' or "subscriptions"."paused_at" is not null),
	CONSTRAINT "subscriptions_closing" CHECK (("subscriptions"."closes_at" is not null) = ("subscriptions"."status" in ('paused', 'cancelled'))),
	CONSTRAINT "subscriptions_cancelled" CHECK ("subscriptions"."status" <> 'cancelled' or "subscriptions"."cancel_at_period_end"),
	CONSTRAINT "subscriptions_cancel_reason" CHECK (char_length("subscriptions"."cancel_reason") between 1 and 500),
	CONSTRAINT "subscriptions_method_label" CHECK (char_length("subscriptions"."method_label") between 1 and 80)
);
--> statement-breakpoint
ALTER TABLE "plan_prices" ADD CONSTRAINT "plan_prices_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_next_plan_id_plans_id_fk" FOREIGN KEY ("next_plan_id") REFERENCES "public"."plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_provider_subscription_key" ON "subscriptions" USING btree ("provider_subscription_id");--> statement-breakpoint
CREATE INDEX "subscriptions_plan_id_idx" ON "subscriptions" USING btree ("plan_id");--> statement-breakpoint
CREATE INDEX "subscriptions_next_plan_id_idx" ON "subscriptions" USING btree ("next_plan_id");--> statement-breakpoint
CREATE INDEX "subscriptions_period_end_idx" ON "subscriptions" USING btree ("period_end") WHERE "subscriptions"."price_minor" is not null;--> statement-breakpoint
CREATE INDEX "subscriptions_closes_at_idx" ON "subscriptions" USING btree ("closes_at") WHERE "subscriptions"."closes_at" is not null;