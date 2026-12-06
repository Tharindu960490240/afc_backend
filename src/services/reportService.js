// ===============================================================
// Phase 6 reports (administrator only): compliance dashboard, agent pipeline, renewals.
// Every figure comes straight from the live tables, so it matches what staff see on the records.
// ===============================================================
const env = require("../config/env");
const { query } = require("../config/db");
const { toCsv } = require("../utils/csv");
const AppError = require("../utils/AppError");
const settings = require("./settingsService");
const { AGENT_STATUS } = require("../const");

const TZ = env.timezone.replace(/'/g, "");
const TODAY = `(now() AT TIME ZONE '${TZ}')::date`;
const LIMIT = 10;
const SOURCE_LABELS = { eoi: "Expression of interest", website: "Website", invitation: "Invitation from the college", staff: "Entered by staff", import: "Imported" };

const AGENT_LINK = (id) => `/coms/agents/${id}`;
const APP_LINK = (id) => `/coms/applications/${id}`;

// An agent row from an agreement (agreements.agent_id is the portal user, agent_persons links it to the agent record)
const AGREEMENT_AGENT = `agreements ag JOIN agent_persons p ON p.portal_user_id = ag.agent_id AND p.deleted_at IS NULL
                         JOIN agents a ON a.id = p.agent_id AND a.deleted_at IS NULL`;

// Each check returns the total and the first few rows. `severity` says how the dashboard colours it when count > 0.
const CHECKS = [
  {
    key: "agreement_expiring_30", group: "Agreements", severity: "amber", label: "Agreements ending in the next 30 days",
    sql: `SELECT a.id::text AS id, a.legal_name AS name, 'ends ' || to_char(ag.expires_at, 'DD Mon YYYY') AS detail
          FROM ${AGREEMENT_AGENT} WHERE ag.status = 'active' AND ag.expires_at::date >= ${TODAY} AND ag.expires_at::date <= ${TODAY} + 30
          ORDER BY ag.expires_at`,
  },
  {
    key: "agreement_expired_active", group: "Agreements", severity: "red", label: "Active agents whose agreement has ended",
    sql: `SELECT a.id::text AS id, a.legal_name AS name, 'ended ' || to_char(ag.expires_at, 'DD Mon YYYY') AS detail
          FROM ${AGREEMENT_AGENT} WHERE ag.status = 'active' AND ag.expires_at::date < ${TODAY} AND a.status IN ('active','under_review','onboarding')
          ORDER BY ag.expires_at`,
  },
  {
    key: "ack_overdue", group: "Agent applications", severity: "red", label: "Applications not acknowledged in time",
    sql: `SELECT a.id::text AS id, a.legal_name AS name, 'due ' || to_char(a.ack_due_date, 'DD Mon YYYY') AS detail
          FROM agents a WHERE a.deleted_at IS NULL AND a.status IN ('applied','due_diligence') AND a.ack_sent_at IS NULL AND a.ack_due_date < ${TODAY}
          ORDER BY a.ack_due_date`,
  },
  {
    key: "decision_overdue", group: "Agent applications", severity: "red", label: "Agent decisions past the 10 working-day time",
    sql: `SELECT a.id::text AS id, a.legal_name AS name, 'due ' || to_char(a.decision_due_date, 'DD Mon YYYY') AS detail
          FROM agents a WHERE a.deleted_at IS NULL AND a.status IN ('applied','due_diligence') AND a.decision_due_date < ${TODAY}
          ORDER BY a.decision_due_date`,
  },
  {
    key: "tasks_overdue_regulatory", group: "Tasks", severity: "red", label: "Regulatory tasks overdue (PRISMS, ASQAnet, website)",
    sql: `SELECT t.id::text AS id, t.title AS name, COALESCE(a.legal_name, 'No agent') || ' - due ' || to_char(t.due_date, 'DD Mon YYYY') AS detail, a.id::text AS agent_id
          FROM coms_tasks t LEFT JOIN agents a ON a.id = t.agent_id
          WHERE t.deleted_at IS NULL AND t.status = 'open' AND t.category = 'regulatory' AND t.due_date < ${TODAY} ORDER BY t.due_date`,
  },
  {
    key: "tasks_overdue_other", group: "Tasks", severity: "amber", label: "Other tasks overdue",
    sql: `SELECT t.id::text AS id, t.title AS name, COALESCE(a.legal_name, 'No agent') || ' - due ' || to_char(t.due_date, 'DD Mon YYYY') AS detail, a.id::text AS agent_id
          FROM coms_tasks t LEFT JOIN agents a ON a.id = t.agent_id
          WHERE t.deleted_at IS NULL AND t.status = 'open' AND t.category <> 'regulatory' AND t.due_date < ${TODAY} ORDER BY t.due_date`,
  },
  {
    key: "induction_missing", group: "Agents", severity: "amber", label: "Induction not recorded 30 days after onboarding started",
    sql: `SELECT a.id::text AS id, a.legal_name AS name, 'onboarding since ' || to_char(a.status_changed_at, 'DD Mon YYYY') AS detail
          FROM agents a WHERE a.deleted_at IS NULL AND a.status IN ('onboarding','active') AND a.induction_recorded_at IS NULL
            AND a.status_changed_at < now() - interval '30 days' ORDER BY a.status_changed_at`,
  },
  {
    key: "monitoring_due", group: "Agents", severity: "amber", label: "Active agents with no monitoring review in 6 months",
    sql: `SELECT a.id::text AS id, a.legal_name AS name,
                 COALESCE('last review ' || to_char(m.last_at, 'DD Mon YYYY'), 'never reviewed') AS detail
          FROM agents a LEFT JOIN LATERAL (SELECT max(completed_at) AS last_at FROM agent_monitoring_reviews r WHERE r.agent_id = a.id AND r.completed_at IS NOT NULL) m ON true
          WHERE a.deleted_at IS NULL AND a.status = 'active' AND COALESCE(m.last_at, a.status_changed_at) < now() - interval '6 months'
          ORDER BY COALESCE(m.last_at, a.status_changed_at)`,
  },
  {
    key: "contact_overdue", group: "Agents", severity: "amber", label: "Agents not contacted within their agreed cadence",
    sql: `SELECT a.id::text AS id, a.legal_name AS name,
                 COALESCE('last contact ' || to_char(a.last_contact_at, 'DD Mon YYYY'), 'never contacted') || ' (every ' || a.contact_cadence_days || ' days)' AS detail
          FROM agents a WHERE a.deleted_at IS NULL AND a.status = 'active' AND a.contact_cadence_days IS NOT NULL
            AND COALESCE(a.last_contact_at, a.status_changed_at) < now() - (a.contact_cadence_days || ' days')::interval
          ORDER BY COALESCE(a.last_contact_at, a.status_changed_at)`,
  },
  {
    key: "corrective_overdue", group: "Agents", severity: "red", label: "Corrective actions past their due date",
    sql: `SELECT c.id::text AS id, a.legal_name AS name, 'due ' || to_char(c.due_date, 'DD Mon YYYY') AS detail, a.id::text AS agent_id
          FROM agent_corrective_actions c JOIN agents a ON a.id = c.agent_id
          WHERE a.deleted_at IS NULL AND c.status = 'sent' AND c.due_date < ${TODAY} ORDER BY c.due_date`,
  },
  {
    key: "high_risk", group: "Agents", severity: "info", label: "Active agents rated high risk",
    sql: `SELECT a.id::text AS id, a.legal_name AS name, COALESCE(a.country, '') AS detail
          FROM agents a WHERE a.deleted_at IS NULL AND a.status IN ('active','under_review') AND a.risk_rating = 'high' ORDER BY a.legal_name`,
  },
  {
    key: "students_overdue", group: "Student applications", severity: "red", label: "Student applications past the 5 working-day time",
    sql: `SELECT s.id::text AS id, s.ref_no || ' - ' || s.student_given_names || ' ' || s.student_surname AS name, 'due ' || to_char(s.assessment_due, 'DD Mon YYYY') AS detail, 'app' AS kind
          FROM student_applications s WHERE s.deleted_at IS NULL AND s.status IN ('received','under_review','info_requested') AND s.assessment_due < ${TODAY}
          ORDER BY s.assessment_due`,
  },
  {
    key: "students_due_soon", group: "Student applications", severity: "amber", label: "Student applications due within 2 days",
    sql: `SELECT s.id::text AS id, s.ref_no || ' - ' || s.student_given_names || ' ' || s.student_surname AS name, 'due ' || to_char(s.assessment_due, 'DD Mon YYYY') AS detail, 'app' AS kind
          FROM student_applications s WHERE s.deleted_at IS NULL AND s.status IN ('received','under_review','info_requested')
            AND s.assessment_due >= ${TODAY} AND s.assessment_due <= ${TODAY} + 2 ORDER BY s.assessment_due`,
  },
  {
    key: "uploads_blocked", group: "Security", severity: "info", label: "Uploads blocked by the virus check (last 30 days)",
    sql: `SELECT l.id::text AS id, COALESCE(l.metadata->>'reason', 'blocked') AS name, to_char(l.created_at AT TIME ZONE '${TZ}', 'DD Mon YYYY HH24:MI') AS detail
          FROM audit_logs l WHERE l.action = 'upload.blocked' AND l.created_at > now() - interval '30 days' ORDER BY l.created_at DESC`,
    noLink: true,
  },
  {
    key: "staff_without_mfa", group: "Security", severity: "info", label: "Staff accounts without two-step sign-in",
    sql: `SELECT u.id::text AS id, u.first_name || ' ' || u.last_name AS name, u.role AS detail
          FROM users u WHERE u.status = 'active' AND u.role NOT IN ('agent','student','teacher') AND u.mfa_enabled_at IS NULL ORDER BY u.last_name`,
    noLink: true,
  },
];

async function runCheck(c) {
  const rows = (await query(`SELECT *, COUNT(*) OVER()::int AS total FROM (${c.sql}) x LIMIT ${LIMIT}`)).rows;
  let total = rows[0]?.total || 0;
  if (!rows.length) total = 0;
  const items = rows.map((r) => ({
    id: r.id, name: r.name, detail: r.detail,
    link: c.noLink ? null : r.kind === "app" ? APP_LINK(r.id) : r.agent_id ? AGENT_LINK(r.agent_id) : c.group === "Tasks" ? "/coms/tasks" : AGENT_LINK(r.id),
  }));
  return { key: c.key, group: c.group, label: c.label, count: total, severity: total === 0 ? "ok" : c.severity, items };
}

async function compliance() {
  await settings.ensureFresh();
  const checks = await Promise.all(CHECKS.map(runCheck));
  const agents = Object.fromEntries((await query(`SELECT status, COUNT(*)::int AS n FROM agents WHERE deleted_at IS NULL GROUP BY status`)).rows.map((r) => [r.status, r.n]));
  const staff = (await query(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE mfa_enabled_at IS NOT NULL)::int AS with_mfa FROM users WHERE status = 'active' AND role NOT IN ('agent','student','teacher')`)).rows[0];
  const files = (await query(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE scan_status = 'clean')::int AS scanned, COUNT(*) FILTER (WHERE scan_status IS NULL)::int AS unscanned FROM coms_files`)).rows[0];
  return {
    generated_at: new Date().toISOString(),
    red: checks.filter((c) => c.severity === "red").length,
    amber: checks.filter((c) => c.severity === "amber").length,
    agents_by_status: AGENT_STATUS.map((s) => ({ status: s, count: agents[s] || 0 })),
    security: { staff_total: staff.total, staff_with_mfa: staff.with_mfa, files_total: files.total, files_scanned: files.scanned, files_unscanned: files.unscanned },
    checks,
  };
}

// ---------- pipeline ----------
const validDate = (d) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null);

async function pipeline({ from, to } = {}) {
  from = validDate(from); to = validDate(to);
  const w = []; const v = [];
  if (from) { v.push(from); w.push(`(a.application_received_at AT TIME ZONE '${TZ}')::date >= $${v.length}`); }
  if (to) { v.push(to); w.push(`(a.application_received_at AT TIME ZONE '${TZ}')::date <= $${v.length}`); }
  const inRange = `a.deleted_at IS NULL AND a.application_received_at IS NOT NULL ${w.length ? "AND " + w.join(" AND ") : ""}`;

  const agents = (await query(
    `SELECT COUNT(*)::int AS applied,
            COUNT(*) FILTER (WHERE d.decision = 'approved')::int AS approved,
            COUNT(*) FILTER (WHERE d.decision = 'rejected' OR a.status = 'rejected')::int AS rejected,
            COUNT(*) FILTER (WHERE a.status = 'active')::int AS active_now,
            COUNT(*) FILTER (WHERE a.status IN ('applied','due_diligence'))::int AS in_progress,
            ROUND((AVG(EXTRACT(EPOCH FROM (d.decided_at - a.application_received_at)) / 86400) FILTER (WHERE d.decided_at IS NOT NULL))::numeric, 1) AS avg_days_to_decision,
            COUNT(*) FILTER (WHERE d.decided_at IS NOT NULL AND (d.decided_at AT TIME ZONE '${TZ}')::date <= a.decision_due_date)::int AS decided_on_time,
            COUNT(*) FILTER (WHERE d.decided_at IS NOT NULL)::int AS decided
       FROM agents a LEFT JOIN agent_due_diligence d ON d.agent_id = a.id WHERE ${inRange}`, v)).rows[0];

  const bySource = (await query(`SELECT COALESCE(NULLIF(a.source, ''), 'Not recorded') AS label, COUNT(*)::int AS applied, COUNT(*) FILTER (WHERE a.status = 'active')::int AS active
                                   FROM agents a WHERE ${inRange} GROUP BY 1 ORDER BY applied DESC LIMIT 12`, v)).rows.map((r) => ({ ...r, label: SOURCE_LABELS[r.label] || r.label }));
  const byCountry = (await query(`SELECT COALESCE(NULLIF(a.country, ''), 'Not recorded') AS label, COUNT(*)::int AS applied, COUNT(*) FILTER (WHERE a.status = 'active')::int AS active
                                    FROM agents a WHERE ${inRange} GROUP BY 1 ORDER BY applied DESC LIMIT 12`, v)).rows;
  const byMonth = (await query(`SELECT to_char((a.application_received_at AT TIME ZONE '${TZ}'), 'YYYY-MM') AS label, COUNT(*)::int AS applied, COUNT(*) FILTER (WHERE a.status = 'active')::int AS active
                                  FROM agents a WHERE ${inRange} GROUP BY 1 ORDER BY 1 DESC LIMIT 18`, v)).rows;
  const stages = Object.fromEntries((await query(`SELECT status, COUNT(*)::int AS n FROM agents WHERE deleted_at IS NULL GROUP BY status`)).rows.map((r) => [r.status, r.n]));

  // agents' own lead log (agent_leads)
  const lw = []; const lv = [];
  if (from) { lv.push(from); lw.push(`l.contact_date >= $${lv.length}`); }
  if (to) { lv.push(to); lw.push(`l.contact_date <= $${lv.length}`); }
  const lc = lw.length ? "WHERE " + lw.join(" AND ") : "";
  const leads = (await query(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE l.application_id IS NOT NULL)::int AS became_application FROM agent_leads l ${lc}`, lv)).rows[0];
  const leadOutcomes = (await query(`SELECT COALESCE(l.outcome, 'open') AS label, COUNT(*)::int AS n FROM agent_leads l ${lc} GROUP BY 1 ORDER BY n DESC`, lv)).rows;
  const topAgents = (await query(`SELECT a.legal_name AS label, COUNT(*)::int AS leads, COUNT(*) FILTER (WHERE l.application_id IS NOT NULL)::int AS applications
                                    FROM agent_leads l JOIN agents a ON a.id = l.agent_id ${lc} GROUP BY a.id, a.legal_name ORDER BY leads DESC LIMIT 10`, lv)).rows;

  const students = await require("./studentReportService").summary({ from, to });

  return {
    range: { from, to },
    agents: { ...agents, avg_days_to_decision: agents.avg_days_to_decision == null ? null : Number(agents.avg_days_to_decision), on_time_pct: agents.decided ? Math.round((agents.decided_on_time / agents.decided) * 100) : null },
    stages: AGENT_STATUS.map((s) => ({ status: s, count: stages[s] || 0 })),
    by_source: bySource, by_country: byCountry, by_month: byMonth,
    leads: { ...leads, outcomes: leadOutcomes, top_agents: topAgents },
    students: { total: students.total, overdue_now: students.overdue_now },
  };
}

// ---------- renewals ----------
const BUCKETS = [
  { key: "ended", label: "Ended", test: (d) => d < 0 },
  { key: "d30", label: "Next 30 days", test: (d) => d >= 0 && d <= 30 },
  { key: "d60", label: "31 to 60 days", test: (d) => d > 30 && d <= 60 },
  { key: "d90", label: "61 to 90 days", test: (d) => d > 60 && d <= 90 },
  { key: "d120", label: "91 to 120 days", test: (d) => d > 90 && d <= 120 },
  { key: "later", label: "More than 120 days", test: (d) => d > 120 },
];

async function renewalRows() {
  return (await query(
    `SELECT a.id::text AS agent_id, a.legal_name, a.country, a.status AS agent_status, a.tier, a.risk_rating,
            ag.id::text AS agreement_id, ag.effective_date, ag.expires_at::date AS expires_on,
            (ag.expires_at::date - ${TODAY})::int AS days_left,
            (SELECT t.status FROM coms_tasks t WHERE t.agent_id = a.id AND t.type = 'RENEWAL' AND t.deleted_at IS NULL ORDER BY t.created_at DESC LIMIT 1) AS renewal_task
       FROM ${AGREEMENT_AGENT}
      WHERE ag.status = 'active' AND ag.expires_at IS NOT NULL
      ORDER BY ag.expires_at, a.legal_name`)).rows;
}

async function renewals() {
  const rows = await renewalRows();
  const buckets = BUCKETS.map((b) => ({ key: b.key, label: b.label, count: rows.filter((r) => b.test(r.days_left)).length }));
  const months = {};
  for (const r of rows) {
    const k = String(r.expires_on instanceof Date ? r.expires_on.toISOString() : r.expires_on).slice(0, 7);
    months[k] = (months[k] || 0) + 1;
  }
  const high = rows.filter((r) => r.risk_rating === "high" && r.days_left <= 120).length;
  return {
    total: rows.length, buckets,
    by_month: Object.entries(months).sort().map(([month, count]) => ({ month, count })).slice(0, 18),
    high_risk_due: high,
    without_task: rows.filter((r) => r.days_left <= 120 && !r.renewal_task).length,
    rows: rows.filter((r) => r.days_left <= 365).map((r) => ({ ...r, expires_on: String(r.expires_on instanceof Date ? r.expires_on.toISOString() : r.expires_on).slice(0, 10) })),
  };
}

// ---------- CSV ----------
async function csv(type, range) {
  if (type === "renewals") {
    const r = await renewals();
    return toCsv(["Agent", "Country", "Agent status", "Tier", "Risk", "Agreement starts", "Agreement ends", "Days left", "Renewal task"],
      r.rows.map((x) => [x.legal_name, x.country, x.agent_status, x.tier, x.risk_rating, x.effective_date ? String(x.effective_date instanceof Date ? x.effective_date.toISOString() : x.effective_date).slice(0, 10) : "", x.expires_on, x.days_left, x.renewal_task || "none"]));
  }
  if (type === "compliance") {
    const c = await compliance();
    return toCsv(["Area", "Check", "Count", "Status", "Examples"],
      c.checks.map((k) => [k.group, k.label, k.count, k.severity, k.items.map((i) => `${i.name} (${i.detail})`).join("; ")]));
  }
  if (type === "pipeline") {
    const p = await pipeline(range);
    return toCsv(["Month", "Agents applied", "Now active"], p.by_month.map((m) => [m.label, m.applied, m.active]));
  }
  throw new AppError(400, "Unknown report.");
}

module.exports = { compliance, pipeline, renewals, csv, CHECKS };
