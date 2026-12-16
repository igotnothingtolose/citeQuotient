CREATE TABLE "schedule_slots" (
	"slot_key" text PRIMARY KEY NOT NULL,
	"hour_of_week" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "schedule_slots_key" CHECK ("schedule_slots"."slot_key" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "schedule_slots_hour" CHECK ("schedule_slots"."hour_of_week" between 0 and 167)
);
