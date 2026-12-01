ALTER TABLE "content_dnas" ADD COLUMN "frames" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "style_dnas" ADD COLUMN "frames" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "style_dnas" ADD COLUMN "judged" boolean DEFAULT false NOT NULL;