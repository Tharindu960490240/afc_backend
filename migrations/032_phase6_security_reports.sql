-- Phase 6: virus-scanned uploads, two-step sign-in (TOTP), Microsoft 365 sign-in, weekly digest.

-- Result of the virus check, kept with every uploaded file (NF-08)
ALTER TABLE coms_files ADD COLUMN IF NOT EXISTS scan_status VARCHAR(12);   -- clean | skipped (older files have none)
ALTER TABLE coms_files ADD COLUMN IF NOT EXISTS scan_engine VARCHAR(30);   -- clamav | builtin
ALTER TABLE coms_files ADD COLUMN IF NOT EXISTS scanned_at  TIMESTAMPTZ;

-- Two-step sign-in. The secret is stored encrypted, recovery codes only as hashes.
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_secret_enc  TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_enabled_at  TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_recovery     JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_last_step    BIGINT;      -- the last 30-second step used, so a code cannot be used twice

-- Microsoft 365 account linked to the portal user (object id from the Microsoft sign-in)
ALTER TABLE users ADD COLUMN IF NOT EXISTS ms_oid VARCHAR(64);
CREATE UNIQUE INDEX IF NOT EXISTS users_ms_oid_uq ON users (ms_oid) WHERE ms_oid IS NOT NULL;

-- Switches the administrator controls in the portal. Both start OFF.
INSERT INTO settings (key, value) VALUES
  ('security', '{"mfa_required": false, "microsoft_login": false}'::jsonb),
  ('digest',   '{"enabled": true}'::jsonb)
ON CONFLICT (key) DO NOTHING;
