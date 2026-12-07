// Phase 8: the agent's answer to the 6-monthly monitoring enquiry, and termination notices (standard: 10 working days; immediate: the CEO signs off).
// The wording AFC has not supplied yet is a default here and can be changed in the "termination" and "monitoring_enquiry" settings.
const AppError = require("../utils/AppError");
const env = require("../config/env");
const { query, withTransaction } = require("../config/db");
const { ROLES, STAFF_ROLES, TERMINATION_PERMS, IMMEDIATE_GROUNDS } = require("../const");
const settings = require("./settingsService");
const calendar = require("./calendarService");
const email = require("./emailService");
const audit = require("../repositories/auditRepo");
const taskRepo = require("../repositories/taskRepo");
const agentRepo = require("../repositories/comsAgentRepo");

const need = (actor, perm) => { if (!TERMINATION_PERMS[perm].includes(actor.role)) throw new AppError(403, "You do not have permission to do that."); };
const link = (path) => `${env.frontendUrl}${path}`;
const ymd = (d) => (d ? (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)) : null);
const portalUsers = async (agentId) =>
  (await query(`SELECT u.email, u.first_name FROM agent_persons p JOIN users u ON u.id = p.portal_user_id WHERE p.agent_id = $1 AND p.deleted_at IS NULL AND u.status = 'active'`, [agentId])).rows;

async function agentOf(user) {
  if (user.role !== ROLES.AGENT) throw new AppError(403, "Only education agents use this page.");
  const found = await agentRepo.findByPortalUser(user.id);
  if (!found) throw new AppError(404, "We could not find your agent record.");
  return found.id;
}

// ================================================================ monitoring enquiry
const DEFAULT_QUESTIONS = ["How many student applications have you submitted in the last 6 months?", "How many of those students enrolled?", "Have you had any complaints from students or any compliance problems?", "Have you given any student advice about visas or immigration?", "What help do you need from AFC?"];
const enquiryCfg = () => {
  const c = { due_days: 14, ...(settings.value("monitoring_enquiry", {}) || {}) };
  return { ...c, questions: Array.isArray(c.questions) && c.questions.length ? c.questions : DEFAULT_QUESTIONS };
};
const SELECT_ENQ = `SELECT e.id, e.agent_id, e.questions, e.answers, to_char(e.due_on,'YYYY-MM-DD') AS due_on, e.sent_at, e.responded_at, a.legal_name AS agent_name, (e.due_on - current_date) AS days_left
                      FROM monitoring_enquiries e JOIN agents a ON a.id = e.agent_id`;

async function sendEnquiry(actor, agentId, body = {}, ctx) {
  need(actor, "enquiry");
  const a = await agentRepo.findById(agentId);
  if (!a || a.deleted_at) throw new AppError(404, "Agent not found.");
  if (!["onboarding", "active", "under_review"].includes(a.status)) throw new AppError(409, "A monitoring enquiry can only be sent to a current agent.");
  if ((await query(`SELECT 1 FROM monitoring_enquiries WHERE agent_id = $1 AND responded_at IS NULL`, [agentId])).rows[0]) throw new AppError(409, "An enquiry is already waiting for this agent's answer.");
  const c = enquiryCfg();
  const texts = (body.questions && body.questions.length ? body.questions : c.questions).map((t) => String(t).trim()).filter(Boolean);
  if (!texts.length) throw new AppError(400, "Add at least one question.");
  const questions = texts.map((text, i) => ({ id: `q${i + 1}`, text }));
  const dueOn = calendar.addDays(calendar.localDate(), Number(body.due_days || c.due_days));
  const row = (await query(`INSERT INTO monitoring_enquiries (agent_id, questions, sent_by, due_on) VALUES ($1,$2,$3,$4) RETURNING id`, [agentId, JSON.stringify(questions), actor.id, dueOn])).rows[0];
  await audit.log({ actorId: actor.id, action: "monitoring.enquiry_sent", entityType: "agent", entityId: agentId, metadata: { enquiry_id: row.id, due_on: dueOn }, ...ctx });
  for (const u of await portalUsers(agentId)) email.sendNotice({ to: u.email, firstName: u.first_name, subject: "AFC monitoring enquiry: please answer by " + dueOn, title: "Monitoring enquiry",
    paragraphs: ["AFC reviews every agent every 6 months. Please answer a few short questions in the portal.", `Please reply by **${dueOn}**.`], link: link("/agent/monitoring"), linkText: "Answer the enquiry" }).catch(() => {});
  return (await query(`${SELECT_ENQ} WHERE e.id = $1`, [row.id])).rows[0];
}

async function enquiriesFor(actor, agentId) {
  if (!STAFF_ROLES.includes(actor.role)) throw new AppError(403, "You do not have permission to do that.");
  return (await query(`${SELECT_ENQ} WHERE e.agent_id = $1 ORDER BY e.sent_at DESC`, [agentId])).rows;
}
async function enquiriesMine(user) {
  const agentId = await agentOf(user);
  return (await query(`${SELECT_ENQ} WHERE e.agent_id = $1 ORDER BY e.sent_at DESC`, [agentId])).rows;
}
async function answerEnquiry(user, id, answers, ctx) {
  const agentId = await agentOf(user);
  const e = (await query(`SELECT * FROM monitoring_enquiries WHERE id = $1 AND agent_id = $2`, [id, agentId])).rows[0];
  if (!e) throw new AppError(404, "We could not find that enquiry.");
  if (e.responded_at) throw new AppError(409, "This enquiry has already been answered.");
  const byId = new Map((answers || []).map((a) => [a.id, String(a.answer || "").trim()]));
  const errors = {};
  for (const q of e.questions) if (!byId.get(q.id)) errors[q.id] = "Please answer this question";
  if (Object.keys(errors).length) throw new AppError(400, "Please answer every question.", { errors });
  const full = e.questions.map((q) => ({ id: q.id, text: q.text, answer: byId.get(q.id).slice(0, 2000) }));
  await query(`UPDATE monitoring_enquiries SET answers = $2, responded_by = $3, responded_at = now() WHERE id = $1`, [id, JSON.stringify(full), user.id]);
  await audit.log({ actorId: user.id, action: "monitoring.enquiry_answered", entityType: "agent", entityId: agentId, metadata: { enquiry_id: id }, ...ctx });
  const agent = await agentRepo.findById(agentId);
  for (const u of await taskRepo.usersWithRoles([ROLES.MARKETING, ROLES.DIRECTOR])) email.sendNotice({ to: u.email, firstName: u.first_name, subject: `${agent.legal_name} answered the monitoring enquiry`, title: "Monitoring enquiry answered",
    paragraphs: [`**${agent.legal_name}** answered the 6-monthly monitoring enquiry. Please use the answers in the monitoring form.`], link: link(`/coms/agents/${agentId}`), linkText: "Open the agent" }).catch(() => {});
  return (await query(`${SELECT_ENQ} WHERE e.id = $1`, [id])).rows[0];
}
async function runEnquiryReminders() {
  const rows = (await query(`${SELECT_ENQ} WHERE e.responded_at IS NULL AND e.reminded_at IS NULL AND e.due_on < current_date`)).rows;
  for (const e of rows) {
    for (const u of await portalUsers(e.agent_id)) email.sendNotice({ to: u.email, firstName: u.first_name, subject: "Reminder: AFC monitoring enquiry", title: "Monitoring enquiry reminder", paragraphs: [`The monitoring enquiry was due on **${e.due_on}**. Please answer it as soon as you can.`], link: link("/agent/monitoring"), linkText: "Answer the enquiry" }).catch(() => {});
    for (const u of await taskRepo.usersWithRoles([ROLES.MARKETING])) email.sendNotice({ to: u.email, firstName: u.first_name, subject: `Monitoring enquiry overdue: ${e.agent_name}`, title: "Monitoring enquiry overdue", paragraphs: [`**${e.agent_name}** has not answered the enquiry that was due on ${e.due_on}.`], link: link(`/coms/agents/${e.agent_id}`), linkText: "Open the agent" }).catch(() => {});
    await query(`UPDATE monitoring_enquiries SET reminded_at = now() WHERE id = $1`, [e.id]);
  }
  return rows.length;
}

// ================================================================ termination
const termCfg = () => ({ notice_working_days: 10, standard_text: "", immediate_text: "", after_text: "", ...(settings.value("termination", {}) || {}) });
const fill = (text, v) => String(text).replace(/\{\{(\w+)\}\}/g, (m, k) => (v[k] !== undefined ? v[k] : m));
const DEFAULT_STANDARD = "Dear {{agent}},\n\nThis letter is written notice that the Education Agent Agreement between {{agent}} and the Australian Federation College will end on {{ends_on}}, which is {{days}} working days from {{given_on}}.\n\nUntil that date the agreement continues. Reason: {{reason}}\n\nPlease contact AFC if you have any questions.";
const DEFAULT_IMMEDIATE = "Dear {{agent}},\n\nThe Education Agent Agreement between {{agent}} and the Australian Federation College is terminated with immediate effect.\n\nGround for termination: {{grounds}}\n\nReason: {{reason}}\n\nYour access to the AFC agent portal has ended.";
const DEFAULT_AFTER = "After the agreement ends you must stop using AFC's marketing materials straight away. Your confidentiality obligations continue for 12 months. AFC keeps its records for 7 years.";

const SELECT_TERM = `SELECT t.id, t.agent_id, t.kind, t.given_by, t.grounds, t.reason, to_char(t.notice_given_on,'YYYY-MM-DD') AS notice_given_on, to_char(t.notice_ends_on,'YYYY-MM-DD') AS notice_ends_on,
  t.letter_text, t.status, t.requested_by, t.approved_by, t.completed_at, t.withdrawn_reason, t.created_at, a.legal_name AS agent_name, (t.notice_ends_on - current_date) AS days_left
  FROM agent_terminations t JOIN agents a ON a.id = t.agent_id`;

async function execute(actor, termination, ctx) {
  // the same status change staff already use, so the agent's logins stop at once and the PRISMS, ASQAnet and website tasks are created
  const agents = require("./comsAgentService");
  await agents.changeStatus(actor, termination.agent_id, { status: "terminated", reason: `${termination.kind === "immediate" ? "Immediate" : "Standard"} termination: ${termination.reason}` }, ctx || {});
  await query(`UPDATE agent_terminations SET status = 'completed', completed_at = now() WHERE id = $1`, [termination.id]);
  const text = (termCfg().after_text || "").trim() || DEFAULT_AFTER;
  const agent = await agentRepo.findById(termination.agent_id);
  if (agent && agent.email) email.sendNotice({ to: agent.email, firstName: agent.legal_name, subject: "Your AFC agent agreement has ended", title: "Agreement ended", paragraphs: [`The Education Agent Agreement with **${agent.legal_name}** has ended.`, text] }).catch(() => {});
}

async function giveNotice(actor, agentId, body, ctx) {
  need(actor, "notice");
  const a = await agentRepo.findById(agentId);
  if (!a || a.deleted_at) throw new AppError(404, "Agent not found.");
  if (!["approved", "onboarding", "active", "under_review", "suspended"].includes(a.status)) throw new AppError(409, "This agent's agreement cannot be ended from its current status.");
  if ((await query(`SELECT 1 FROM agent_terminations WHERE agent_id = $1 AND status = 'pending'`, [agentId])).rows[0]) throw new AppError(409, "A termination is already in progress for this agent.");
  const c = termCfg();
  const today = calendar.localDate();
  const kind = body.kind;
  const givenOn = body.notice_given_on || today;
  if (givenOn > today) throw new AppError(400, "The notice date cannot be in the future.", { errors: { notice_given_on: "Choose today or an earlier date" } });
  if (kind === "immediate") {
    if (body.given_by !== "afc") throw new AppError(400, "Only AFC can end the agreement with immediate effect.");
    if (!IMMEDIATE_GROUNDS[body.grounds]) throw new AppError(400, "Choose the ground for immediate termination.", { errors: { grounds: "Choose a ground" } });
  }
  const endsOn = kind === "immediate" ? today : await calendar.addBusinessDays(givenOn, Number(c.notice_working_days));
  const v = { agent: a.legal_name, ends_on: endsOn, given_on: givenOn, days: c.notice_working_days, reason: body.reason, grounds: IMMEDIATE_GROUNDS[body.grounds] || "" };
  const letter = (body.letter_text && body.letter_text.trim()) || fill(kind === "immediate" ? (c.immediate_text || DEFAULT_IMMEDIATE) : (c.standard_text || DEFAULT_STANDARD), v);
  const ceoNow = kind === "immediate" && TERMINATION_PERMS.immediate.includes(actor.role);
  const row = (await query(
    `INSERT INTO agent_terminations (agent_id, kind, given_by, grounds, reason, notice_given_on, notice_ends_on, letter_text, requested_by, approved_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [agentId, kind, body.given_by, body.grounds || null, body.reason, givenOn, endsOn, letter, actor.id, kind === "standard" || ceoNow ? actor.id : null])).rows[0];
  await audit.log({ actorId: actor.id, action: "termination.recorded", entityType: "agent", entityId: agentId, metadata: { kind, given_by: body.given_by, ends_on: endsOn, grounds: body.grounds || null }, ...ctx });

  if (kind === "immediate") {
    if (ceoNow) await execute(actor, { id: row.id, agent_id: agentId, kind, reason: body.reason }, ctx);
    else for (const u of await taskRepo.usersWithRoles([ROLES.CEO])) email.sendNotice({ to: u.email, firstName: u.first_name, subject: `Immediate termination needs your sign-off: ${a.legal_name}`, title: "Immediate termination: sign-off needed",
      paragraphs: [`Staff asked to end the agreement with **${a.legal_name}** with immediate effect. Ground: ${IMMEDIATE_GROUNDS[body.grounds]}.`, `Reason: ${body.reason}`], link: link(`/coms/agents/${agentId}`), linkText: "Open the agent" }).catch(() => {});
  } else if (body.given_by === "afc") {
    for (const u of await portalUsers(agentId)) email.sendNotice({ to: u.email, firstName: u.first_name, subject: "Notice that your AFC agent agreement will end", title: "Notice of termination", paragraphs: letter.split(/\n{2,}/).map((p) => p.replace(/\n/g, " ")), link: link("/agent"), linkText: "Open the portal" }).catch(() => {});
  } else {
    for (const u of await taskRepo.usersWithRoles([ROLES.DIRECTOR, ROLES.CEO])) email.sendNotice({ to: u.email, firstName: u.first_name, subject: `${a.legal_name} gave notice to end the agreement`, title: "Agent gave notice", paragraphs: [`**${a.legal_name}** gave notice. The agreement ends on **${endsOn}**.`, `Reason: ${body.reason}`], link: link(`/coms/agents/${agentId}`), linkText: "Open the agent" }).catch(() => {});
  }
  return (await query(`${SELECT_TERM} WHERE t.id = $1`, [row.id])).rows[0];
}

async function approveImmediate(actor, id, ctx) {
  need(actor, "immediate");
  const t = (await query(`SELECT * FROM agent_terminations WHERE id = $1`, [id])).rows[0];
  if (!t) throw new AppError(404, "Termination not found.");
  if (t.status !== "pending" || t.kind !== "immediate") throw new AppError(409, "There is nothing to approve.");
  if (t.requested_by && Number(t.requested_by) === Number(actor.id)) throw new AppError(403, "Someone else must give the final sign-off.");
  await query(`UPDATE agent_terminations SET approved_by = $2 WHERE id = $1`, [id, actor.id]);
  await audit.log({ actorId: actor.id, action: "termination.approved", entityType: "agent", entityId: t.agent_id, metadata: { id }, ...ctx });
  await execute(actor, t, ctx);
  return (await query(`${SELECT_TERM} WHERE t.id = $1`, [id])).rows[0];
}

async function withdraw(actor, id, reason, ctx) {
  need(actor, "notice");
  const r = (await query(`UPDATE agent_terminations SET status = 'withdrawn', withdrawn_by = $2, withdrawn_reason = $3 WHERE id = $1 AND status = 'pending' RETURNING agent_id`, [id, actor.id, reason])).rows[0];
  if (!r) throw new AppError(409, "Only a termination that has not happened yet can be withdrawn.");
  await audit.log({ actorId: actor.id, action: "termination.withdrawn", entityType: "agent", entityId: r.agent_id, metadata: { id, reason }, ...ctx });
  return (await query(`${SELECT_TERM} WHERE t.id = $1`, [id])).rows[0];
}

async function terminationsFor(actor, agentId) {
  if (!STAFF_ROLES.includes(actor.role)) throw new AppError(403, "You do not have permission to do that.");
  return (await query(`${SELECT_TERM} WHERE t.agent_id = $1 ORDER BY t.created_at DESC`, [agentId])).rows;
}
async function terminationList(actor) {
  if (!STAFF_ROLES.includes(actor.role)) throw new AppError(403, "You do not have permission to do that.");
  return (await query(`${SELECT_TERM} WHERE t.status = 'pending' ORDER BY t.notice_ends_on`)).rows;
}
const settingsView = () => ({ notice_working_days: termCfg().notice_working_days, standard_default: DEFAULT_STANDARD, immediate_default: DEFAULT_IMMEDIATE, grounds: IMMEDIATE_GROUNDS });

// daily: end the agreements whose notice has run out (the agent keeps access until then)
async function runDue() {
  const rows = (await query(`SELECT * FROM agent_terminations WHERE status = 'pending' AND approved_by IS NOT NULL AND notice_ends_on <= current_date`)).rows;
  let done = 0;
  for (const t of rows) {
    try { await execute({ id: null, role: ROLES.ADMIN }, t, {}); done++; }
    catch (err) { console.error("termination could not be completed:", t.id, err.message); }
  }
  return done;
}

module.exports = { sendEnquiry, enquiriesFor, enquiriesMine, answerEnquiry, runEnquiryReminders, giveNotice, approveImmediate, withdraw, terminationsFor, terminationList, settingsView, runDue };
