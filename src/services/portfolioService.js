// Phase 6: the student portfolio. Agents see their own students (current and past), read-only, with the attendance flag only.
// The data comes from Axcelerate every night. Until AFC gives access, staff load the same data from a CSV export.
// The portal never writes back to Axcelerate.
//
// Safety: an agent's request reads ONLY the view agent_student_portfolio_view, which has no sensitive column, and every
// query adds WHERE agent_id = <the signed-in agent>. The sensitive columns exist for staff in portfolio_students and are never selected for an agent.
const AppError = require("../utils/AppError");
const { query } = require("../config/db");
const { ROLES, STAFF_ROLES } = require("../const");
const audit = require("../repositories/auditRepo");
const agentRepo = require("../repositories/comsAgentRepo");

const IMPORT_ROLES = [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.COE_ADMIN, ROLES.COMPLIANCE];
const MAX_ROWS = 5000;
const ymd = (d) => (d ? (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)) : null);

// small CSV reader (quotes, commas and line breaks inside quotes)
function parseCsv(text) {
  const rows = []; let row = []; let cell = ""; let q = false;
  const s = String(text || "").replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && s[i + 1] === "\n") i++; row.push(cell); cell = ""; if (row.some((c) => c.trim() !== "")) rows.push(row); row = []; }
    else cell += ch;
  }
  row.push(cell); if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

const normHead = (h) => String(h || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
const ALIASES = {
  student_id: ["student_id", "studentid", "source_ref", "client_id", "id"],
  agent_id: ["agent_id", "agentid", "axcelerate_agent_id", "agent_axcelerate_id", "agent"],
  first_name: ["first_name", "firstname", "given_name", "given_names"],
  last_name: ["last_name", "lastname", "surname", "family_name"],
  course: ["course", "course_name", "qualification"],
  campus: ["campus", "location"],
  coe_number: ["coe_number", "coe", "coe_no"],
  coe_start: ["coe_start", "coe_start_date", "start_date", "course_start"],
  coe_end: ["coe_end", "coe_end_date", "end_date", "course_end"],
  status: ["status", "enrolment_status", "enrollment_status"],
  attendance: ["attendance", "attendance_pct", "attendance_percent", "attendance_percentage"],
  date_of_birth: ["date_of_birth", "dob", "birth_date"],
  passport_number: ["passport_number", "passport", "passport_no"],
  visa: ["visa", "visa_details", "visa_subclass"],
  address: ["address", "home_address"],
  email: ["email", "contact_email", "student_email"],
  phone: ["phone", "contact_phone", "mobile"],
};

const toDate = (v) => {
  const s = String(v || "").trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) { const d = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/); if (d) m = [null, d[3], d[2].padStart(2, "0"), d[1].padStart(2, "0")]; }
  if (!m) return undefined; // not a date
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const t = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== iso ? undefined : iso;
};
const toPct = (v) => {
  const s = String(v ?? "").trim().replace("%", "");
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : undefined;
};

async function importCsv(actor, text, ctx) {
  if (!IMPORT_ROLES.includes(actor.role)) throw new AppError(403, "You do not have permission to do that.");
  const rows = parseCsv(text);
  if (rows.length < 2) throw new AppError(400, "The file has no student rows.");
  if (rows.length - 1 > MAX_ROWS) throw new AppError(400, `The file has more than ${MAX_ROWS} rows. Split it into smaller files.`);
  const head = rows[0].map(normHead);
  const col = {};
  for (const [key, names] of Object.entries(ALIASES)) col[key] = head.findIndex((h) => names.includes(h));
  const missing = ["student_id", "agent_id", "first_name", "last_name"].filter((k) => col[k] < 0);
  if (missing.length) throw new AppError(400, `The file needs these columns: ${missing.join(", ")}.`);

  const agents = (await query(`SELECT id, lower(trim(axcelerate_agent_id)) AS ref FROM agents WHERE axcelerate_agent_id IS NOT NULL AND deleted_at IS NULL`)).rows;
  const byRef = new Map(agents.map((a) => [a.ref, a.id]));
  const log = (await query(`INSERT INTO axcelerate_sync_log (source, run_by) VALUES ('csv', $1) RETURNING id`, [actor.id])).rows[0];
  const stats = { records: 0, inserted: 0, updated: 0, skipped: 0 };
  const unmatched = new Map(); const bad = [];
  try {
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i]; const get = (k) => (col[k] >= 0 ? String(r[col[k]] ?? "").trim() : "");
      stats.records++;
      const ref = get("agent_id").toLowerCase();
      const agentId = byRef.get(ref);
      if (!get("student_id") || !get("first_name") || !get("last_name")) { stats.skipped++; bad.push({ row: i + 1, problem: "Missing student id or name" }); continue; }
      if (!agentId) { stats.skipped++; unmatched.set(ref || "(blank)", (unmatched.get(ref || "(blank)") || 0) + 1); continue; }
      const start = toDate(get("coe_start")); const end = toDate(get("coe_end")); const dob = toDate(get("date_of_birth")); const att = toPct(get("attendance"));
      if (start === undefined || end === undefined || dob === undefined) { stats.skipped++; bad.push({ row: i + 1, problem: "A date could not be read (use YYYY-MM-DD)" }); continue; }
      if (att === undefined) { stats.skipped++; bad.push({ row: i + 1, problem: "Attendance must be a number from 0 to 100" }); continue; }
      const res = await query(
        `INSERT INTO portfolio_students (agent_id, source_ref, first_name, last_name, course_name, campus, coe_number, coe_start, coe_end, enrolment_status, attendance_pct,
            date_of_birth, passport_number, visa_details, home_address, contact_email, contact_phone, synced_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17, now())
         ON CONFLICT (agent_id, source_ref) DO UPDATE SET first_name = $3, last_name = $4, course_name = $5, campus = $6, coe_number = $7, coe_start = $8, coe_end = $9,
            enrolment_status = $10, attendance_pct = $11, date_of_birth = $12, passport_number = $13, visa_details = $14, home_address = $15, contact_email = $16, contact_phone = $17, synced_at = now()
         RETURNING (xmax = 0) AS inserted`,
        [agentId, get("student_id"), get("first_name"), get("last_name"), get("course") || null, get("campus") || null, get("coe_number") || null, start, end, get("status") || null, att,
          dob, get("passport_number") || null, get("visa") || null, get("address") || null, get("email") || null, get("phone") || null]);
      if (res.rows[0].inserted) stats.inserted++; else stats.updated++;
    }
    await query(`UPDATE axcelerate_sync_log SET finished_at = now(), records = $2, inserted = $3, updated = $4, skipped = $5, unmatched = $6 WHERE id = $1`,
      [log.id, stats.records, stats.inserted, stats.updated, stats.skipped, JSON.stringify([...unmatched].map(([agent, rowsCount]) => ({ agent_id: agent, rows: rowsCount })))]);
  } catch (err) {
    await query(`UPDATE axcelerate_sync_log SET finished_at = now(), status = 'failed', error = $2 WHERE id = $1`, [log.id, String(err.message).slice(0, 300)]);
    throw err;
  }
  await audit.log({ actorId: actor.id, action: "portfolio.imported", entityType: "axcelerate_sync_log", entityId: log.id, metadata: stats, ...ctx });
  return { ...stats, unmatched: [...unmatched].map(([agent, count]) => ({ agent_id: agent, rows: count })), problems: bad.slice(0, 50) };
}

async function syncLog(actor) {
  if (!STAFF_ROLES.includes(actor.role)) throw new AppError(403, "You do not have permission to do that.");
  return (await query(`SELECT l.id, l.source, l.started_at, l.finished_at, l.records, l.inserted, l.updated, l.skipped, l.status, l.error, l.unmatched, u.first_name || ' ' || u.last_name AS run_by_name
                         FROM axcelerate_sync_log l LEFT JOIN users u ON u.id = l.run_by ORDER BY l.started_at DESC LIMIT 20`)).rows;
}

// ---------------------------------------------------------------- the agent's side (view only)
async function agentIdOf(user) {
  if (user.role !== ROLES.AGENT) throw new AppError(403, "Only education agents use this page.");
  const found = await agentRepo.findByPortalUser(user.id);
  if (!found) throw new AppError(404, "We could not find your agent record.");
  return found.id;
}
const SAFE = `id, first_name, last_name, course_name, campus, to_char(coe_start,'YYYY-MM-DD') AS coe_start, to_char(coe_end,'YYYY-MM-DD') AS coe_end, enrolment_status, attendance_flag, is_current`;

async function listMine(user, { status = "current" } = {}) {
  const agentId = await agentIdOf(user);
  const rows = (await query(`SELECT ${SAFE} FROM agent_student_portfolio_view WHERE agent_id = $1 AND is_current = $2 ORDER BY last_name, first_name`, [agentId, status !== "historical"])).rows;
  const last = (await query(`SELECT max(synced_at) AS at FROM agent_student_portfolio_view WHERE agent_id = $1`, [agentId])).rows[0];
  return { status: status === "historical" ? "historical" : "current", last_synced: last.at, students: rows };
}
async function summaryMine(user, id) {
  const agentId = await agentIdOf(user);
  const r = (await query(`SELECT ${SAFE} FROM agent_student_portfolio_view WHERE agent_id = $1 AND id = $2`, [agentId, id])).rows[0];
  if (!r) throw new AppError(404, "We could not find that student.");
  return r;
}

// staff can see exactly what one agent sees (to answer "why is my student missing?")
async function asAgent(actor, agentId) {
  if (!STAFF_ROLES.includes(actor.role)) throw new AppError(403, "You do not have permission to do that.");
  const a = (await query(`SELECT id, legal_name, axcelerate_agent_id FROM agents WHERE id = $1 AND deleted_at IS NULL`, [agentId])).rows[0];
  if (!a) throw new AppError(404, "Agent not found.");
  const rows = (await query(`SELECT ${SAFE} FROM agent_student_portfolio_view WHERE agent_id = $1 ORDER BY is_current DESC, last_name, first_name`, [agentId])).rows;
  return { agent: a, students: rows };
}

// the id Axcelerate uses for this agent, so the student list can be matched to the right agent
async function setAgentRef(actor, agentId, ref, ctx) {
  if (!IMPORT_ROLES.includes(actor.role)) throw new AppError(403, "You do not have permission to do that.");
  const value = String(ref || "").trim().slice(0, 60) || null;
  const a = (await query(`SELECT id, axcelerate_agent_id FROM agents WHERE id = $1 AND deleted_at IS NULL`, [agentId])).rows[0];
  if (!a) throw new AppError(404, "Agent not found.");
  if (value) {
    const taken = (await query(`SELECT 1 FROM agents WHERE lower(axcelerate_agent_id) = lower($1) AND id <> $2 AND deleted_at IS NULL`, [value, agentId])).rows[0];
    if (taken) throw new AppError(409, "Another agent already has this Axcelerate ID.", { errors: { axcelerate_agent_id: "Already used by another agent" } });
  }
  await query(`UPDATE agents SET axcelerate_agent_id = $2, updated_at = now() WHERE id = $1`, [agentId, value]);
  await audit.log({ actorId: actor.id, action: "agent.axcelerate_id_set", entityType: "agent", entityId: agentId, before: { axcelerate_agent_id: a.axcelerate_agent_id }, after: { axcelerate_agent_id: value }, ...ctx });
  return { axcelerate_agent_id: value };
}

module.exports = { setAgentRef, importCsv, syncLog, listMine, summaryMine, asAgent, parseCsv, ymd };
