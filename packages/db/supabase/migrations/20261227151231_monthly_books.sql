CREATE TABLE "monthly_books" (
	"month" text PRIMARY KEY NOT NULL,
	"bytes" bigint NOT NULL,
	"made_at" timestamp with time zone NOT NULL,
	CONSTRAINT "monthly_books_month" CHECK ("monthly_books"."month" ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "monthly_books_bytes" CHECK ("monthly_books"."bytes" > 0)
);
