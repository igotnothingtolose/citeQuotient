ALTER TYPE "public"."metric_name" ADD VALUE 'branded_remarked';--> statement-breakpoint
ALTER TABLE "checks" ADD COLUMN "is_branded" boolean DEFAULT false NOT NULL;