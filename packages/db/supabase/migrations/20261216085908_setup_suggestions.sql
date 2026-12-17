ALTER TYPE "public"."setup_request_kind" ADD VALUE 'aliases';--> statement-breakpoint
ALTER TYPE "public"."setup_request_kind" ADD VALUE 'facts';--> statement-breakpoint
ALTER TABLE "setup_requests" ADD COLUMN "params" jsonb;--> statement-breakpoint
ALTER TABLE "setup_requests" ADD CONSTRAINT "setup_requests_params" CHECK ("setup_requests"."params" is null or (jsonb_typeof("setup_requests"."params") = 'object' and octet_length("setup_requests"."params"::text) <= 8000));