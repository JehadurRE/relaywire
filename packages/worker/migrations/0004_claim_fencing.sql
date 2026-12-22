-- v0.1.4: per-claim fencing tokens + accepted-claim lineage.
ALTER TABLE tasks ADD COLUMN claim_generation INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN claim_token TEXT;
ALTER TABLE tasks ADD COLUMN accepted_claim_generation INTEGER;
ALTER TABLE tasks ADD COLUMN accepted_claim_token TEXT;
