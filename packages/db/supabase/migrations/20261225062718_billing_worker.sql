ALTER TYPE "public"."alert_kind" ADD VALUE 'billing';--> statement-breakpoint
ALTER TABLE "checkouts" ADD COLUMN "tax_treatment" "tax_treatment";--> statement-breakpoint
ALTER TABLE "checkouts" ADD CONSTRAINT "checkouts_tax_treatment" CHECK (("checkouts"."net_minor" is null) = ("checkouts"."tax_treatment" is null));