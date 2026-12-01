-- Phase 5: internal notes on student applications, draft reminders, editable emails.
CREATE TABLE IF NOT EXISTS student_app_notes (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id UUID NOT NULL REFERENCES student_applications(id),
  author_id      BIGINT NOT NULL REFERENCES users(id),
  body           TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_student_app_notes_app ON student_app_notes (application_id, created_at);
DROP TRIGGER IF EXISTS student_app_notes_keep ON student_app_notes;
CREATE TRIGGER student_app_notes_keep BEFORE DELETE ON student_app_notes FOR EACH ROW EXECUTE FUNCTION retention_guard();

ALTER TABLE student_applications ADD COLUMN IF NOT EXISTS draft_reminded_at TIMESTAMPTZ;

INSERT INTO student_app_settings (key, value) VALUES ('draft_reminder_days', '7'::jsonb), ('email_text', '{}'::jsonb)
ON CONFLICT (key) DO NOTHING;
