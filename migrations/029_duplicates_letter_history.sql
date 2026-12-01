-- Phase 5: possible duplicate applications (same passport, or same name and date of birth) and why a letter was withdrawn.
ALTER TABLE student_applications
  ADD COLUMN IF NOT EXISTS passport_number_norm TEXT,
  ADD COLUMN IF NOT EXISTS possible_duplicate   BOOLEAN NOT NULL DEFAULT false;
UPDATE student_applications SET passport_number_norm = NULLIF(upper(regexp_replace(coalesce(data->'passport'->>'number', ''), '[^A-Za-z0-9]', '', 'g')), '')
  WHERE passport_number_norm IS NULL;
CREATE INDEX IF NOT EXISTS idx_student_apps_passport ON student_applications (passport_number_norm) WHERE passport_number_norm IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_student_apps_person ON student_applications (lower(student_given_names), lower(student_surname), date_of_birth);

ALTER TABLE letters_of_offer
  ADD COLUMN IF NOT EXISTS withdrawn_reason TEXT,
  ADD COLUMN IF NOT EXISTS withdrawn_by     BIGINT REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS withdrawn_at     TIMESTAMPTZ;
