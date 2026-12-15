CREATE TYPE "public"."citation_class" AS ENUM('own', 'rival', 'community', 'third_party');--> statement-breakpoint
CREATE TYPE "public"."extraction_status" AS ENUM('pending_llm', 'complete', 'llm_failed', 'llm_unavailable');--> statement-breakpoint
CREATE TYPE "public"."llm_batch_state" AS ENUM('submitted', 'ended', 'failed');--> statement-breakpoint
CREATE TYPE "public"."llm_provider" AS ENUM('anthropic', 'google');--> statement-breakpoint
CREATE TYPE "public"."llm_timing" AS ENUM('realtime', 'batch');--> statement-breakpoint
CREATE TYPE "public"."source_subtype" AS ENUM('review_site', 'news', 'directory', 'marketplace');--> statement-breakpoint
CREATE TABLE "domain_classes" (
	"site" text PRIMARY KEY NOT NULL,
	"class" "citation_class" NOT NULL,
	"subtype" "source_subtype",
	"model" text NOT NULL,
	"classified_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "domain_classes_site_format" CHECK ("domain_classes"."site" ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),
	CONSTRAINT "domain_classes_learned_class" CHECK ("domain_classes"."class" in ('community', 'third_party')),
	CONSTRAINT "domain_classes_subtype_class" CHECK ("domain_classes"."subtype" is null or "domain_classes"."class" = 'third_party')
);
--> statement-breakpoint
CREATE TABLE "extraction_recomputes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "extraction_recomputes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"needs_llm" boolean DEFAULT false NOT NULL,
	"reasons" text[] DEFAULT '{}'::text[] NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"extractions_updated" integer,
	"llm_calls_queued" integer,
	"error" text,
	CONSTRAINT "extraction_recomputes_finished" CHECK ("extraction_recomputes"."finished_at" is null or "extraction_recomputes"."started_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "extractions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"answer_id" uuid NOT NULL,
	"extractor_version" text NOT NULL,
	"status" "extraction_status" NOT NULL,
	"llm_model" text,
	"llm_timing" "llm_timing",
	"brands" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"review" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"new_brands" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"claims" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"domains" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"no_sources" boolean NOT NULL,
	"cited_not_named" boolean NOT NULL,
	"named_not_cited" boolean NOT NULL,
	"llm" jsonb NOT NULL,
	"facts_hash" text NOT NULL,
	"llm_queued" boolean DEFAULT false NOT NULL,
	"batch_id" uuid,
	"cost_micros" bigint DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"extracted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "extractions_brands_array" CHECK (jsonb_typeof("extractions"."brands") = 'array'),
	CONSTRAINT "extractions_review_array" CHECK (jsonb_typeof("extractions"."review") = 'array'),
	CONSTRAINT "extractions_new_brands_array" CHECK (jsonb_typeof("extractions"."new_brands") = 'array'),
	CONSTRAINT "extractions_claims_array" CHECK (jsonb_typeof("extractions"."claims") = 'array'),
	CONSTRAINT "extractions_citations_array" CHECK (jsonb_typeof("extractions"."citations") = 'array'),
	CONSTRAINT "extractions_domains_array" CHECK (jsonb_typeof("extractions"."domains") = 'array'),
	CONSTRAINT "extractions_llm_object" CHECK (jsonb_typeof("extractions"."llm") = 'object'),
	CONSTRAINT "extractions_batch_only_waiting" CHECK ("extractions"."batch_id" is null or "extractions"."status" = 'pending_llm' or "extractions"."llm_queued"),
	CONSTRAINT "extractions_model_with_timing" CHECK (("extractions"."llm_model" is null) = ("extractions"."llm_timing" is null)),
	CONSTRAINT "extractions_cost_not_negative" CHECK ("extractions"."cost_micros" >= 0)
);
--> statement-breakpoint
CREATE TABLE "llm_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" "llm_provider" NOT NULL,
	"model" text NOT NULL,
	"provider_batch_id" text NOT NULL,
	"state" "llm_batch_state" DEFAULT 'submitted' NOT NULL,
	"items" jsonb NOT NULL,
	"item_count" integer NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"polled_at" timestamp with time zone,
	"poll_count" integer DEFAULT 0 NOT NULL,
	"ended_at" timestamp with time zone,
	"error" text,
	CONSTRAINT "llm_batches_items_array" CHECK (jsonb_typeof("llm_batches"."items") = 'array'),
	CONSTRAINT "llm_batches_item_count" CHECK ("llm_batches"."item_count" = jsonb_array_length("llm_batches"."items") and "llm_batches"."item_count" > 0),
	CONSTRAINT "llm_batches_ended" CHECK (("llm_batches"."state" = 'submitted') = ("llm_batches"."ended_at" is null))
);
--> statement-breakpoint
CREATE TABLE "project_domain_labels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"class" "citation_class" NOT NULL,
	"brand_id" uuid,
	"subtype" "source_subtype",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_domain_labels_domain_format" CHECK ("project_domain_labels"."domain" ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),
	CONSTRAINT "project_domain_labels_rival_brand" CHECK ("project_domain_labels"."class" <> 'rival' or "project_domain_labels"."brand_id" is not null),
	CONSTRAINT "project_domain_labels_brand_class" CHECK ("project_domain_labels"."brand_id" is null or "project_domain_labels"."class" in ('own', 'rival')),
	CONSTRAINT "project_domain_labels_subtype_class" CHECK ("project_domain_labels"."subtype" is null or "project_domain_labels"."class" = 'third_party')
);
--> statement-breakpoint
ALTER TABLE "extraction_recomputes" ADD CONSTRAINT "extraction_recomputes_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extractions" ADD CONSTRAINT "extractions_answer_id_answers_id_fk" FOREIGN KEY ("answer_id") REFERENCES "public"."answers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extractions" ADD CONSTRAINT "extractions_batch_id_llm_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."llm_batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "extractions" ADD CONSTRAINT "extractions_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_domain_labels" ADD CONSTRAINT "project_domain_labels_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_domain_labels" ADD CONSTRAINT "project_domain_labels_brand_fk" FOREIGN KEY ("brand_id","project_id") REFERENCES "public"."brands"("id","project_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "extraction_recomputes_open_key" ON "extraction_recomputes" USING btree ("project_id") WHERE "extraction_recomputes"."started_at" is null;--> statement-breakpoint
CREATE INDEX "extraction_recomputes_waiting_idx" ON "extraction_recomputes" USING btree ("requested_at") WHERE "extraction_recomputes"."finished_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "extractions_answer_project_key" ON "extractions" USING btree ("answer_id","project_id");--> statement-breakpoint
CREATE INDEX "extractions_project_id_idx" ON "extractions" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "extractions_waiting_idx" ON "extractions" USING btree ("created_at") WHERE "extractions"."status" = 'pending_llm' or "extractions"."llm_queued";--> statement-breakpoint
CREATE INDEX "extractions_batch_id_idx" ON "extractions" USING btree ("batch_id") WHERE "extractions"."batch_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "llm_batches_provider_batch_key" ON "llm_batches" USING btree ("provider","provider_batch_id");--> statement-breakpoint
CREATE INDEX "llm_batches_open_idx" ON "llm_batches" USING btree ("submitted_at") WHERE "llm_batches"."state" = 'submitted';--> statement-breakpoint
CREATE UNIQUE INDEX "project_domain_labels_project_domain_key" ON "project_domain_labels" USING btree ("project_id","domain");