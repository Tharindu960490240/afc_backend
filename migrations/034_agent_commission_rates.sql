-- Commission rates that differ per agent and change over time (Education Agent Agreement V3.2, Schedule 1 and clause (c) "AFC right to vary").
-- Three rate categories: onshore VET, ELICOS and offshore. A rate row is valid for a date range; rows are never edited or deleted:
-- a rate is replaced by adding a new one (the old one is closed the day before) or cancelled with a reason.
CREATE TABLE agent_commission_rates (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id       UUID NOT NULL REFERENCES agents(id),
  category       TEXT NOT NULL CHECK (category IN ('onshore_vet', 'elicos', 'offshore')),
  rate_pct       NUMERIC(5,2) NOT NULL CHECK (rate_pct >= 0 AND rate_pct <= 100),
  effective_from DATE NOT NULL,
  effective_to   DATE,
  agreement_ref  TEXT,
  notes          TEXT,
  created_by     BIGINT REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_by      BIGINT REFERENCES users(id),
  closed_at      TIMESTAMPTZ,
  cancelled_at   TIMESTAMPTZ,
  cancelled_by   BIGINT REFERENCES users(id),
  cancel_reason  TEXT,
  CHECK (effective_to IS NULL OR effective_to >= effective_from)
);
CREATE INDEX agent_commission_rates_idx ON agent_commission_rates (agent_id, category, effective_from DESC);
CREATE TRIGGER agent_commission_rates_keep BEFORE DELETE ON agent_commission_rates FOR EACH ROW EXECUTE FUNCTION retention_guard();

-- Which rate was used is written on every invoice, so changing a rate later never changes an invoice already sent.
ALTER TABLE commission_invoices
  ADD COLUMN rate_category TEXT,
  ADD COLUMN rate_source   TEXT,
  ADD COLUMN rate_date     DATE;

-- Staff can say whether a VET student is onshore or offshore when the application does not make it clear.
ALTER TABLE commission_student_facts ADD COLUMN location_override TEXT CHECK (location_override IN ('onshore', 'offshore'));
