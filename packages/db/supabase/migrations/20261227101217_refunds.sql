CREATE TYPE "public"."refund_state" AS ENUM('requested', 'sent', 'done', 'refused', 'returned');--> statement-breakpoint
CREATE TABLE "credit_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"refund_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"financial_year" text NOT NULL,
	"sequence" integer NOT NULL,
	"number" text NOT NULL,
	"issued_on" date NOT NULL,
	"reason" text NOT NULL,
	"refunded_on" date NOT NULL,
	"net_minor" bigint NOT NULL,
	"cgst_minor" bigint NOT NULL,
	"sgst_minor" bigint NOT NULL,
	"igst_minor" bigint NOT NULL,
	"total_minor" bigint NOT NULL,
	"printed_at" timestamp with time zone,
	"print_token" text,
	"print_claimed_at" timestamp with time zone,
	"print_attempts" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_notes_number" CHECK ("credit_notes"."sequence" between 1 and 9999 and "credit_notes"."financial_year" ~ '^20[0-9]{2}-[0-9]{2}$' and "credit_notes"."number" = 'CN/' || "credit_notes"."financial_year" || '/' || lpad("credit_notes"."sequence"::text, 4, '0')),
	CONSTRAINT "credit_notes_total" CHECK ("credit_notes"."net_minor" > 0 and least("credit_notes"."cgst_minor", "credit_notes"."igst_minor") = 0 and greatest("credit_notes"."cgst_minor", "credit_notes"."igst_minor") >= 0 and "credit_notes"."sgst_minor" = "credit_notes"."cgst_minor" and "credit_notes"."total_minor" = "credit_notes"."net_minor" + "credit_notes"."cgst_minor" + "credit_notes"."sgst_minor" + "credit_notes"."igst_minor"),
	CONSTRAINT "credit_notes_printing" CHECK ("credit_notes"."printed_at" is null or "credit_notes"."print_token" is null)
);
--> statement-breakpoint
CREATE TABLE "refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"reason" text NOT NULL,
	"ends_plan" boolean DEFAULT false NOT NULL,
	"requested_by" uuid,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"state" "refund_state" DEFAULT 'requested' NOT NULL,
	"asked_at" timestamp with time zone,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"provider_refund_id" text,
	"sent_at" timestamp with time zone,
	"settled_at" timestamp with time zone,
	"error" text,
	CONSTRAINT "refunds_amount" CHECK ("refunds"."amount_minor" > 0),
	CONSTRAINT "refunds_reason" CHECK (char_length(btrim("refunds"."reason")) between 1 and 200),
	CONSTRAINT "refunds_sent" CHECK (("refunds"."state" in ('sent', 'done', 'returned')) = ("refunds"."sent_at" is not null) and ("refunds"."sent_at" is null) = ("refunds"."provider_refund_id" is null)),
	CONSTRAINT "refunds_settled" CHECK (("refunds"."state" in ('done', 'refused', 'returned')) = ("refunds"."settled_at" is not null)),
	CONSTRAINT "refunds_error" CHECK (char_length("refunds"."error") between 1 and 300 and ("refunds"."state" not in ('refused', 'returned') or "refunds"."error" is not null))
);
--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_refund_id_refunds_id_fk" FOREIGN KEY ("refund_id") REFERENCES "public"."refunds"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_invoice_id_invoices_id_fk" FOREIGN KEY ("invoice_id") REFERENCES "public"."invoices"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "credit_notes_refund_key" ON "credit_notes" USING btree ("refund_id");--> statement-breakpoint
CREATE UNIQUE INDEX "credit_notes_sequence_key" ON "credit_notes" USING btree ("financial_year","sequence");--> statement-breakpoint
CREATE INDEX "credit_notes_invoice_idx" ON "credit_notes" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "credit_notes_workspace_idx" ON "credit_notes" USING btree ("workspace_id","issued_on");--> statement-breakpoint
CREATE INDEX "credit_notes_to_print_idx" ON "credit_notes" USING btree ("created_at") WHERE "credit_notes"."printed_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "refunds_provider_refund_key" ON "refunds" USING btree ("provider_refund_id");--> statement-breakpoint
CREATE UNIQUE INDEX "refunds_requested_key" ON "refunds" USING btree ("payment_id") WHERE "refunds"."state" = 'requested';--> statement-breakpoint
CREATE INDEX "refunds_payment_idx" ON "refunds" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "refunds_requested_by_idx" ON "refunds" USING btree ("requested_by");--> statement-breakpoint
CREATE INDEX "refunds_sent_idx" ON "refunds" USING btree ("sent_at") WHERE "refunds"."state" = 'sent';