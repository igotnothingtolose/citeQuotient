CREATE TYPE "public"."checkout_kind" AS ENUM('subscribe', 'upgrade', 'renewal', 'method');--> statement-breakpoint
CREATE TYPE "public"."checkout_problem" AS ENUM('provider', 'changed', 'waits', 'by_link');--> statement-breakpoint
CREATE TYPE "public"."checkout_state" AS ENUM('requested', 'open', 'done', 'expired', 'cancelled', 'failed');--> statement-breakpoint
CREATE TYPE "public"."gstin_status" AS ENUM('unchecked', 'active', 'inactive');--> statement-breakpoint
CREATE TYPE "public"."mandate_life" AS ENUM('live', 'ending', 'ended');--> statement-breakpoint
CREATE TYPE "public"."tax_treatment" AS ENUM('cgst_sgst', 'igst', 'export_lut');--> statement-breakpoint
CREATE TABLE "billing_details" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"legal_name" text NOT NULL,
	"address" text NOT NULL,
	"state" text,
	"gstin" text,
	"gstin_status" "gstin_status",
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_details_legal_name" CHECK (char_length(btrim("billing_details"."legal_name")) between 1 and 200),
	CONSTRAINT "billing_details_address" CHECK (char_length(btrim("billing_details"."address")) between 1 and 500),
	CONSTRAINT "billing_details_state" CHECK ("billing_details"."state" ~ '^[0-9]{2}$'),
	CONSTRAINT "billing_details_gstin" CHECK ("billing_details"."gstin" is null or ("billing_details"."state" is not null and "billing_details"."gstin" ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' and left("billing_details"."gstin", 2) = "billing_details"."state")),
	CONSTRAINT "billing_details_gstin_status" CHECK (("billing_details"."gstin" is null) = ("billing_details"."gstin_status" is null))
);
--> statement-breakpoint
CREATE TABLE "checkouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" "checkout_kind" NOT NULL,
	"plan_id" text NOT NULL,
	"interval" "billing_interval" NOT NULL,
	"founding" boolean NOT NULL,
	"currency" "billing_currency" NOT NULL,
	"requested_by" uuid,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"state" "checkout_state" DEFAULT 'requested' NOT NULL,
	"problem" "checkout_problem",
	"price_minor" bigint,
	"collection" "billing_collection",
	"net_minor" bigint,
	"tax_minor" bigint,
	"total_minor" bigint,
	"renews_minor" bigint,
	"period_start" timestamp with time zone,
	"period_end" timestamp with time zone,
	"anchor_day" smallint,
	"description" text,
	"provider" "billing_provider",
	"mandate_id" text,
	"link_id" text,
	"url" text,
	"expires_at" timestamp with time zone,
	"opened_at" timestamp with time zone,
	"settled_at" timestamp with time zone,
	"mandate_state" "mandate_life",
	"claimed_at" timestamp with time zone,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"checked_at" timestamp with time zone,
	"error" text,
	CONSTRAINT "checkouts_open" CHECK ("checkouts"."state" not in ('open', 'done') or (num_nulls("checkouts"."price_minor", "checkouts"."collection", "checkouts"."period_start", "checkouts"."period_end", "checkouts"."anchor_day", "checkouts"."description", "checkouts"."provider") = 0)),
	CONSTRAINT "checkouts_page" CHECK ("checkouts"."state" <> 'open' or (num_nonnulls("checkouts"."mandate_id", "checkouts"."link_id") = 1 and num_nulls("checkouts"."url", "checkouts"."expires_at", "checkouts"."opened_at") = 0)),
	CONSTRAINT "checkouts_one_way" CHECK (num_nonnulls("checkouts"."mandate_id", "checkouts"."link_id") <= 1),
	CONSTRAINT "checkouts_url" CHECK ("checkouts"."url" ~ '^https://' and char_length("checkouts"."url") <= 2000),
	CONSTRAINT "checkouts_charge" CHECK (num_nonnulls("checkouts"."net_minor", "checkouts"."tax_minor", "checkouts"."total_minor") in (0, 3) and ("checkouts"."net_minor" is null or ("checkouts"."net_minor" > 0 and "checkouts"."tax_minor" >= 0 and "checkouts"."total_minor" = "checkouts"."net_minor" + "checkouts"."tax_minor"))),
	CONSTRAINT "checkouts_settled" CHECK (("checkouts"."state" in ('requested', 'open')) = ("checkouts"."settled_at" is null)),
	CONSTRAINT "checkouts_problem" CHECK (("checkouts"."state" = 'failed') = ("checkouts"."problem" is not null)),
	CONSTRAINT "checkouts_mandate_state" CHECK ("checkouts"."mandate_state" is null or "checkouts"."mandate_id" is not null),
	CONSTRAINT "checkouts_description" CHECK (char_length("checkouts"."description") between 1 and 500),
	CONSTRAINT "checkouts_error" CHECK (char_length("checkouts"."error") <= 300)
);
--> statement-breakpoint
CREATE TABLE "founding_places" (
	"place" smallint PRIMARY KEY NOT NULL,
	"workspace_id" uuid,
	"held_until" timestamp with time zone,
	"taken_at" timestamp with time zone,
	"locked_until" date,
	CONSTRAINT "founding_places_count" CHECK ("founding_places"."place" between 1 and 25),
	CONSTRAINT "founding_places_taken" CHECK (("founding_places"."taken_at" is null) = ("founding_places"."locked_until" is null) and ("founding_places"."taken_at" is null or "founding_places"."held_until" is null))
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"checkout_id" uuid,
	"applied" boolean DEFAULT true NOT NULL,
	"kind" "checkout_kind" NOT NULL,
	"plan_id" text NOT NULL,
	"interval" "billing_interval" NOT NULL,
	"founding" boolean NOT NULL,
	"description" text NOT NULL,
	"period_start" timestamp with time zone NOT NULL,
	"period_end" timestamp with time zone NOT NULL,
	"currency" "billing_currency" NOT NULL,
	"tax_treatment" "tax_treatment" NOT NULL,
	"net_minor" bigint NOT NULL,
	"cgst_minor" bigint NOT NULL,
	"sgst_minor" bigint NOT NULL,
	"igst_minor" bigint NOT NULL,
	"total_minor" bigint NOT NULL,
	"provider" "billing_provider" NOT NULL,
	"provider_payment_id" text NOT NULL,
	"method_label" text NOT NULL,
	"fee_currency" "billing_currency",
	"fee_minor" bigint,
	"fee_tax_minor" bigint,
	"refunded_minor" bigint DEFAULT 0 NOT NULL,
	"paid_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_total" CHECK ("payments"."net_minor" > 0 and "payments"."total_minor" = "payments"."net_minor" + "payments"."cgst_minor" + "payments"."sgst_minor" + "payments"."igst_minor"),
	CONSTRAINT "payments_tax" CHECK (case "payments"."tax_treatment" when 'cgst_sgst' then "payments"."igst_minor" = 0 and "payments"."cgst_minor" = "payments"."sgst_minor" and "payments"."cgst_minor" >= 0 when 'igst' then "payments"."cgst_minor" = 0 and "payments"."sgst_minor" = 0 and "payments"."igst_minor" >= 0 else "payments"."cgst_minor" = 0 and "payments"."sgst_minor" = 0 and "payments"."igst_minor" = 0 end),
	CONSTRAINT "payments_refunded" CHECK ("payments"."refunded_minor" between 0 and "payments"."total_minor"),
	CONSTRAINT "payments_fee" CHECK (num_nonnulls("payments"."fee_currency", "payments"."fee_minor", "payments"."fee_tax_minor") in (0, 3)),
	CONSTRAINT "payments_words" CHECK (char_length("payments"."description") between 1 and 500 and char_length("payments"."method_label") between 1 and 80)
);
--> statement-breakpoint
CREATE TABLE "provider_prices" (
	"plan_id" text NOT NULL,
	"currency" "billing_currency" NOT NULL,
	"interval" "billing_interval" NOT NULL,
	"amount_minor" bigint NOT NULL,
	"provider_price_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_prices_plan_id_currency_interval_amount_minor_pk" PRIMARY KEY("plan_id","currency","interval","amount_minor")
);
--> statement-breakpoint
CREATE TABLE "seller_details" (
	"only_one" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"legal_name" text NOT NULL,
	"address" text NOT NULL,
	"state" text NOT NULL,
	"gstin" text NOT NULL,
	"sac" text NOT NULL,
	"email" text NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "seller_details_only_one" CHECK ("seller_details"."only_one"),
	CONSTRAINT "seller_details_legal_name" CHECK (char_length(btrim("seller_details"."legal_name")) between 1 and 200),
	CONSTRAINT "seller_details_address" CHECK (char_length(btrim("seller_details"."address")) between 1 and 500),
	CONSTRAINT "seller_details_gstin" CHECK ("seller_details"."gstin" ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' and left("seller_details"."gstin", 2) = "seller_details"."state"),
	CONSTRAINT "seller_details_sac" CHECK ("seller_details"."sac" ~ '^[0-9]{4,8}$'),
	CONSTRAINT "seller_details_email" CHECK ("seller_details"."email" ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')
);
--> statement-breakpoint
CREATE TABLE "seller_luts" (
	"financial_year" text PRIMARY KEY NOT NULL,
	"arn" text NOT NULL,
	"saved_by" uuid,
	"saved_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "seller_luts_financial_year" CHECK ("seller_luts"."financial_year" ~ '^20[0-9]{2}-[0-9]{2}$'),
	CONSTRAINT "seller_luts_arn" CHECK ("seller_luts"."arn" ~ '^[A-Z0-9]{15}$')
);
--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"id" text PRIMARY KEY NOT NULL,
	"type" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"mandate_id" text,
	"link_id" text,
	"payment_id" text,
	"refund_id" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"handled_at" timestamp with time zone,
	CONSTRAINT "webhook_events_names" CHECK (char_length("webhook_events"."id") between 1 and 100 and char_length("webhook_events"."type") between 1 and 60)
);
--> statement-breakpoint
ALTER TABLE "subscriptions" DROP CONSTRAINT "subscriptions_next";--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "next_price_minor" bigint;--> statement-breakpoint
ALTER TABLE "billing_details" ADD CONSTRAINT "billing_details_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_details" ADD CONSTRAINT "billing_details_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "founding_places" ADD CONSTRAINT "founding_places_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_prices" ADD CONSTRAINT "provider_prices_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_details" ADD CONSTRAINT "seller_details_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seller_luts" ADD CONSTRAINT "seller_luts_saved_by_users_id_fk" FOREIGN KEY ("saved_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "billing_details_updated_by_idx" ON "billing_details" USING btree ("updated_by");--> statement-breakpoint
CREATE INDEX "checkouts_workspace_idx" ON "checkouts" USING btree ("workspace_id","requested_at");--> statement-breakpoint
CREATE INDEX "checkouts_plan_id_idx" ON "checkouts" USING btree ("plan_id");--> statement-breakpoint
CREATE INDEX "checkouts_requested_by_idx" ON "checkouts" USING btree ("requested_by");--> statement-breakpoint
CREATE UNIQUE INDEX "checkouts_one_requested" ON "checkouts" USING btree ("workspace_id") WHERE "checkouts"."state" = 'requested';--> statement-breakpoint
CREATE UNIQUE INDEX "checkouts_one_open" ON "checkouts" USING btree ("workspace_id") WHERE "checkouts"."state" = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "checkouts_mandate_key" ON "checkouts" USING btree ("mandate_id");--> statement-breakpoint
CREATE UNIQUE INDEX "checkouts_link_key" ON "checkouts" USING btree ("link_id");--> statement-breakpoint
CREATE INDEX "checkouts_mandates_idx" ON "checkouts" USING btree ("workspace_id") WHERE "checkouts"."mandate_state" in ('live', 'ending');--> statement-breakpoint
CREATE UNIQUE INDEX "founding_places_workspace_key" ON "founding_places" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_provider_payment_key" ON "payments" USING btree ("provider_payment_id");--> statement-breakpoint
CREATE INDEX "payments_workspace_idx" ON "payments" USING btree ("workspace_id","paid_at");--> statement-breakpoint
CREATE INDEX "payments_paid_at_idx" ON "payments" USING btree ("paid_at");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_prices_id_key" ON "provider_prices" USING btree ("provider_price_id");--> statement-breakpoint
CREATE INDEX "seller_details_updated_by_idx" ON "seller_details" USING btree ("updated_by");--> statement-breakpoint
CREATE INDEX "seller_luts_saved_by_idx" ON "seller_luts" USING btree ("saved_by");--> statement-breakpoint
CREATE INDEX "webhook_events_received_at_idx" ON "webhook_events" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "webhook_events_waiting_idx" ON "webhook_events" USING btree ("received_at") WHERE "webhook_events"."handled_at" is null;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_next" CHECK (num_nonnulls("subscriptions"."next_plan_id", "subscriptions"."next_interval", "subscriptions"."next_founding", "subscriptions"."next_price_minor") in (0, 4));