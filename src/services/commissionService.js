// Phase 7: commission invoices, the four eligibility checks, bonus, payment tracking and clawback (AFC requirements, Phase 7).
// Rules that AFC has not confirmed yet (rates, what "satisfactory attendance" means, the 42-day clock, the cut-off date)
// live in the "commission" setting, so AFC can change them without a developer.
const AppError = require("../utils/AppError");
const env = require("../config/env");
const { query, withTransaction } = require("../config/db");
const { COMMISSION_PERMS, ROLES } = require("../const");
const settings = require("./settingsService");
const calendar = require("./calendarService");
const email = require("./emailService");
const audit = require("../repositories/auditRepo");
const taskRepo = require("../repositories/taskRepo");
const agentRepo = require("../repositories/comsAgentRepo");
const rates = require("./commissionRateService");

const DEFAULTS = {
  vet_pct: 35, elicos_pct: 30, offshore_pct: null, min_attendance_pct: 80, attendance_weeks: 4, pay_within_days: 42, accounts_alert_day: 35,
  clawback_business_days: 10, transfer_cutoff: "2026-03-31", bonus_min_weeks: 52, invoice_note: "", clawback_text: "",
};
const cfg = () => ({ ...DEFAULTS, ...(settings.value("commission", {}) || {}) });
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const num = (x) => (x === null || x === undefined || x === "" ? null : Number(x));
const need = (actor, perm) => { if (!COMMISSION_PERMS[perm].includes(actor.role)) throw new AppError(403, "You do not have permission to do that."); };
const ymd = (d) => (d ? (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)) : null);
const money = (n) => `$${Number(n).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const link = (path) => `${env.frontendUrl}${path}`;

async function agentOf(user) {
  if (user.role !== ROLES.AGENT) throw new AppError(403, "Only education agents use this page.");
  const found = await agentRepo.findByPortalUser(user.id);
  const a = found && (await agentRepo.findById(found.id));
  if (!a || a.deleted_at) throw new AppError(404, "We could not find your agent record.");
  return a;
}

// ---------------------------------------------------------------- the four conditions and the money
const APP_SQL = `SELECT a.id, a.agent_id, a.status, a.coe_number, a.coe_issued_on, a.commencement_date, a.data, a.course_id, a.student_given_names, a.student_surname,
                        c.course_type, c.duration_weeks, c.name AS course_name, c.code AS course_code
                   FROM student_applications a LEFT JOIN courses c ON c.id = a.course_id`;

async function bonusConfig(agentId) {
  return (await query(`SELECT * FROM agent_bonus_config WHERE agent_id = $1`, [agentId])).rows[0] || null;
}

// Works out the checks, the base commission and any bonus for one application. Nothing is saved here.
async function evaluate(app, agent, { claimed = null, today = calendar.localDate(), locked = null } = {}) {
  const c = cfg();
  const facts = (await query(`SELECT * FROM commission_student_facts WHERE application_id = $1`, [app.id])).rows[0] || {};
  const port = app.coe_number
    ? (await query(`SELECT attendance_pct FROM portfolio_students WHERE agent_id = $1 AND coe_number = $2 LIMIT 1`, [app.agent_id, app.coe_number])).rows[0]
    : null;
  const checks = [];

  // 1. four weeks of satisfactory attendance
  const start = ymd(app.commencement_date);
  const earliest = start ? calendar.addDays(start, Number(c.attendance_weeks) * 7) : null;
  const attendanceOk = !!facts.attendance_confirmed_on || (port && port.attendance_pct !== null && Number(port.attendance_pct) >= Number(c.min_attendance_pct));
  if (!start) checks.push({ key: "attendance", label: `${c.attendance_weeks} weeks of satisfactory attendance`, result: "fail", detail: "The student has no start date." });
  else if (earliest > today) checks.push({ key: "attendance", label: `${c.attendance_weeks} weeks of satisfactory attendance`, result: "fail", detail: `${c.attendance_weeks} weeks have not passed yet (earliest ${earliest}).` });
  else if (!attendanceOk) checks.push({ key: "attendance", label: `${c.attendance_weeks} weeks of satisfactory attendance`, result: "fail", detail: "Attendance has not been confirmed yet." });
  else checks.push({ key: "attendance", label: `${c.attendance_weeks} weeks of satisfactory attendance`, result: "pass", detail: facts.attendance_confirmed_on ? "Confirmed by AFC staff." : `Attendance is ${port.attendance_pct}%.` });

  // 2. tuition fee received
  const received = num(facts.tuition_received);
  const refunded = num(facts.refunded_amount) || 0;
  if (!received || received <= 0) checks.push({ key: "tuition", label: "Tuition fee received", result: "fail", detail: "AFC has not confirmed that tuition was received." });
  else if (claimed !== null && claimed > received + 0.009) checks.push({ key: "tuition", label: "Tuition fee received", result: "fail", detail: `The invoice claims ${money(claimed)} but AFC received ${money(received)}.` });
  else checks.push({ key: "tuition", label: "Tuition fee received", result: "pass", detail: `${money(received)} received${refunded ? `, ${money(refunded)} refunded` : ""}.` });

  // 3. CoE issued in PRISMS
  if (app.coe_number && app.status === "coe_issued") checks.push({ key: "coe", label: "CoE issued in PRISMS", result: "pass", detail: `CoE ${app.coe_number}.` });
  else checks.push({ key: "coe", label: "CoE issued in PRISMS", result: "fail", detail: "No CoE number has been recorded." });

  // 4. not a transfer who commenced with another provider after the cut-off date (National Code 4.7 to 4.8)
  const cs = (app.data || {}).current_studies || {};
  if (cs.enrolled_elsewhere !== true) checks.push({ key: "transfer", label: "Not a transfer after 31 March 2026", result: "pass", detail: "The student was not studying with another provider." });
  else if (!cs.course_start) checks.push({ key: "transfer", label: "Not a transfer after 31 March 2026", result: "review", detail: "The student was studying elsewhere and the start date is missing. Staff must check." });
  else if (String(cs.course_start).slice(0, 10) > c.transfer_cutoff) checks.push({ key: "transfer", label: "Not a transfer after 31 March 2026", result: "fail", detail: `The student started with another provider on ${String(cs.course_start).slice(0, 10)}, after ${c.transfer_cutoff}. No commission is payable.` });
  else checks.push({ key: "transfer", label: "Not a transfer after 31 March 2026", result: "pass", detail: `The student started with another provider on ${String(cs.course_start).slice(0, 10)}, on or before ${c.transfer_cutoff}.` });

  // base commission on tuition actually received, less refunds (EAA Schedule 1)
  const basis = round2(Math.max(0, (received || 0) - refunded));
  const type = app.course_type || "VET";
  // The rate: the one in force for this agent on the day the student enrolled (CoE date, else start date). An invoice that was
  // already sent keeps the rate it was worked out with ("locked"), so a later change never alters it.
  const where = rates.locationOf(app, facts);
  const category = locked ? locked.category : rates.categoryFor(type, where.value);
  const rateDate = locked ? locked.date : ymd(app.coe_issued_on) || ymd(app.commencement_date) || today;
  const found = locked ? { rate: locked.rate, source: locked.source } : await rates.resolve(agent, category, rateDate, c);
  const rate = found.rate === null ? null : Number(found.rate);
  if (rate === null) checks.push({ key: "rate", label: "Commission rate set", result: "fail", detail: `No ${rates.LABELS[category]} rate has been set for this agent. AFC must set it before an invoice can be worked out.` });
  const rateInfo = { category, label: rates.LABELS[category], source: found.source, date: rateDate, location: where.value, location_by: where.by };
  const base = round2((basis * (rate || 0)) / 100);

  // bonus: only where an authorised person switched it on, it has not expired, the student is new and the course is long enough
  let bonus = 0; let bonusNote = null; let authorisedBy = null;
  const b = await bonusConfig(agent.id);
  if (b && b.enabled && basis > 0) {
    const inWindow = b.effective_date && b.expiry_date && ymd(b.effective_date) <= today && today <= ymd(b.expiry_date);
    const newStudent = start && ymd(b.effective_date) <= start && start <= ymd(b.expiry_date);
    const longEnough = Number(app.duration_weeks || 0) >= Number(c.bonus_min_weeks);
    if (inWindow && newStudent && longEnough) {
      bonus = round2(b.bonus_type === "percentage" ? (basis * Number(b.bonus_value)) / 100 : Number(b.bonus_value));
      bonusNote = b.bonus_type === "percentage" ? `${Number(b.bonus_value)}% bonus on tuition received` : `Flat bonus of ${money(b.bonus_value)}`;
      authorisedBy = b.authorised_by;
    } else {
      bonusNote = `No bonus: ${!inWindow ? "the bonus is not in its dates" : !newStudent ? "the student did not start during the bonus dates" : `the course is shorter than ${c.bonus_min_weeks} weeks`}.`;
    }
  }
  return { checks, facts, basis, rate, rateInfo, base, bonus, bonusNote, authorisedBy, type, total: round2(base + bonus), refunded };
}

const passed = (checks, key) => (checks.find((x) => x.key === key) || {}).result === "pass";

// ---------------------------------------------------------------- the agent's side
async function eligible(user) {
  const agent = await agentOf(user);
  const apps = (await query(
    `${APP_SQL} WHERE a.agent_id = $1 AND a.status = 'coe_issued' AND a.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM commission_invoices i WHERE i.application_id = a.id AND i.status NOT IN ('rejected', 'cancelled'))
      ORDER BY a.commencement_date DESC NULLS LAST`, [agent.id])).rows;
  const out = [];
  for (const a of apps) {
    const ev = await evaluate(a, agent);
    out.push({
      application_id: a.id, student_name: `${a.student_given_names || ""} ${a.student_surname || ""}`.trim(), coe_number: a.coe_number,
      course: `${a.course_code ? `${a.course_code} ` : ""}${a.course_name || ""}`.trim(), course_type: ev.type, start_date: ymd(a.commencement_date),
      checks: ev.checks, tuition_received: num(ev.facts.tuition_received), rate_pct: ev.rate, rate_label: ev.rateInfo.label, can_submit: ev.rate !== null && passed(ev.checks, "attendance") && passed(ev.checks, "coe") && ev.checks.find((x) => x.key === "transfer").result !== "fail",
    });
  }
  const cur = await rates.current(agent, cfg());
  return { rate_vet: cur.onshore_vet.rate, rate_elicos: cur.elicos.rate, rate_offshore: cur.offshore.rate, rates: cur, invoice_note: cfg().invoice_note, students: out };
}

async function submit(user, body, ctx) {
  const agent = await agentOf(user);
  if (agent.status !== "active") throw new AppError(403, "Your agreement must be active before you can send an invoice.");
  const a = (await query(`${APP_SQL} WHERE a.id = $1 AND a.agent_id = $2 AND a.deleted_at IS NULL`, [body.application_id, agent.id])).rows[0];
  if (!a) throw new AppError(404, "We could not find that student.");
  const ev = await evaluate(a, agent, { claimed: Number(body.tuition_claimed) });
  if (a.status !== "coe_issued") throw new AppError(409, "A CoE must be issued before you can claim commission.");
  if (!passed(ev.checks, "attendance")) throw new AppError(409, `The invoice cannot be sent yet: ${ev.checks.find((x) => x.key === "attendance").detail}`);
  const transfer = ev.checks.find((x) => x.key === "transfer");
  if (transfer.result === "fail") throw new AppError(409, "Commission is not payable for this student (National Code Standard 4.7 to 4.8).");
  if (ev.rate === null) throw new AppError(409, "AFC has not set your commission rate for this kind of student yet. Please contact AFC.");
  const today = calendar.localDate();
  const dueOn = calendar.addDays(today, Number(cfg().pay_within_days));
  let invoice;
  try {
    invoice = (await query(
      `INSERT INTO commission_invoices (agent_id, application_id, invoice_number, invoice_date, student_name, coe_number, course_type, tuition_claimed, tuition_basis,
         rate_pct, base_amount, bonus_amount, bonus_note, bonus_authorised_by, total_amount, checks, submitted_by, due_on, rate_category, rate_source, rate_date)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING id`,
      [agent.id, a.id, body.invoice_number, body.invoice_date, `${a.student_given_names || ""} ${a.student_surname || ""}`.trim(), a.coe_number, ev.type,
        body.tuition_claimed, ev.basis, ev.rate, ev.base, ev.bonus, ev.bonusNote, ev.authorisedBy, ev.total, JSON.stringify(ev.checks), user.id, dueOn, ev.rateInfo.category, ev.rateInfo.source, ev.rateInfo.date])).rows[0];
  } catch (err) {
    if (err.code === "23505") throw new AppError(409, err.constraint === "commission_invoice_number_uq" ? "You have already used that invoice number." : "An invoice has already been sent for this student.");
    throw err;
  }
  await audit.log({ actorId: user.id, action: "commission.invoice_submitted", entityType: "commission_invoice", entityId: invoice.id, metadata: { application_id: a.id, total: ev.total }, ...ctx });
  const staff = await taskRepo.usersWithRoles([ROLES.ACCOUNTS, ROLES.MARKETING]);
  for (const u of staff) email.sendNotice({ to: u.email, firstName: u.first_name, subject: `New commission invoice from ${agent.legal_name}`, title: "New commission invoice",
    paragraphs: [`**${agent.legal_name}** sent invoice **${body.invoice_number}** for **${`${a.student_given_names || ""} ${a.student_surname || ""}`.trim()}**.`, `Calculated commission: **${money(ev.total)}**. Please review it by ${dueOn}.`],
    link: link("/admin/commission"), linkText: "Open commission" }).catch(() => {});
  return getMine(user, invoice.id);
}

const INVOICE_COLS = `i.id, i.agent_id, i.application_id, i.invoice_number, to_char(i.invoice_date,'YYYY-MM-DD') AS invoice_date, i.student_name, i.coe_number, i.course_type,
  i.tuition_claimed, i.tuition_basis, i.rate_pct, i.base_amount, i.bonus_amount, i.bonus_note, i.total_amount, i.checks, i.status, i.submitted_at,
  to_char(i.due_on,'YYYY-MM-DD') AS due_on, i.decided_at, i.override_reason, i.rejection_reason, to_char(i.paid_on,'YYYY-MM-DD') AS paid_on, a.legal_name AS agent_name,
  (i.due_on - current_date) AS days_left`;

const resultOf = (checks) => (checks.some((c) => c.result === "fail") ? "failed" : checks.some((c) => c.result === "review") ? "needs_check" : "passed");

async function listMine(user) {
  const agent = await agentOf(user);
  const rows = (await query(`SELECT ${INVOICE_COLS} FROM commission_invoices i JOIN agents a ON a.id = i.agent_id WHERE i.agent_id = $1 ORDER BY i.submitted_at DESC`, [agent.id])).rows;
  const clawbacks = (await query(`SELECT id, invoice_id, refund_amount, claw_amount, status, to_char(repay_by,'YYYY-MM-DD') AS repay_by, to_char(demanded_on,'YYYY-MM-DD') AS demanded_on, demand_text FROM commission_clawbacks WHERE agent_id = $1 AND status IN ('demanded','repaid','waived') ORDER BY created_at DESC`, [agent.id])).rows;
  return { invoices: rows.map((r) => ({ ...r, eligibility: resultOf(r.checks), expected_payment: r.status === "paid" ? null : r.due_on })), clawbacks };
}
async function getMine(user, id) {
  const agent = await agentOf(user);
  const r = (await query(`SELECT ${INVOICE_COLS} FROM commission_invoices i JOIN agents a ON a.id = i.agent_id WHERE i.id = $1 AND i.agent_id = $2`, [id, agent.id])).rows[0];
  if (!r) throw new AppError(404, "We could not find that invoice.");
  return { ...r, eligibility: resultOf(r.checks) };
}

// ---------------------------------------------------------------- staff
async function staffList(actor, { status, search } = {}) {
  need(actor, "read");
  const vals = []; const where = [];
  if (status) { vals.push(status); where.push(`i.status = $${vals.length}`); }
  if (search) { vals.push(`%${search}%`); where.push(`(i.student_name ILIKE $${vals.length} OR a.legal_name ILIKE $${vals.length} OR i.invoice_number ILIKE $${vals.length} OR i.coe_number ILIKE $${vals.length})`); }
  const rows = (await query(`SELECT ${INVOICE_COLS} FROM commission_invoices i JOIN agents a ON a.id = i.agent_id ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY (i.status IN ('submitted','approved')) DESC, i.due_on ASC LIMIT 500`, vals)).rows;
  const open = rows.filter((r) => ["submitted", "approved"].includes(r.status));
  return {
    invoices: rows.map((r) => ({ ...r, eligibility: resultOf(r.checks), overdue: ["submitted", "approved"].includes(r.status) && Number(r.days_left) < 0 })),
    totals: { open: open.length, overdue: open.filter((r) => Number(r.days_left) < 0).length, open_amount: round2(open.reduce((s, r) => s + Number(r.total_amount), 0)) },
  };
}

async function staffGet(actor, id) {
  need(actor, "read");
  const r = (await query(`SELECT ${INVOICE_COLS}, i.bonus_authorised_by FROM commission_invoices i JOIN agents a ON a.id = i.agent_id WHERE i.id = $1`, [id])).rows[0];
  if (!r) throw new AppError(404, "Invoice not found.");
  const app = (await query(`${APP_SQL} WHERE a.id = $1`, [r.application_id])).rows[0];
  const agent = await agentRepo.findById(r.agent_id);
  const fresh = r.status === "submitted" || r.status === "approved" ? await evaluate(app, agent, { claimed: Number(r.tuition_claimed) }) : null;
  return {
    ...r, eligibility: resultOf(r.checks), now: fresh && { checks: fresh.checks, total: fresh.total, base: fresh.base, bonus: fresh.bonus, bonus_note: fresh.bonusNote },
    facts: await getFacts(actor, r.application_id),
    payments: (await query(`SELECT amount, to_char(paid_on,'YYYY-MM-DD') AS paid_on, reference FROM commission_payments WHERE invoice_id = $1 ORDER BY recorded_at`, [id])).rows,
    clawbacks: (await query(`SELECT * FROM commission_clawbacks WHERE invoice_id = $1 ORDER BY created_at`, [id])).rows,
  };
}

async function approve(actor, id, { override_reason: overrideReason } = {}, ctx) {
  need(actor, "approve");
  const out = await withTransaction(async (client) => {
    const inv = (await client.query(`SELECT * FROM commission_invoices WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!inv) throw new AppError(404, "Invoice not found.");
    if (inv.status !== "submitted") throw new AppError(409, "Only a new invoice can be approved.");
    if (inv.bonus_authorised_by && Number(inv.bonus_authorised_by) === Number(actor.id)) throw new AppError(403, "You set this agent's bonus, so someone else must approve the invoice.");
    const app = (await client.query(`${APP_SQL} WHERE a.id = $1`, [inv.application_id])).rows[0];
    const agent = await agentRepo.findById(inv.agent_id);
    const ev = await evaluate(app, agent, { claimed: Number(inv.tuition_claimed), locked: { rate: Number(inv.rate_pct), category: inv.rate_category || (app.course_type === "ELICOS" ? "elicos" : "onshore_vet"), source: inv.rate_source || "standard", date: ymd(inv.rate_date) } });
    const failing = ev.checks.filter((c) => c.result !== "pass");
    let basis = ev.basis; let base = ev.base; let bonus = ev.bonus; let total = ev.total;
    if (failing.length) {
      if (failing.some((c) => c.key === "transfer" && c.result === "fail")) throw new AppError(409, "Commission is not payable for this student (National Code Standard 4.7 to 4.8). It cannot be overridden.");
      if (!COMMISSION_PERMS.override.includes(actor.role)) throw new AppError(403, "This invoice fails an eligibility check. A manager (Director, CEO or administrator) must approve it.");
      if (!String(overrideReason || "").trim()) throw new AppError(400, "Please give the reason for approving an invoice that fails a check.", { errors: { override_reason: "Please give a reason" } });
      if (!ev.basis) { // tuition not confirmed: the manager accepts the amount the agent claimed, less any refund
        basis = round2(Math.max(0, Number(inv.tuition_claimed) - ev.refunded)); base = round2((basis * ev.rate) / 100); total = round2(base + bonus);
      }
    }
    await client.query(
      `UPDATE commission_invoices SET status = 'approved', decided_by = $2, decided_at = now(), checks = $3, tuition_basis = $4, base_amount = $5, bonus_amount = $6, bonus_note = $7,
         bonus_authorised_by = $8, total_amount = $9, override_reason = $10, override_by = $11, accounts_notified_at = now(), updated_at = now() WHERE id = $1`,
      [id, actor.id, JSON.stringify(ev.checks), basis, base, bonus, ev.bonusNote, ev.authorisedBy, total, failing.length ? overrideReason : null, failing.length ? actor.id : null]);
    await audit.log({ actorId: actor.id, action: "commission.invoice_approved", entityType: "commission_invoice", entityId: id, before: { status: "submitted", total: Number(inv.total_amount) }, after: { status: "approved", total }, metadata: { override: failing.length ? overrideReason : null }, ...ctx }, client);
    return { inv, agent, total };
  });
  // the system tells Accounts; Accounts pays in Xero on their own (the portal never starts a payment)
  for (const u of await taskRepo.usersWithRoles([ROLES.ACCOUNTS])) {
    email.sendNotice({ to: u.email, firstName: u.first_name, subject: `Commission approved: ${out.agent.legal_name} ${money(out.total)}`, title: "Commission approved",
      paragraphs: [`Invoice **${out.inv.invoice_number}** from **${out.agent.legal_name}** for **${out.inv.student_name}** was approved for **${money(out.total)}**.`, `Please pay it by **${ymd(out.inv.due_on)}** and record the payment in the portal.`],
      link: link("/admin/commission"), linkText: "Open commission" }).catch(() => {});
  }
  return staffGet(actor, id);
}

async function reject(actor, id, reason, ctx) {
  need(actor, "approve");
  if (!String(reason || "").trim()) throw new AppError(400, "Please give a reason.", { errors: { reason: "Please give a reason" } });
  const r = (await query(`UPDATE commission_invoices SET status = 'rejected', decided_by = $2, decided_at = now(), rejection_reason = $3, updated_at = now() WHERE id = $1 AND status = 'submitted' RETURNING agent_id, invoice_number`, [id, actor.id, reason])).rows[0];
  if (!r) throw new AppError(409, "Only a new invoice can be rejected.");
  await audit.log({ actorId: actor.id, action: "commission.invoice_rejected", entityType: "commission_invoice", entityId: id, metadata: { reason }, ...ctx });
  const agent = await agentRepo.findById(r.agent_id);
  const to = agent && (await query(`SELECT u.email, u.first_name FROM agent_persons p JOIN users u ON u.id = p.portal_user_id WHERE p.agent_id = $1 AND p.deleted_at IS NULL AND u.status = 'active'`, [r.agent_id])).rows;
  for (const u of to || []) email.sendNotice({ to: u.email, firstName: u.first_name, subject: `Commission invoice ${r.invoice_number} was not accepted`, title: "Invoice not accepted", paragraphs: [`Invoice **${r.invoice_number}** was not accepted.`, `Reason: ${reason}`], link: link("/agent/commission"), linkText: "Open commission" }).catch(() => {});
  return staffGet(actor, id);
}

async function pay(actor, id, { paid_on: paidOn, amount, reference }, ctx) {
  need(actor, "pay");
  await withTransaction(async (client) => {
    const inv = (await client.query(`SELECT * FROM commission_invoices WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!inv) throw new AppError(404, "Invoice not found.");
    if (inv.status !== "approved") throw new AppError(409, "Only an approved invoice can be marked as paid.");
    await client.query(`INSERT INTO commission_payments (invoice_id, agent_id, amount, paid_on, reference, recorded_by) VALUES ($1,$2,$3,$4,$5,$6)`, [id, inv.agent_id, amount, paidOn, reference || null, actor.id]);
    await client.query(`UPDATE commission_invoices SET status = 'paid', paid_on = $2, updated_at = now() WHERE id = $1`, [id, paidOn]);
    await audit.log({ actorId: actor.id, action: "commission.invoice_paid", entityType: "commission_invoice", entityId: id, metadata: { amount, paid_on: paidOn, reference: reference || null }, ...ctx }, client);
  });
  const inv = (await query(`SELECT agent_id, invoice_number FROM commission_invoices WHERE id = $1`, [id])).rows[0];
  const to = (await query(`SELECT u.email, u.first_name FROM agent_persons p JOIN users u ON u.id = p.portal_user_id WHERE p.agent_id = $1 AND p.deleted_at IS NULL AND u.status = 'active'`, [inv.agent_id])).rows;
  for (const u of to) email.sendNotice({ to: u.email, firstName: u.first_name, subject: `Commission paid: invoice ${inv.invoice_number}`, title: "Commission paid", paragraphs: [`Invoice **${inv.invoice_number}** was paid (${money(amount)}) on ${paidOn}.`], link: link("/agent/commission"), linkText: "Open commission" }).catch(() => {});
  return staffGet(actor, id);
}

// ---------------------------------------------------------------- facts staff enter until Axcelerate is connected
async function getFacts(actor, applicationId) {
  need(actor, "read");
  const f = (await query(`SELECT to_char(attendance_confirmed_on,'YYYY-MM-DD') AS attendance_confirmed_on, tuition_received, to_char(tuition_received_on,'YYYY-MM-DD') AS tuition_received_on,
    refunded_amount, to_char(refunded_on,'YYYY-MM-DD') AS refunded_on, location_override FROM commission_student_facts WHERE application_id = $1`, [applicationId])).rows[0];
  return f || { attendance_confirmed_on: null, tuition_received: null, tuition_received_on: null, refunded_amount: 0, refunded_on: null, location_override: null };
}

async function setFacts(actor, applicationId, body, ctx) {
  need(actor, "facts");
  const app = (await query(`SELECT id, status FROM student_applications WHERE id = $1 AND deleted_at IS NULL`, [applicationId])).rows[0];
  if (!app) throw new AppError(404, "Application not found.");
  const before = await getFacts(actor, applicationId);
  const today = calendar.localDate();
  const after = {
    attendance_confirmed_on: body.attendance_confirmed === undefined ? before.attendance_confirmed_on : body.attendance_confirmed ? (before.attendance_confirmed_on || today) : null,
    tuition_received: body.tuition_received === undefined ? before.tuition_received : body.tuition_received,
    tuition_received_on: body.tuition_received_on === undefined ? before.tuition_received_on : body.tuition_received_on,
    refunded_amount: body.refunded_amount === undefined ? Number(before.refunded_amount) : body.refunded_amount,
    refunded_on: body.refunded_on === undefined ? before.refunded_on : body.refunded_on,
    location_override: body.location_override === undefined ? before.location_override : body.location_override,
  };
  if (after.tuition_received !== null && after.refunded_amount > Number(after.tuition_received) + 0.009) throw new AppError(400, "The refund is more than the tuition received.", { errors: { refunded_amount: "More than the tuition received" } });
  await query(
    `INSERT INTO commission_student_facts (application_id, attendance_confirmed_on, attendance_confirmed_by, tuition_received, tuition_received_on, refunded_amount, refunded_on, location_override, updated_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$3)
     ON CONFLICT (application_id) DO UPDATE SET attendance_confirmed_on = $2, attendance_confirmed_by = $3, tuition_received = $4, tuition_received_on = $5, refunded_amount = $6, refunded_on = $7, location_override = $8, updated_by = $3, updated_at = now()`,
    [applicationId, after.attendance_confirmed_on, actor.id, after.tuition_received, after.tuition_received_on, after.refunded_amount, after.refunded_on, after.location_override]);
  await audit.log({ actorId: actor.id, action: "commission.facts_changed", entityType: "student_application", entityId: applicationId, before, after, ...ctx });

  // a refund after commission was paid: flag the clawback for staff (EAA: full clawback if tuition is refunded)
  if (Number(after.refunded_amount) > Number(before.refunded_amount)) {
    const inv = (await query(`SELECT * FROM commission_invoices WHERE application_id = $1 AND status = 'paid' ORDER BY submitted_at DESC LIMIT 1`, [applicationId])).rows[0];
    if (inv) {
      const open = (await query(`SELECT 1 FROM commission_clawbacks WHERE invoice_id = $1 AND status IN ('flagged','demanded')`, [inv.id])).rows[0];
      if (!open) {
        const claw = round2((Number(after.refunded_amount) * Number(inv.rate_pct)) / 100 + (Number(after.refunded_amount) >= Number(after.tuition_received) ? Number(inv.bonus_amount) : 0));
        const row = (await query(`INSERT INTO commission_clawbacks (invoice_id, agent_id, application_id, refund_amount, refund_on, claw_amount, reason, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
          [inv.id, inv.agent_id, applicationId, after.refunded_amount, after.refunded_on, claw, "Tuition was refunded after commission was paid.", actor.id])).rows[0];
        await audit.log({ actorId: actor.id, action: "commission.clawback_flagged", entityType: "commission_clawback", entityId: row.id, ...ctx });
        for (const u of await taskRepo.usersWithRoles([ROLES.ACCOUNTS, ROLES.DIRECTOR])) email.sendNotice({ to: u.email, firstName: u.first_name, subject: `Clawback to review: ${inv.student_name}`, title: "Commission clawback flagged", paragraphs: [`Tuition was refunded for **${inv.student_name}** after commission was paid. Suggested clawback: **${money(claw)}**.`], link: link("/admin/commission"), linkText: "Open commission" }).catch(() => {});
      }
    }
  }
  return after;
}

// ---------------------------------------------------------------- clawback
const defaultDemand = (inv, claw, days) => (cfg().clawback_text || "").trim()
  || `Dear ${inv.agent_name},\n\nAFC paid commission of ${money(inv.total_amount)} on invoice ${inv.invoice_number} for the student ${inv.student_name} (CoE ${inv.coe_number}). The tuition for this student has since been refunded.\n\nUnder the Education Agent Agreement the commission on refunded tuition must be repaid. Please repay ${money(claw.claw_amount)} within ${days} business days of this letter.\n\nIf you have any questions, please contact AFC.`;

async function clawbackList(actor, { status } = {}) {
  need(actor, "read");
  const rows = (await query(
    `SELECT c.*, to_char(c.repay_by,'YYYY-MM-DD') AS repay_by, to_char(c.demanded_on,'YYYY-MM-DD') AS demanded_on, to_char(c.repaid_on,'YYYY-MM-DD') AS repaid_on, to_char(c.refund_on,'YYYY-MM-DD') AS refund_on,
            a.legal_name AS agent_name, i.invoice_number, i.student_name, i.total_amount
       FROM commission_clawbacks c JOIN agents a ON a.id = c.agent_id JOIN commission_invoices i ON i.id = c.invoice_id
      ${status ? "WHERE c.status = $1" : ""} ORDER BY c.created_at DESC LIMIT 300`, status ? [status] : [])).rows;
  const today = calendar.localDate();
  return rows.map((r) => ({ ...r, overdue: r.status === "demanded" && r.repay_by && r.repay_by < today, draft_text: r.demand_text || defaultDemand(r, r, cfg().clawback_business_days) }));
}

async function clawbackAction(actor, id, action, body, ctx) {
  need(actor, "clawback");
  const c = (await query(`SELECT c.*, a.legal_name AS agent_name, i.invoice_number, i.student_name, i.total_amount, i.coe_number FROM commission_clawbacks c JOIN agents a ON a.id = c.agent_id JOIN commission_invoices i ON i.id = c.invoice_id WHERE c.id = $1`, [id])).rows[0];
  if (!c) throw new AppError(404, "Clawback not found.");
  const today = calendar.localDate();
  if (action === "demand") {
    if (c.status !== "flagged") throw new AppError(409, "A demand has already been issued for this clawback.");
    const amount = body.claw_amount !== undefined ? body.claw_amount : Number(c.claw_amount);
    const days = Number(cfg().clawback_business_days);
    const repayBy = await calendar.addBusinessDays(today, days);
    const text = (body.text && body.text.trim()) || defaultDemand(c, { claw_amount: amount }, days);
    await query(`UPDATE commission_clawbacks SET status = 'demanded', claw_amount = $2, demand_text = $3, demanded_on = $4, repay_by = $5, updated_at = now() WHERE id = $1`, [id, amount, text, today, repayBy]);
    const to = (await query(`SELECT u.email, u.first_name FROM agent_persons p JOIN users u ON u.id = p.portal_user_id WHERE p.agent_id = $1 AND p.deleted_at IS NULL AND u.status = 'active'`, [c.agent_id])).rows;
    for (const u of to) email.sendNotice({ to: u.email, firstName: u.first_name, subject: `Commission repayment: invoice ${c.invoice_number}`, title: "Commission repayment demand", paragraphs: text.split(/\n{2,}/).map((p) => p.replace(/\n/g, " ")).concat([`Please repay by **${repayBy}**.`]), link: link("/agent/commission"), linkText: "Open commission" }).catch(() => {});
  } else if (action === "repaid") {
    if (c.status !== "demanded") throw new AppError(409, "Only a demanded clawback can be marked as repaid.");
    await query(`UPDATE commission_clawbacks SET status = 'repaid', repaid_on = $2, repaid_amount = $3, updated_at = now() WHERE id = $1`, [id, body.repaid_on, body.repaid_amount]);
  } else if (action === "waive") {
    if (!["flagged", "demanded"].includes(c.status)) throw new AppError(409, "This clawback is already closed.");
    if (!["admin", "ceo", "director"].includes(actor.role)) throw new AppError(403, "Only a Director, the CEO or an administrator can waive a clawback.");
    await query(`UPDATE commission_clawbacks SET status = 'waived', waive_reason = $2, updated_at = now() WHERE id = $1`, [id, body.reason]);
  }
  await audit.log({ actorId: actor.id, action: `commission.clawback_${action}`, entityType: "commission_clawback", entityId: id, metadata: body, ...ctx });
  return (await clawbackList(actor)).find((x) => x.id === id);
}

// ---------------------------------------------------------------- daily: the 42-day clock (alert Accounts at day 35)
async function runAlerts() {
  const c = cfg();
  const rows = (await query(
    `SELECT i.id, i.invoice_number, i.student_name, i.total_amount, to_char(i.due_on,'YYYY-MM-DD') AS due_on, a.legal_name
       FROM commission_invoices i JOIN agents a ON a.id = i.agent_id
      WHERE i.status IN ('submitted','approved') AND i.alerted_at IS NULL AND i.submitted_at::date + $1::int <= current_date`, [Number(c.accounts_alert_day)])).rows;
  if (!rows.length) return 0;
  const people = await taskRepo.usersWithRoles([ROLES.ACCOUNTS]);
  for (const r of rows) {
    for (const u of people) email.sendNotice({ to: u.email, firstName: u.first_name, subject: `Commission payment due soon: ${r.legal_name}`, title: "Commission payment due soon",
      paragraphs: [`Invoice **${r.invoice_number}** from **${r.legal_name}** (${r.student_name}, ${money(r.total_amount)}) must be paid by **${r.due_on}** (${c.pay_within_days} days after the invoice).`], link: link("/admin/commission"), linkText: "Open commission" }).catch(() => {});
    await query(`UPDATE commission_invoices SET alerted_at = now() WHERE id = $1`, [r.id]);
  }
  return rows.length;
}

// ---------------------------------------------------------------- settings
const getSettings = (actor) => { need(actor, "read"); return cfg(); };
async function saveSettings(actor, body, ctx) {
  need(actor, "settings");
  const before = cfg();
  const next = { ...before, ...body };
  await settings.save("commission", next, actor.id);
  await audit.log({ actorId: actor.id, action: "commission.settings_changed", entityType: "settings", entityId: "commission", before, after: next, ...ctx });
  return next;
}

module.exports = { rates, eligible, submit, listMine, getMine, staffList, staffGet, approve, reject, pay, getFacts, setFacts, clawbackList, clawbackAction, runAlerts, getSettings, saveSettings, evaluate, cfg, DEFAULTS };
