CREATE TYPE "public"."ignored_kind" AS ENUM('publisher', 'marketplace', 'generic');--> statement-breakpoint
CREATE TYPE "public"."ignored_reason" AS ENUM('not_a_brand', 'not_tracked');--> statement-breakpoint
CREATE TYPE "public"."rival_change_kind" AS ENUM('added', 'removed');--> statement-breakpoint
CREATE TABLE "global_ignored_names" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" "ignored_kind" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "global_ignored_names_name_length" CHECK (char_length(btrim("global_ignored_names"."name")) between 1 and 120)
);
--> statement-breakpoint
CREATE TABLE "ignored_names" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"reason" "ignored_reason" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ignored_names_name_length" CHECK (char_length(btrim("ignored_names"."name")) between 1 and 120)
);
--> statement-breakpoint
CREATE TABLE "rival_changes" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "rival_changes_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"change" "rival_change_kind" NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ignored_names" ADD CONSTRAINT "ignored_names_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rival_changes" ADD CONSTRAINT "rival_changes_project_fk" FOREIGN KEY ("project_id","workspace_id") REFERENCES "public"."projects"("id","workspace_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "global_ignored_names_name_key" ON "global_ignored_names" USING btree (lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "ignored_names_project_name_key" ON "ignored_names" USING btree ("project_id",lower("name"));--> statement-breakpoint
CREATE INDEX "rival_changes_project_idx" ON "rival_changes" USING btree ("project_id","changed_at");