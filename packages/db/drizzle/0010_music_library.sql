CREATE TYPE "public"."music_source" AS ENUM('upload', 'generated');--> statement-breakpoint
ALTER TYPE "public"."ai_role" ADD VALUE 'music';--> statement-breakpoint
ALTER TABLE "music_tracks" ADD COLUMN "workspace_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "music_tracks" ADD COLUMN "source" "music_source" NOT NULL;--> statement-breakpoint
ALTER TABLE "music_tracks" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "music" jsonb DEFAULT '{"mode":"match"}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "music_tracks" ADD CONSTRAINT "music_tracks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE no action ON UPDATE no action;