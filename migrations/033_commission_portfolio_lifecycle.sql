-- Phases 6, 7 and 8 of AFC's requirements: student portfolio, commission and bonus, monitoring enquiries and termination notices.

-- ---------------------------------------------------------------- Phase 6: student portfolio (read-only data from Axcelerate, or a staff CSV until access exists)
CREATE TABLE portfolio_students (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id        UUID NOT NULL REFERENCES agents(id),
  source_ref      TEXT NOT NULL,                  -- student id in Axcelerate (or the CSV)
  first_name      TEXT NOT NULL,
  last_name       TEXT NOT NULL,
  course_name     TEXT,
  campus          TEXT,
  coe_number      TEXT,
  coe_start       DATE,
  coe_end         DATE,
  enrolment_status TEXT,
  attendance_pct  NUMERIC(5,2) CHECK (attendance_pct IS NULL OR (attendance_pct >= 0 AND attendance_pct <= 100)),
  -- sensitive fields: stored for staff only. They are not part of the view the agent portal reads.
  date_of_birth   DATE,
  passport_number TEXT,
  visa_details    TEXT,
  home_address    TEXT,
  contact_email   TEXT,
  contact_phone   TEXT,
  synced_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (agent_id, source_ref)
);
CREATE INDEX portfolio_students_agent_idx ON portfolio_students (agent_id);
CREATE INDEX portfolio_students_coe_idx ON portfolio_students (coe_number) WHERE coe_number IS NOT NULL;

CREATE TABLE axcelerate_sync_log (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source      TEXT NOT NULL CHECK (source IN ('axcelerate', 'csv')),
  started_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  records     INTEGER NOT NULL DEFAULT 0,
  inserted    INTEGER NOT NULL DEFAULT 0,
  updated     INTEGER NOT NULL DEFAULT 0,
  skipped     INTEGER NOT NULL DEFAULT 0,
  status      TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok', 'failed')),
  error       TEXT,
  unmatched   JSONB NOT NULL DEFAULT '[]',
  run_by      BIGINT REFERENCES users(id)
);

-- The only thing an agent's request ever reads. It holds no sensitive column, and every query adds WHERE agent_id = the signed-in agent.
-- Attendance is turned into a flag here: Green 90% and over, Amber 80 to 89%, Red below 80%, "no_data" when unknown (never a default green).
CREATE VIEW agent_student_portfolio_view AS
SELECT p.id, p.agent_id, p.first_name, p.last_name, p.course_name, p.campus, p.coe_start, p.coe_end, p.enrolment_status,
       CASE WHEN p.attendance_pct IS NULL THEN 'no_data'
            WHEN p.attendance_pct >= 90 THEN 'green'
            WHEN p.attendance_pct >= 80 THEN 'amber'
            ELSE 'red' END AS attendance_flag,
       (p.coe_end IS NULL OR p.coe_end >= current_date)
         AND lower(coalesce(p.enrolment_status, '')) NOT IN ('completed', 'finished', 'graduated', 'cancelled', 'withdrawn', 'ended') AS is_current,
       p.synced_at
  FROM portfolio_students p;

-- ---------------------------------------------------------------- Phase 7: bonus settings (authorised staff only) with an audit log nobody can change
CREATE TABLE agent_bonus_config (
  agent_id      UUID PRIMARY KEY REFERENCES agents(id),
  enabled       BOOLEAN NOT NULL DEFAULT false,
  bonus_type    TEXT NOT NULL DEFAULT 'percentage' CHECK (bonus_type IN ('percentage', 'flat')),
  bonus_value   NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (bonus_value >= 0),
  effective_date DATE,
  expiry_date   DATE,
  authorised_by BIGINT REFERENCES users(id),
  notes         TEXT,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE agent_bonus_config_audit (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id   UUID NOT NULL REFERENCES agents(id),
  changed_by BIGINT REFERENCES users(id),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  before     JSONB,
  after      JSONB NOT NULL
);
CREATE INDEX agent_bonus_audit_idx ON agent_bonus_config_audit (agent_id, changed_at DESC);
CREATE FUNCTION bonus_audit_guard() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'The bonus audit log cannot be changed or deleted';
END $$ LANGUAGE plpgsql;
CREATE TRIGGER bonus_audit_guard BEFORE UPDATE OR DELETE ON agent_bonus_config_audit FOR EACH ROW EXECUTE FUNCTION bonus_audit_guard();

-- ---------------------------------------------------------------- Phase 7: facts staff enter until Axcelerate is connected (tuition received, attendance check, refunds)
CREATE TABLE commission_student_facts (
  application_id   UUID PRIMARY KEY REFERENCES student_applications(id),
  attendance_confirmed_on DATE,
  attendance_confirmed_by BIGINT REFERENCES users(id),
  tuition_received NUMERIC(12,2) CHECK (tuition_received IS NULL OR tuition_received >= 0),
  tuition_received_on DATE,
  refunded_amount  NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (refunded_amount >= 0),
  refunded_on      DATE,
  updated_by       BIGINT REFERENCES users(id),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE commission_invoices (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id        UUID NOT NULL REFERENCES agents(id),
  application_id  UUID NOT NULL REFERENCES student_applications(id),
  invoice_number  TEXT NOT NULL,
  invoice_date    DATE NOT NULL,
  student_name    TEXT NOT NULL,
  coe_number      TEXT NOT NULL,
  course_type     TEXT NOT NULL CHECK (course_type IN ('VET', 'ELICOS')),
  tuition_claimed NUMERIC(12,2) NOT NULL CHECK (tuition_claimed >= 0),
  tuition_basis   NUMERIC(12,2) NOT NULL,         -- tuition actually received, less refunds, at submission
  rate_pct        NUMERIC(5,2) NOT NULL,
  base_amount     NUMERIC(12,2) NOT NULL,
  bonus_amount    NUMERIC(12,2) NOT NULL DEFAULT 0,
  bonus_note      TEXT,
  bonus_authorised_by BIGINT REFERENCES users(id),
  total_amount    NUMERIC(12,2) NOT NULL,
  checks          JSONB NOT NULL,
  status          TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'rejected', 'paid', 'cancelled')),
  submitted_by    BIGINT REFERENCES users(id),
  submitted_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  due_on          DATE NOT NULL,                   -- valid invoice + 42 days
  alerted_at      TIMESTAMPTZ,                     -- day-35 alert to Accounts
  decided_by      BIGINT REFERENCES users(id),
  decided_at      TIMESTAMPTZ,
  override_reason TEXT,
  override_by     BIGINT REFERENCES users(id),
  rejection_reason TEXT,
  accounts_notified_at TIMESTAMPTZ,
  paid_on         DATE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX commission_invoice_open_uq ON commission_invoices (application_id) WHERE status NOT IN ('rejected', 'cancelled');
CREATE UNIQUE INDEX commission_invoice_number_uq ON commission_invoices (agent_id, lower(invoice_number)) WHERE status <> 'cancelled';
CREATE INDEX commission_invoices_agent_idx ON commission_invoices (agent_id, submitted_at DESC);
CREATE INDEX commission_invoices_status_idx ON commission_invoices (status, due_on);

CREATE TABLE commission_payments (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id  UUID NOT NULL REFERENCES commission_invoices(id),
  agent_id    UUID NOT NULL REFERENCES agents(id),
  amount      NUMERIC(12,2) NOT NULL CHECK (amount >= 0),
  paid_on     DATE NOT NULL,
  reference   TEXT,
  recorded_by BIGINT REFERENCES users(id),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX commission_payments_invoice_idx ON commission_payments (invoice_id);

CREATE TABLE commission_clawbacks (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id    UUID NOT NULL REFERENCES commission_invoices(id),
  agent_id      UUID NOT NULL REFERENCES agents(id),
  application_id UUID NOT NULL REFERENCES student_applications(id),
  refund_amount NUMERIC(12,2) NOT NULL CHECK (refund_amount >= 0),
  refund_on     DATE,
  claw_amount   NUMERIC(12,2) NOT NULL CHECK (claw_amount >= 0),
  status        TEXT NOT NULL DEFAULT 'flagged' CHECK (status IN ('flagged', 'demanded', 'repaid', 'waived')),
  reason        TEXT,
  demand_text   TEXT,
  demanded_on   DATE,
  repay_by      DATE,                              -- 10 business days from the demand
  repaid_on     DATE,
  repaid_amount NUMERIC(12,2),
  waive_reason  TEXT,
  created_by    BIGINT REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX commission_clawbacks_agent_idx ON commission_clawbacks (agent_id, created_at DESC);
CREATE INDEX commission_clawbacks_status_idx ON commission_clawbacks (status);

-- ---------------------------------------------------------------- Phase 8: monitoring enquiry (the agent answers in the portal) and termination notices
CREATE TABLE monitoring_enquiries (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id     UUID NOT NULL REFERENCES agents(id),
  questions    JSONB NOT NULL,                     -- [{id, text}]
  sent_by      BIGINT REFERENCES users(id),
  sent_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  due_on       DATE NOT NULL,
  answers      JSONB,
  responded_by BIGINT REFERENCES users(id),
  responded_at TIMESTAMPTZ,
  reminded_at  TIMESTAMPTZ,
  review_id    UUID REFERENCES agent_monitoring_reviews(id)
);
CREATE INDEX monitoring_enquiries_agent_idx ON monitoring_enquiries (agent_id, sent_at DESC);

CREATE TABLE agent_terminations (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id      UUID NOT NULL REFERENCES agents(id),
  kind          TEXT NOT NULL CHECK (kind IN ('standard', 'immediate')),
  given_by      TEXT NOT NULL CHECK (given_by IN ('afc', 'agent')),
  grounds        TEXT,                              -- immediate termination ground
  reason        TEXT NOT NULL,
  notice_given_on DATE NOT NULL,
  notice_ends_on  DATE NOT NULL,                    -- 10 working days after the notice (same day for immediate)
  letter_text   TEXT,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'completed', 'withdrawn')),
  requested_by  BIGINT REFERENCES users(id),
  approved_by   BIGINT REFERENCES users(id),        -- the CEO for an immediate termination
  completed_at  TIMESTAMPTZ,
  withdrawn_by  BIGINT REFERENCES users(id),
  withdrawn_reason TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX agent_terminations_pending_uq ON agent_terminations (agent_id) WHERE status = 'pending';
CREATE TRIGGER agent_terminations_keep BEFORE DELETE ON agent_terminations FOR EACH ROW EXECUTE FUNCTION retention_guard();
CREATE TRIGGER commission_invoices_keep BEFORE DELETE ON commission_invoices FOR EACH ROW EXECUTE FUNCTION retention_guard();
CREATE TRIGGER commission_payments_keep BEFORE DELETE ON commission_payments FOR EACH ROW EXECUTE FUNCTION retention_guard();
CREATE TRIGGER commission_clawbacks_keep BEFORE DELETE ON commission_clawbacks FOR EACH ROW EXECUTE FUNCTION retention_guard();
CREATE TRIGGER monitoring_enquiries_keep BEFORE DELETE ON monitoring_enquiries FOR EACH ROW EXECUTE FUNCTION retention_guard();

-- settings AFC can change later (rates are placeholders until AFC confirms the rate table)
INSERT INTO settings (key, value) VALUES
  ('commission', '{"vet_pct":35,"elicos_pct":30,"min_attendance_pct":80,"attendance_weeks":4,"pay_within_days":42,"accounts_alert_day":35,"clawback_business_days":10,"transfer_cutoff":"2026-03-31","bonus_min_weeks":52,"invoice_note":"","clawback_text":""}'::jsonb),
  ('monitoring_enquiry', '{"due_days":14,"questions":["How many student applications have you submitted in the last 6 months?","How many of those students enrolled?","Have you had any complaints from students or any compliance problems?","Have you given any student advice about visas or immigration?","What help do you need from AFC?"]}'::jsonb),
  ('termination', '{"notice_working_days":10,"standard_text":"","immediate_text":""}'::jsonb)
ON CONFLICT (key) DO NOTHING;
