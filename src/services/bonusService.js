// Phase 7: BonusConfig. Only AFC Authorised Staff can change a bonus (the flag the CEO or an administrator sets on a staff account).
// Every change is written to a log that cannot be edited or deleted. The default is no bonus.
const AppError = require("../utils/AppError");
const { query, withTransaction } = require("../config/db");
const { STAFF_ROLES } = require("../const");
const audit = require("../repositories/auditRepo");

const ymd = (d) => (d ? (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)) : null);
const shape = (r) => r && ({
  agent_id: r.agent_id, enabled: r.enabled, bonus_type: r.bonus_type, bonus_value: Number(r.bonus_value), effective_date: ymd(r.effective_date), expiry_date: ymd(r.expiry_date),
  authorised_by: r.authorised_by, authorised_by_name: r.authorised_by_name || null, notes: r.notes || "", updated_at: r.updated_at,
});
const EMPTY = (agentId) => ({ agent_id: agentId, enabled: false, bonus_type: "percentage", bonus_value: 0, effective_date: null, expiry_date: null, authorised_by: null, authorised_by_name: null, notes: "", updated_at: null });

const readCheck = (actor) => { if (!STAFF_ROLES.includes(actor.role)) throw new AppError(403, "You do not have permission to do that."); };

async function agentExists(agentId) {
  const a = (await query(`SELECT id, legal_name FROM agents WHERE id = $1 AND deleted_at IS NULL`, [agentId])).rows[0];
  if (!a) throw new AppError(404, "Agent not found.");
  return a;
}

async function get(actor, agentId) {
  readCheck(actor);
  await agentExists(agentId);
  const r = (await query(`SELECT b.*, u.first_name || ' ' || u.last_name AS authorised_by_name FROM agent_bonus_config b LEFT JOIN users u ON u.id = b.authorised_by WHERE b.agent_id = $1`, [agentId])).rows[0];
  return { ...(shape(r) || EMPTY(agentId)), can_edit: !!actor.is_authorised_staff };
}

async function set(actor, agentId, body, ctx) {
  if (!actor.is_authorised_staff) throw new AppError(403, "Only AFC Authorised Staff can change a bonus.");
  await agentExists(agentId);
  const errors = {};
  if (body.enabled) {
    if (!(Number(body.bonus_value) > 0)) errors.bonus_value = "Enter a bonus greater than zero";
    if (body.bonus_type === "percentage" && Number(body.bonus_value) > 100) errors.bonus_value = "A percentage cannot be more than 100";
    if (!body.effective_date) errors.effective_date = "Choose the start date";
    if (!body.expiry_date) errors.expiry_date = "A bonus is temporary: choose when it ends";
    if (body.effective_date && body.expiry_date && body.expiry_date < body.effective_date) errors.expiry_date = "The end date must be after the start date";
  }
  if (Object.keys(errors).length) throw new AppError(400, "Please check the highlighted fields.", { errors });
  const next = {
    enabled: !!body.enabled, bonus_type: body.bonus_type, bonus_value: Number(body.bonus_value) || 0,
    effective_date: body.effective_date || null, expiry_date: body.expiry_date || null, notes: body.notes || "",
  };
  await withTransaction(async (client) => {
    const before = (await client.query(`SELECT enabled, bonus_type, bonus_value, effective_date, expiry_date, notes FROM agent_bonus_config WHERE agent_id = $1 FOR UPDATE`, [agentId])).rows[0];
    const was = before && { enabled: before.enabled, bonus_type: before.bonus_type, bonus_value: Number(before.bonus_value), effective_date: ymd(before.effective_date), expiry_date: ymd(before.expiry_date), notes: before.notes || "" };
    await client.query(
      `INSERT INTO agent_bonus_config (agent_id, enabled, bonus_type, bonus_value, effective_date, expiry_date, authorised_by, notes, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now())
       ON CONFLICT (agent_id) DO UPDATE SET enabled = $2, bonus_type = $3, bonus_value = $4, effective_date = $5, expiry_date = $6, authorised_by = $7, notes = $8, updated_at = now()`,
      [agentId, next.enabled, next.bonus_type, next.bonus_value, next.effective_date, next.expiry_date, actor.id, next.notes]);
    await client.query(`INSERT INTO agent_bonus_config_audit (agent_id, changed_by, before, after) VALUES ($1,$2,$3,$4)`, [agentId, actor.id, was ? JSON.stringify(was) : null, JSON.stringify(next)]);
    await audit.log({ actorId: actor.id, action: "bonus.config_changed", entityType: "agent", entityId: agentId, before: was, after: next, ...ctx }, client);
  });
  return get(actor, agentId);
}

async function history(actor, agentId) {
  readCheck(actor);
  await agentExists(agentId);
  return (await query(
    `SELECT a.id, a.changed_at, a.before, a.after, u.first_name || ' ' || u.last_name AS changed_by_name
       FROM agent_bonus_config_audit a LEFT JOIN users u ON u.id = a.changed_by WHERE a.agent_id = $1 ORDER BY a.changed_at DESC`, [agentId])).rows;
}

// every agent with a bonus set up, for the overview list
async function overview(actor) {
  readCheck(actor);
  return (await query(
    `SELECT a.id AS agent_id, a.legal_name, b.enabled, b.bonus_type, b.bonus_value, to_char(b.effective_date,'YYYY-MM-DD') AS effective_date, to_char(b.expiry_date,'YYYY-MM-DD') AS expiry_date
       FROM agents a LEFT JOIN agent_bonus_config b ON b.agent_id = a.id
      WHERE a.deleted_at IS NULL AND a.status IN ('approved','onboarding','active','under_review') ORDER BY a.legal_name LIMIT 500`)).rows;
}

module.exports = { get, set, history, overview };
