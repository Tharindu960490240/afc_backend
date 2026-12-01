-- Agents shown on AFC's website through the public API. Nothing is shown unless staff switch it on for that agent,
-- and only agents whose status is Active are ever returned.
ALTER TABLE agents
  ADD COLUMN IF NOT EXISTS listed_on_website        BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS show_contact_on_website  BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS website_city             VARCHAR(80),
  ADD COLUMN IF NOT EXISTS website_summary          VARCHAR(500);
CREATE INDEX IF NOT EXISTS idx_agents_listed ON agents (country) WHERE listed_on_website AND deleted_at IS NULL AND status = 'active';
