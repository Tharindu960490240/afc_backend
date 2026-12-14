// Commission rates that differ for each agent and change over time (Education Agent Agreement V3.2, Schedule 1).
// Three categories: onshore VET, ELICOS and offshore. A rate is valid for a date range. Rates are never edited or deleted:
// a new rate closes the one before it (the day before), and a mistake is cancelled with a reason. Every change is audited.
// Which rate applies to a student: the one in force on the date the student was enrolled (CoE date, else start date),
// so a later change never reaches back to students already enrolled (Schedule 1, clause (c)).
const AppError = require("../utils/AppError");
const { query, withTransaction } = require("../config/db");
const { COMMISSION_PERMS, STAFF_ROLES } = require("../const");
const audit = require("../repositories/auditRepo");

const CATEGORIES = ["onshore_vet", "elicos", "offshore"];
const LABELS = { onshore_vet: "Onshore VET", elicos: "ELICOS", offshore: "Offshore" };
const ymd = (d) => (d ? (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)) : null);
const addDay = (s, n) => { const d = new Date(`${s}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const shape = (r) => r && ({
  id: r.id, agent_id: r.agent_id, category: r.category, category_label: LABELS[r.category], rate_pct: Number(r.rate_pct),
  effective_from: ymd(r.effective_from), effective_to: ymd(r.effective_to), agreement_ref: r.agreement_ref || "", notes: r.notes || "",
  created_at: r.created_at, created_by_name: r.created_by_name || null, cancelled_at: r.cancelled_at || null, cancel_reason: r.cancel_reason || null,
  cancelled_by_name: r.cancelled_by_name || null,
});

const readCheck = (actor) => { if (!STAFF_ROLES.includes(actor.role)) throw new AppError(403, "You do not have permission to do that."); };
const writeCheck = (actor) => { if (!COMMISSION_PERMS.rates.includes(actor.role)) throw new AppError(403, "Only the Director, the CEO or an administrator can set commission rates."); };

async function agentExists(agentId, client) {
  const a = (await (client || { query }).query(`SELECT id, legal_name FROM agents WHERE id = $1 AND deleted_at IS NULL`, [agentId])).rows[0];
  if (!a) throw new AppError(404, "Agent not found.");
  return a;
}

// Is this VET student onshore or offshore? Staff can override on the student. Otherwise the application decides:
// studying in Australia with another provider, an Australian address or a visa already held means onshore; a student with no visa
// and no Australian address is offshore. If the application does not say, the student is treated as onshore (staff can change it).
function locationOf(app, facts) {
  if (facts && facts.location_override) return { value: facts.location_override, by: "staff" };
  const d = (app && app.data) || {};
  const au = (d.addresses || {}).australian || {};
  const hasAu = !!String(au.street || "").trim();
  const studying = (d.current_studies || {}).enrolled_elsewhere === true;
  const visa = (d.visa || {}).holds_visa;
  if (studying || hasAu || visa === true) return { value: "onshore", by: "application" };
  if (visa === false) return { value: "offshore", by: "application" };
  return { value: "onshore", by: "default" };
}
const categoryFor = (courseType, location) => (String(courseType || "VET").toUpperCase() === "ELICOS" ? "elicos" : location === "onshore" ? "onshore_vet" : "offshore");

// The rate in force on a date for one agent and category.
// Order: this agent's dated rate -> the rates recorded with the agreement (VET and ELICOS only) -> AFC's standard rate in settings.
// Returns { rate: number|null, source, row }. rate is null when nothing has been set (the offshore standard rate starts empty).
async function resolve(agent, category, onDate, defaults, client) {
  const db = client || { query };
  const date = onDate || new Date().toISOString().slice(0, 10);
  const row = (await db.query(
    `SELECT * FROM agent_commission_rates WHERE agent_id = $1 AND category = $2 AND cancelled_at IS NULL
        AND effective_from <= $3 AND (effective_to IS NULL OR effective_to >= $3)
      ORDER BY effective_from DESC, created_at DESC LIMIT 1`, [agent.id, category, date])).rows[0];
  if (row) return { rate: Number(row.rate_pct), source: "agent", row: shape(row) };
  const legacy = category === "elicos" ? agent.commission_elicos_pct : category === "onshore_vet" ? agent.commission_vet_pct : null;
  if (legacy !== null && legacy !== undefined) return { rate: Number(legacy), source: "agreement", row: null };
  const std = category === "elicos" ? defaults.elicos_pct : category === "onshore_vet" ? defaults.vet_pct : defaults.offshore_pct;
  if (std === null || std === undefined || std === "") return { rate: null, source: "none", row: null };
  return { rate: Number(std), source: "standard", row: null };
}

// All three rates for today (and the next change, if one is already booked), for the agent's own page and the staff summary.
async function current(agent, defaults, onDate) {
  const out = {};
  for (const c of CATEGORIES) {
    const r = await resolve(agent, c, onDate, defaults);
    const next = (await query(
      `SELECT rate_pct, effective_from FROM agent_commission_rates WHERE agent_id = $1 AND category = $2 AND cancelled_at IS NULL AND effective_from > $3
        ORDER BY effective_from LIMIT 1`, [agent.id, c, onDate || new Date().toISOString().slice(0, 10)])).rows[0];
    out[c] = { label: LABELS[c], rate: r.rate, source: r.source, from: r.row ? r.row.effective_from : null, to: r.row ? r.row.effective_to : null,
      next: next ? { rate: Number(next.rate_pct), from: ymd(next.effective_from) } : null };
  }
  return out;
}

async function list(actor, agentId) {
  readCheck(actor);
  await agentExists(agentId);
  const rows = (await query(
    `SELECT r.*, c.first_name || ' ' || c.last_name AS created_by_name, x.first_name || ' ' || x.last_name AS cancelled_by_name
       FROM agent_commission_rates r LEFT JOIN users c ON c.id = r.created_by LEFT JOIN users x ON x.id = r.cancelled_by
      WHERE r.agent_id = $1 ORDER BY r.category, r.effective_from DESC, r.created_at DESC`, [agentId])).rows;
  return { rates: rows.map(shape), categories: CATEGORIES.map((c) => ({ key: c, label: LABELS[c] })), can_edit: COMMISSION_PERMS.rates.includes(actor.role) };
}

// Adds a rate from a date. If a rate is running on that date it is closed the day before the new one starts.
// A new rate cannot start on or before the start date of an existing rate, so earlier history is never rewritten.
async function add(actor, agentId, body, ctx) {
  writeCheck(actor);
  const errors = {};
  if (!CATEGORIES.includes(body.category)) errors.category = "Choose a rate type";
  if (!(Number(body.rate_pct) >= 0 && Number(body.rate_pct) <= 100)) errors.rate_pct = "Enter a percentage from 0 to 100";
  if (!body.effective_from) errors.effective_from = "Choose the start date";
  if (body.effective_to && body.effective_from && body.effective_to < body.effective_from) errors.effective_to = "The end date must be after the start date";
  if (Object.keys(errors).length) throw new AppError(400, "Please check the highlighted fields.", { errors });
  const out = await withTransaction(async (client) => {
    await agentExists(agentId, client);
    await client.query(`SELECT id FROM agents WHERE id = $1 FOR UPDATE`, [agentId]);
    const rows = (await client.query(
      `SELECT * FROM agent_commission_rates WHERE agent_id = $1 AND category = $2 AND cancelled_at IS NULL ORDER BY effective_from`, [agentId, body.category])).rows;
    const from = body.effective_from; const to = body.effective_to || null;
    const closing = [];
    for (const r of rows) {
      const rFrom = ymd(r.effective_from); const rTo = ymd(r.effective_to);
      const overlaps = (!rTo || rTo >= from) && (!to || to >= rFrom);
      if (!overlaps) continue;
      if (rFrom >= from) throw new AppError(409, `There is already a ${LABELS[body.category]} rate starting on ${rFrom}. Choose a later start date, or cancel that rate first.`, { errors: { effective_from: "Clashes with an existing rate" } });
      closing.push(r);
    }
    for (const r of closing) {
      const newTo = addDay(from, -1);
      await client.query(`UPDATE agent_commission_rates SET effective_to = $2, closed_by = $3, closed_at = now() WHERE id = $1`, [r.id, newTo, actor.id]);
      // a rate that ran past the new one's end date is picked up again after it
      if (to && (!r.effective_to || ymd(r.effective_to) > to)) {
        await client.query(
          `INSERT INTO agent_commission_rates (agent_id, category, rate_pct, effective_from, effective_to, agreement_ref, notes, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [agentId, r.category, r.rate_pct, addDay(to, 1), ymd(r.effective_to), r.agreement_ref, `Continues after the ${LABELS[r.category]} rate that ran ${from} to ${to}`, actor.id]);
      }
    }
    const row = (await client.query(
      `INSERT INTO agent_commission_rates (agent_id, category, rate_pct, effective_from, effective_to, agreement_ref, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [agentId, body.category, Number(body.rate_pct), from, to, body.agreement_ref || null, body.notes || null, actor.id])).rows[0];
    await audit.log({ actorId: actor.id, action: "commission.rate_added", entityType: "agent", entityId: agentId,
      before: closing.length ? closing.map((r) => ({ category: r.category, rate_pct: Number(r.rate_pct), effective_from: ymd(r.effective_from), effective_to: ymd(r.effective_to) })) : null,
      after: { category: body.category, rate_pct: Number(body.rate_pct), effective_from: from, effective_to: to, agreement_ref: body.agreement_ref || null }, ...ctx }, client);
    return row;
  });
  return { ...(await list(actor, agentId)), added: shape(out) };
}

async function cancel(actor, agentId, rateId, reason, ctx) {
  writeCheck(actor);
  if (!String(reason || "").trim()) throw new AppError(400, "Please give the reason.", { errors: { reason: "Please give a reason" } });
  await withTransaction(async (client) => {
    const r = (await client.query(`SELECT * FROM agent_commission_rates WHERE id = $1 AND agent_id = $2 FOR UPDATE`, [rateId, agentId])).rows[0];
    if (!r) throw new AppError(404, "Rate not found.");
    if (r.cancelled_at) throw new AppError(409, "That rate is already cancelled.");
    const used = (await client.query(
      `SELECT count(*)::int AS n FROM commission_invoices i WHERE i.agent_id = $1 AND i.rate_category = $2 AND i.rate_source = 'agent'
          AND i.rate_pct = $3 AND i.rate_date >= $4 AND ($5::date IS NULL OR i.rate_date <= $5) AND i.status NOT IN ('rejected', 'cancelled')`,
      [agentId, r.category, r.rate_pct, r.effective_from, r.effective_to])).rows[0].n;
    if (used) throw new AppError(409, `${used} invoice${used === 1 ? " was" : "s were"} already worked out with this rate, so it cannot be cancelled. Add a new rate from a later date instead.`);
    await client.query(`UPDATE agent_commission_rates SET cancelled_at = now(), cancelled_by = $2, cancel_reason = $3 WHERE id = $1`, [rateId, actor.id, String(reason).trim()]);
    await audit.log({ actorId: actor.id, action: "commission.rate_cancelled", entityType: "agent", entityId: agentId,
      before: { category: r.category, rate_pct: Number(r.rate_pct), effective_from: ymd(r.effective_from), effective_to: ymd(r.effective_to) }, metadata: { reason: String(reason).trim() }, ...ctx }, client);
  });
  return list(actor, agentId);
}

// every agent with their rates today, for the overview table under Commission
async function overview(actor, defaults) {
  readCheck(actor);
  const agents = (await query(
    `SELECT id, legal_name, status, commission_vet_pct, commission_elicos_pct FROM agents
      WHERE deleted_at IS NULL AND status IN ('approved','onboarding','active','under_review') ORDER BY legal_name LIMIT 500`)).rows;
  const out = [];
  for (const a of agents) out.push({ agent_id: a.id, legal_name: a.legal_name, status: a.status, rates: await current(a, defaults) });
  return out;
}

module.exports = { CATEGORIES, LABELS, resolve, current, list, add, cancel, overview, locationOf, categoryFor };
