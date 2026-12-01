const { query } = require("../config/db");
const { toCsv } = require("../utils/csv");
const AppError = require("../utils/AppError");

const TZ = process.env.APP_TIMEZONE || "Australia/Melbourne";
const SUBMITTED_DAY = `(a.submitted_at AT TIME ZONE '${TZ}')::date`;
const DECIDED_DAY = `(a.decided_at AT TIME ZONE '${TZ}')::date`;

const AGG = `
  COUNT(*)::int AS submitted,
  COUNT(*) FILTER (WHERE a.decision = 'offer')::int AS offered,
  COUNT(*) FILTER (WHERE a.decision = 'not_offered')::int AS not_offered,
  COUNT(*) FILTER (WHERE a.status = 'coe_issued')::int AS coe_issued,
  COUNT(*) FILTER (WHERE a.status = 'withdrawn')::int AS withdrawn,
  COUNT(*) FILTER (WHERE a.status IN ('received','under_review','info_requested'))::int AS open,
  COUNT(*) FILTER (WHERE a.decided_at IS NOT NULL)::int AS decided,
  COUNT(*) FILTER (WHERE a.decided_at IS NOT NULL AND a.assessment_due IS NOT NULL AND ${DECIDED_DAY} <= a.assessment_due)::int AS on_time,
  ROUND((AVG(EXTRACT(EPOCH FROM (a.decided_at - a.submitted_at)) / 86400) FILTER (WHERE a.decided_at IS NOT NULL))::numeric, 1) AS avg_days,
  COUNT(*) FILTER (WHERE a.late_submission)::int AS late_submissions,
  COUNT(*) FILTER (WHERE a.possible_duplicate)::int AS duplicates`;

const GROUPS = {
  agent: { key: "ag.id::text", label: "ag.legal_name", extra: "ag.country", head: "Agent" },
  course: { key: "COALESCE(c.id::text, '-')", label: "COALESCE(c.code || ' ' || c.name, 'No course')", extra: "''", head: "Course" },
  campus: { key: "COALESCE(k.id::text, '-')", label: "COALESCE(k.name, 'No campus')", extra: "''", head: "Campus" },
  month: { key: `to_char(${SUBMITTED_DAY}, 'YYYY-MM')`, label: `to_char(${SUBMITTED_DAY}, 'YYYY-MM')`, extra: "''", head: "Month" },
};
const JOINS = `FROM student_applications a JOIN agents ag ON ag.id = a.agent_id LEFT JOIN courses c ON c.id = a.course_id LEFT JOIN campuses k ON k.id = a.campus_id`;

function where({ from, to }) {
  const w = ["a.deleted_at IS NULL", "a.status <> 'draft'", "a.submitted_at IS NOT NULL"];
  const v = [];
  if (from) { v.push(from); w.push(`${SUBMITTED_DAY} >= $${v.length}`); }
  if (to) { v.push(to); w.push(`${SUBMITTED_DAY} <= $${v.length}`); }
  return { clause: `WHERE ${w.join(" AND ")}`, v };
}
const pct = (r) => (r.decided ? Math.round((r.on_time / r.decided) * 100) : null);
const shape = (r) => ({ ...r, avg_days: r.avg_days == null ? null : Number(r.avg_days), on_time_pct: pct(r) });

async function summary(range) {
  const { clause, v } = where(range);
  const total = shape((await query(`SELECT ${AGG} ${JOINS} ${clause}`, v)).rows[0]);
  const groups = {};
  for (const [name, g] of Object.entries(GROUPS)) {
    const order = name === "month" ? "key DESC" : "submitted DESC, label";
    groups[name] = (await query(`SELECT ${g.key} AS key, ${g.label} AS label, ${g.extra} AS extra, ${AGG} ${JOINS} ${clause} GROUP BY 1, 2, 3 ORDER BY ${order} LIMIT 200`, v)).rows.map(shape);
  }
  const overdue = (await query(`SELECT COUNT(*)::int AS n FROM student_applications a WHERE a.deleted_at IS NULL AND a.status IN ('received','under_review','info_requested') AND a.assessment_due < (now() AT TIME ZONE '${TZ}')::date`)).rows[0].n;
  return { range: { from: range.from || null, to: range.to || null }, total, overdue_now: overdue, groups };
}

async function csv(group, range) {
  if (!GROUPS[group]) throw new AppError(400, "Unknown report.");
  const s = await summary(range);
  return toCsv(
    [GROUPS[group].head, "Submitted", "Offered", "Not offered", "CoE issued", "Withdrawn", "Still open", "Decided", "Decided on time", "On time %", "Average days to decision", "Late submissions", "Possible duplicates"],
    s.groups[group].map((r) => [r.label, r.submitted, r.offered, r.not_offered, r.coe_issued, r.withdrawn, r.open, r.decided, r.on_time, r.on_time_pct ?? "", r.avg_days ?? "", r.late_submissions, r.duplicates]),
  );
}

module.exports = { summary, csv };
