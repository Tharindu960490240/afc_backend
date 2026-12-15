-- Phase 5 changes from AFC's answers (15 Dec 2026):
-- 1. In-portal alerts (as well as email) so agents see updates at once.
-- 2. A third decision, "alternate offer", alongside offer (approved) and not offered (rejected).
CREATE TABLE notifications (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     BIGINT NOT NULL REFERENCES users(id),
  kind        TEXT NOT NULL DEFAULT 'info',
  title       TEXT NOT NULL,
  body        TEXT,
  link        TEXT,
  entity_type TEXT,
  entity_id   TEXT,
  read_at     TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE INDEX notifications_unread_idx ON notifications (user_id) WHERE read_at IS NULL;

ALTER TABLE student_applications DROP CONSTRAINT student_applications_decision_check;
ALTER TABLE student_applications ADD CONSTRAINT student_applications_decision_check CHECK (decision IN ('offer', 'alternate_offer', 'not_offered'));
