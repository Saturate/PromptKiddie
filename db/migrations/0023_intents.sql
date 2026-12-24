-- Exploration intents (ADR-007): durable dedup + coverage ledger behind the
-- ARTEX playbook's IntentQueued events.
DO $$ BEGIN
  CREATE TYPE "public"."intent_status" AS ENUM('queued', 'running', 'done', 'failed');
EXCEPTION WHEN duplicate_object THEN null;
END $$;

CREATE TABLE IF NOT EXISTS "intents" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "engagement_id" uuid NOT NULL REFERENCES "engagements"("id") ON DELETE CASCADE,
  "goal" text NOT NULL,
  "goal_normalized" text NOT NULL,
  "status" "intent_status" NOT NULL DEFAULT 'queued',
  "round" integer NOT NULL DEFAULT 0,
  "rationale" text,
  "source_event_id" uuid REFERENCES "events"("id") ON DELETE SET NULL,
  "created_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS "intents_engagement_idx" ON "intents" ("engagement_id");
CREATE UNIQUE INDEX IF NOT EXISTS "intents_dedup_idx" ON "intents" ("engagement_id", "goal_normalized");
