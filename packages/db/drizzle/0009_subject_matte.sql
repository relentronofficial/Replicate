ALTER TABLE "content_dnas" ADD COLUMN "matte_path" text;--> statement-breakpoint
ALTER TABLE "content_dnas" ADD COLUMN "matte_checked" boolean DEFAULT false NOT NULL;