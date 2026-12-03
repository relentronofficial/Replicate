ALTER TYPE "public"."ai_role" ADD VALUE 'video';--> statement-breakpoint
ALTER TABLE "style_dnas" ADD COLUMN "timeline" jsonb;