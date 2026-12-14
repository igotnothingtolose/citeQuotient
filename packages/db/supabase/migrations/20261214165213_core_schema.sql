CREATE TYPE "public"."alias_script" AS ENUM('latin', 'devanagari');--> statement-breakpoint
CREATE TYPE "public"."brand_role" AS ENUM('client', 'rival');--> statement-breakpoint
CREATE TYPE "public"."brand_source" AS ENUM('user', 'website', 'answers', 'import');--> statement-breakpoint
CREATE TYPE "public"."consent_document" AS ENUM('terms', 'privacy');--> statement-breakpoint
CREATE TYPE "public"."domain_check_status" AS ENUM('not_checked', 'live', 'bot_protected', 'parked', 'unreachable');--> statement-breakpoint
CREATE TYPE "public"."fact_field" AS ENUM('price', 'plan', 'location', 'service', 'founding_year', 'other');--> statement-breakpoint
CREATE TYPE "public"."fact_source" AS ENUM('website', 'user');--> statement-breakpoint
CREATE TYPE "public"."language" AS ENUM('en', 'hi', 'hinglish');--> statement-breakpoint
CREATE TYPE "public"."market" AS ENUM('IN', 'US', 'UK');--> statement-breakpoint
CREATE TYPE "public"."member_role" AS ENUM('owner', 'admin', 'member');--> statement-breakpoint
CREATE TYPE "public"."member_status" AS ENUM('active', 'suspended');--> statement-breakpoint
CREATE TYPE "public"."project_status" AS ENUM('active', 'paused', 'archived');--> statement-breakpoint
CREATE TYPE "public"."prompt_intent" AS ENUM('discovery', 'comparison', 'problem', 'price', 'brand');--> statement-breakpoint
CREATE TYPE "public"."prompt_schedule" AS ENUM('weekly', 'daily');--> statement-breakpoint
CREATE TYPE "public"."prompt_status" AS ENUM('active', 'paused');--> statement-breakpoint
CREATE TYPE "public"."workspace_status" AS ENUM('active', 'deletion_scheduled');--> statement-breakpoint
CREATE TYPE "public"."workspace_type" AS ENUM('agency', 'brand');--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"workspace_id" uuid NOT NULL,
	"actor_id" uuid,
	"action" text NOT NULL,
	"entity" text NOT NULL,
	"entity_id" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "brand_aliases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"brand_id" uuid NOT NULL,
	"alias" text NOT NULL,
	"script" "alias_script" NOT NULL,
	"match_case" boolean DEFAULT false NOT NULL,
	"context_words" text[] DEFAULT '{}'::text[] NOT NULL,
	"valid_from" date,
	"valid_to" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brand_aliases_alias_length" CHECK (char_length(btrim("brand_aliases"."alias")) between 1 and 120),
	CONSTRAINT "brand_aliases_valid_range" CHECK ("brand_aliases"."valid_from" is null or "brand_aliases"."valid_to" is null or "brand_aliases"."valid_to" >= "brand_aliases"."valid_from")
);
--> statement-breakpoint
CREATE TABLE "brands" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"role" "brand_role" NOT NULL,
	"parent_brand_id" uuid,
	"source" "brand_source" DEFAULT 'user' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brands_id_workspace_id_key" UNIQUE("id","workspace_id"),
	CONSTRAINT "brands_id_project_id_key" UNIQUE("id","project_id"),
	CONSTRAINT "brands_name_length" CHECK (char_length(btrim("brands"."name")) between 1 and 120),
	CONSTRAINT "brands_parent_not_self" CHECK ("brands"."parent_brand_id" <> "brands"."id")
);
--> statement-breakpoint
CREATE TABLE "consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid DEFAULT auth.uid() NOT NULL,
	"document" "consent_document" NOT NULL,
	"version" text NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "consents_version_length" CHECK (char_length("consents"."version") between 1 and 40)
);
--> statement-breakpoint
CREATE TABLE "facts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"field" "fact_field" NOT NULL,
	"value" text NOT NULL,
	"source" "fact_source" DEFAULT 'user' NOT NULL,
	"confirmed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "facts_value_length" CHECK (char_length(btrim("facts"."value")) between 1 and 500)
);
--> statement-breakpoint
CREATE TABLE "invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" "member_role" NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone DEFAULT now() + interval '7 days' NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_by" uuid,
	"invited_by" uuid DEFAULT auth.uid(),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "invites_role_not_owner" CHECK ("invites"."role" <> 'owner'),
	CONSTRAINT "invites_email_format" CHECK ("invites"."email" = lower(btrim("invites"."email")) and "invites"."email" ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
	CONSTRAINT "invites_token_hash_format" CHECK ("invites"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "members" (
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "member_role" NOT NULL,
	"status" "member_status" DEFAULT 'active' NOT NULL,
	"invited_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "members_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "project_domains" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"final_domain" text,
	"check_status" "domain_check_status" DEFAULT 'not_checked' NOT NULL,
	"checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_domains_domain_format" CHECK ("project_domains"."domain" ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),
	CONSTRAINT "project_domains_final_domain_format" CHECK ("project_domains"."final_domain" is null or "project_domains"."final_domain" ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$')
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"brand_name" text NOT NULL,
	"market" "market" NOT NULL,
	"language" "language" NOT NULL,
	"status" "project_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_id_workspace_id_key" UNIQUE("id","workspace_id"),
	CONSTRAINT "projects_brand_name_length" CHECK (char_length(btrim("projects"."brand_name")) between 1 and 120)
);
--> statement-breakpoint
CREATE TABLE "prompts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"text" text NOT NULL,
	"intent" "prompt_intent" NOT NULL,
	"language" "language" NOT NULL,
	"country" "market" NOT NULL,
	"schedule" "prompt_schedule" DEFAULT 'weekly' NOT NULL,
	"priority_rank" integer,
	"status" "prompt_status" DEFAULT 'active' NOT NULL,
	"is_branded" boolean DEFAULT false NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"supersedes_id" uuid,
	"superseded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prompts_id_project_id_key" UNIQUE("id","project_id"),
	CONSTRAINT "prompts_text_length" CHECK (char_length(btrim("prompts"."text")) between 1 and 500),
	CONSTRAINT "prompts_version_history" CHECK (("prompts"."version" = 1) = ("prompts"."supersedes_id" is null) and "prompts"."version" >= 1),
	CONSTRAINT "prompts_priority_rank_positive" CHECK ("prompts"."priority_rank" is null or "prompts"."priority_rank" >= 1)
);
--> statement-breakpoint
CREATE TABLE "rival_domains" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"brand_id" uuid NOT NULL,
	"domain" text NOT NULL,
	"product_path" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rival_domains_brand_domain_path_key" UNIQUE NULLS NOT DISTINCT("brand_id","domain","product_path"),
	CONSTRAINT "rival_domains_domain_format" CHECK ("rival_domains"."domain" ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),
	CONSTRAINT "rival_domains_product_path_format" CHECK ("rival_domains"."product_path" is null or "rival_domains"."product_path" ~ '^/')
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" "workspace_type" NOT NULL,
	"name" text NOT NULL,
	"billing_country" text NOT NULL,
	"plan_id" text,
	"status" "workspace_status" DEFAULT 'active' NOT NULL,
	"deletion_requested_at" timestamp with time zone,
	"deletion_scheduled_for" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspaces_name_length" CHECK (char_length(btrim("workspaces"."name")) between 1 and 120),
	CONSTRAINT "workspaces_billing_country_format" CHECK ("workspaces"."billing_country" ~ '^[A-Z]{2}$'),
	CONSTRAINT "workspaces_deletion_state" CHECK (("workspaces"."status" = 'deletion_scheduled') = ("workspaces"."deletion_requested_at" is not null and "workspaces"."deletion_scheduled_for" is not null))
);
--> statement-breakpoint
ALTER TABLE "brand_aliases" ADD CONSTRAINT "brand_aliases_brand_fk" FOREIGN KEY ("brand_id","workspace_id") REFERENCES "public"."brands"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brands" ADD CONSTRAINT "brands_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "brands" ADD CONSTRAINT "brands_parent_fk" FOREIGN KEY ("parent_brand_id","project_id") REFERENCES "public"."brands"("id","project_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consents" ADD CONSTRAINT "consents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facts" ADD CONSTRAINT "facts_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_accepted_by_users_id_fk" FOREIGN KEY ("accepted_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invites" ADD CONSTRAINT "invites_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "auth"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "members" ADD CONSTRAINT "members_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "auth"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_domains" ADD CONSTRAINT "project_domains_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompts" ADD CONSTRAINT "prompts_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prompts" ADD CONSTRAINT "prompts_supersedes_fk" FOREIGN KEY ("supersedes_id","project_id") REFERENCES "public"."prompts"("id","project_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rival_domains" ADD CONSTRAINT "rival_domains_brand_fk" FOREIGN KEY ("brand_id","workspace_id") REFERENCES "public"."brands"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_log_workspace_created_idx" ON "audit_log" USING btree ("workspace_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "brand_aliases_brand_alias_key" ON "brand_aliases" USING btree ("brand_id","alias");--> statement-breakpoint
CREATE UNIQUE INDEX "brands_project_name_key" ON "brands" USING btree ("project_id",lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "brands_one_client_per_project" ON "brands" USING btree ("project_id") WHERE "brands"."role" = 'client' and "brands"."parent_brand_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "consents_user_document_version_key" ON "consents" USING btree ("user_id","document","version");--> statement-breakpoint
CREATE INDEX "facts_project_id_idx" ON "facts" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "invites_token_hash_key" ON "invites" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "invites_one_pending_per_email" ON "invites" USING btree ("workspace_id","email") WHERE "invites"."accepted_at" is null;--> statement-breakpoint
CREATE INDEX "invites_workspace_id_idx" ON "invites" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "members_one_owner" ON "members" USING btree ("workspace_id") WHERE "members"."role" = 'owner';--> statement-breakpoint
CREATE INDEX "members_user_id_idx" ON "members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_domains_project_domain_key" ON "project_domains" USING btree ("project_id","domain");--> statement-breakpoint
CREATE UNIQUE INDEX "project_domains_one_primary" ON "project_domains" USING btree ("project_id") WHERE "project_domains"."is_primary";--> statement-breakpoint
CREATE INDEX "projects_workspace_id_idx" ON "projects" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "prompts_supersedes_once" ON "prompts" USING btree ("supersedes_id") WHERE "prompts"."supersedes_id" is not null;--> statement-breakpoint
CREATE INDEX "prompts_project_id_idx" ON "prompts" USING btree ("project_id");