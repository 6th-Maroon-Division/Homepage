ALTER TABLE "DiscordModerationCase"
ADD COLUMN "releaseRequestedAt" TIMESTAMP(3),
ADD COLUMN "executionVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "execution" JSONB;
