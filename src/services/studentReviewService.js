// Phase 5 step 2: what staff do with a submitted student application.
// Assess (admin, director, admissions) = start the review, check each document, ask the agent for more, record the decision.
// Everyone on staff can read. The agent hears about every change by email, and the status log keeps the history.
const AppError = require("../utils/AppError");
const env = require("../config/env");
const { withTransaction } = require("../config/db");
const { APP_STATUS, APP_PERMS, ROLES } = require("../const");
const repo = require("../repositories/studentAppRepo");
const taskRepo = require("../repositories/taskRepo");
const agentRepo = require("../repositories/comsAgentRepo");
const audit = require("../repositories/auditRepo");
const calendar = require("./calendarService");
const email = require("./emailService");
const notes = require("./notificationService");
const main = require("./studentApplicationService");

const S = APP_STATUS;
const OPEN = [S.RECEIVED, S.UNDER_REVIEW];
const need = (actor, perm) => { if (!APP_PERMS[perm].includes(actor.role)) throw new AppError(403, "You do not have permission to do that."); };
const fieldError = (field, msg) => new AppError(400, "Please check the highlighted fields.", { errors: { [field]: msg } });
const niceDate = (d) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : "");

async function load(id) {
  const app = await repo.find(id);
  if (!app || app.status === S.DRAFT) throw new AppError(404, "Application not found.");
  return app;
}
// working days left to the assessment date (0 = due today, negative = late)
async function clock(app) {
  if (!app.assessment_due || !OPEN.includes(app.status)) return { days_left: null, overdue: false };
  const left = await calendar.businessDaysBetween(calendar.localDate(), app.assessment_due);
  return { days_left: left, overdue: left < 0 };
}

async function queue(actor, { status, q, attention }) {
  need(actor, "read");
  const rows = await repo.staffList({ status, q: q && q.trim() ? q.trim() : null, attention });
  const out = [];
  for (const r of rows) {
    out.push({
      ...main.summaryRow(r), agent: r.agent_name, late_submission: r.late_submission, possible_duplicate: r.possible_duplicate, needs_transfer_review: r.needs_transfer_review, wants_credit: r.wants_credit,
      ...(await clock(r)),
    });
  }
  return { rows: out, counts: await repo.counts() };
}

async function detail(actor, id) {
  need(actor, "read");
  const app = await load(id);
  const agent = await agentRepo.findById(app.agent_id);
  return {
    ...(await main.shape(app)), can_edit: false, ...(await clock(app)),
    agent: agent ? { id: agent.id, legal_name: agent.legal_name, country: agent.country, status: agent.status } : null,
    can_assess: APP_PERMS.assess.includes(actor.role) && OPEN.includes(app.status),
    duplicates: (await repo.findDuplicates(app)).map((d) => ({ id: d.id, ref_no: d.ref_no, status: d.status, student: `${d.student_given_names} ${d.student_surname}`.trim(), agent_name: d.agent_name, same_agent: d.agent_id === app.agent_id, matched_on: d.matched_on })),
    english_check: main.englishCheck(app.data, await main.config()),
    ...(await stage(app, actor)),
    can_review_docs: APP_PERMS.assess.includes(actor.role) && [S.RECEIVED, S.UNDER_REVIEW, S.INFO_REQUESTED].includes(app.status),
  };
}

// where the application is after the decision: letter, payment, CoE, VoE, and what this person may do next
async function stage(app, actor) {
  const letter = await repo.liveLetter(app.id);
  const cfg = await main.config();
  const ls = require("./studentLetterService");
  const draft = Boolean(letter && letter.status === "draft");
  const offered = app.status === S.DECISION_MADE && ["offer", "alternate_offer"].includes(app.decision);
  const can = (perm) => APP_PERMS[perm].includes(actor.role);
  return {
    letter: letter || null,
    letters_confirmed: Boolean(cfg.letters_confirmed),
    letter_warnings: draft ? ls.letterWarnings(app, letter, await ls.course(app), cfg) : [],
    payment: app.payment_confirmed_at ? { at: app.payment_confirmed_at, note: app.payment_note } : null,
    coe: app.coe_number ? { number: app.coe_number, issued_on: app.coe_issued_on, has_file: Boolean(app.coe_file_id) } : null,
    voe: app.voe_issued_at ? { at: app.voe_issued_at } : null,
    can_prepare_letter: offered && !letter && can("letter"),
    can_edit_letter: offered && letter && letter.status === "draft" && can("letter"),
    can_issue_letter: offered && letter && letter.status === "draft" && can("issueLetter"),
    can_revise_letter: offered && letter && letter.status === "issued" && !app.payment_confirmed_at && can("issueLetter"),
    can_confirm_payment: offered && letter && letter.status === "issued" && !app.payment_confirmed_at && can("confirmPayment"),
    can_record_coe: offered && Boolean(app.payment_confirmed_at) && can("recordCoe"),
    can_issue_voe: offered && Boolean(app.payment_confirmed_at) && !app.coe_number && !app.voe_issued_at && can("recordCoe"),
    student_number: app.student_number || null,
  };
}

async function move(actor, app, to, { note, decision, reason, action, ctx, extra }) {
  await withTransaction(async (client) => {
    await repo.setStatus(client, app.id, { status: to, decision, reason, userId: actor.id });
    await repo.log(client, { appId: app.id, from: app.status, to, actorId: actor.id, note });
    await audit.log({ actorId: actor.id, action, entityType: "student_application", entityId: app.id, before: { status: app.status }, after: { status: to, decision, ...extra }, ...ctx }, client);
  });
}
const agentPeople = async (app) => {
  const agent = await agentRepo.findById(app.agent_id);
  const user = app.created_by && (await taskRepo.userById(app.created_by));
  return { agent, user };
};
async function tellAgent(app, fn, payload, title) {
  const { user } = await agentPeople(app);
  if (user) await notes.notify(user.id, { title: `${app.ref_no}: ${title || "Update"}`, body: payload.note || payload.reason || null, link: `/agent/applications/${app.id}`, kind: "application", entityType: "student_application", entityId: app.id });
  const custom = (await main.config()).email_text;
  if (user) fn({ to: user.email, firstName: user.first_name, ref: app.ref_no, studentName: `${app.student_given_names || ""} ${app.student_surname || ""}`.trim(), custom, ...payload, link: `${env.frontendUrl}/agent/applications/${app.id}` });
}

async function startReview(actor, id, ctx) {
  need(actor, "assess");
  const app = await load(id);
  if (app.status !== S.RECEIVED) throw new AppError(409, "Only a newly received application can be taken for review.");
  await move(actor, app, S.UNDER_REVIEW, { note: "Review started", action: "student_application.review_started", ctx });
  return detail(actor, id);
}

async function reviewDocument(actor, id, docId, { status, note }, ctx) {
  need(actor, "assess");
  const app = await load(id);
  if (![S.RECEIVED, S.UNDER_REVIEW, S.INFO_REQUESTED].includes(app.status)) throw new AppError(409, "This application is no longer being reviewed.");
  const d = await repo.doc(id, docId);
  if (!d) throw new AppError(404, "Document not found.");
  if (status === "needs_update" && !(note || "").trim()) throw fieldError("note", "Say what needs to change");
  await withTransaction(async (client) => {
    await repo.reviewDoc(client, id, docId, { status, note: note && note.trim(), userId: actor.id });
    await audit.log({ actorId: actor.id, action: `student_application.document_${status}`, entityType: "student_application", entityId: id, after: { kind: d.kind, note }, ...ctx }, client);
  });
  return detail(actor, id);
}

async function acceptAllDocuments(actor, id, ctx) {
  need(actor, "assess");
  const app = await load(id);
  if (![S.RECEIVED, S.UNDER_REVIEW, S.INFO_REQUESTED].includes(app.status)) throw new AppError(409, "This application is no longer being reviewed.");
  let n = 0;
  await withTransaction(async (client) => {
    n = (await repo.acceptReceivedDocs(client, id, actor.id)).rowCount;
    if (n) await audit.log({ actorId: actor.id, action: "student_application.documents_accepted_all", entityType: "student_application", entityId: id, after: { count: n }, ...ctx }, client);
  });
  if (!n) throw new AppError(409, "There are no documents waiting to be checked.");
  return detail(actor, id);
}

async function notesList(actor, id) {
  need(actor, "read");
  await load(id);
  return repo.notes(id);
}
async function addNote(actor, id, { body }, ctx) {
  need(actor, "read");
  await load(id);
  await withTransaction(async (client) => {
    await repo.addNote(client, id, actor.id, body);
    await audit.log({ actorId: actor.id, action: "student_application.note_added", entityType: "student_application", entityId: id, ...ctx }, client);
  });
  return repo.notes(id);
}

async function requestInfo(actor, id, { note }, ctx) {
  need(actor, "assess");
  const app = await load(id);
  if (!OPEN.includes(app.status)) throw new AppError(409, "Information can only be requested while the application is being assessed.");
  const docs = (await repo.docs(id)).filter((d) => d.status === "needs_update").map((d) => d.label || d.kind);
  await move(actor, app, S.INFO_REQUESTED, { note: note.trim(), action: "student_application.info_requested", ctx });
  await tellAgent(app, email.sendStudentAppInfoRequest, { note: note.trim(), docs }, "Additional information requested");
  return detail(actor, id);
}

async function decide(actor, id, { decision, reason }, ctx) {
  need(actor, "assess");
  const app = await load(id);
  if (!OPEN.includes(app.status)) throw new AppError(409, "A decision can only be recorded while the application is being assessed.");
  if (decision !== "offer" && !(reason || "").trim()) throw fieldError("reason", decision === "alternate_offer" ? "Say what is being offered instead" : "Give the agent a reason");
  const docs = await repo.docs(id);
  if (decision !== "not_offered" && docs.some((d) => d.status === "needs_update")) throw fieldError("decision", "A document is still marked as needing an update");
  await move(actor, app, S.DECISION_MADE, { note: decision === "offer" ? "Decision: offer" : decision === "alternate_offer" ? `Decision: alternate offer. ${reason.trim()}` : `Decision: not offered. ${reason.trim()}`, decision, reason: reason && reason.trim(), action: "student_application.decided", ctx, extra: { reason } });
  await tellAgent(app, email.sendStudentAppDecision, { offered: decision !== "not_offered", alternate: decision === "alternate_offer", reason: reason && reason.trim() }, decision === "alternate_offer" ? "Alternate offer" : decision === "offer" ? "Approved" : "Rejected");
  return detail(actor, id);
}

async function withdraw(actor, id, { reason }, ctx) {
  need(actor, "assess");
  const app = await load(id);
  if ([S.WITHDRAWN, S.COE_ISSUED].includes(app.status)) throw new AppError(409, "This application can no longer be withdrawn.");
  await move(actor, app, S.WITHDRAWN, { note: `Withdrawn. ${reason.trim()}`, reason: null, action: "student_application.withdrawn", ctx, extra: { reason } });
  return detail(actor, id);
}

// Daily: agents who started an application and left it get a reminder every few days (0 turns it off).
async function runDraftReminders() {
  const cfg = await main.config();
  const days = Number(cfg.draft_reminder_days) || 0;
  if (!days) return 0;
  let n = 0;
  for (const a of await repo.draftsToRemind(days)) {
    const u = a.created_by ? await taskRepo.userById(a.created_by) : null;
    if (!u || u.status !== "active") continue;
    const waited = Math.max(days, Math.floor((Date.now() - new Date(a.updated_at).getTime()) / 86400000));
    email.sendStudentAppDraftReminder({ custom: cfg.email_text, to: u.email, firstName: u.first_name, ref: a.ref_no, studentName: `${a.student_given_names || ""} ${a.student_surname || ""}`.trim() || "a student", days: waited, link: `${env.frontendUrl}/agent/applications/${a.id}` });
    await repo.markDraftReminded(a.id);
    n++;
  }
  return n;
}

// Daily: the day-4 alert. When one working day is left and nothing is decided, the managers are told once.
async function runAlerts() {
  const cfg2 = await main.config();
  const custom = cfg2.email_text;
  const managers = await (async () => {
    const d = await taskRepo.usersWithRoles([ROLES.DIRECTOR]);
    return d.length ? d : taskRepo.usersWithRoles([ROLES.ADMIN]);
  })();
  const today = calendar.localDate();
  let n = 0;
  for (const a of await repo.dueForAlert()) {
    if ((await calendar.businessDaysBetween(today, a.assessment_due)) > 1) continue;
    for (const u of managers) {
      email.sendStudentAppDueAlert({ custom, to: u.email, firstName: u.first_name, ref: a.ref_no, studentName: `${a.student_given_names} ${a.student_surname}`, agentName: a.agent_name, dueText: niceDate(a.assessment_due), link: `${env.frontendUrl}/coms/applications/${a.id}` });
    }
    const alertTo = String(cfg2.alert_email || "").trim().toLowerCase();
    if (alertTo && !managers.some((u) => u.email.toLowerCase() === alertTo)) email.sendStudentAppDueAlert({ custom, to: alertTo, firstName: "Admissions", ref: a.ref_no, studentName: `${a.student_given_names} ${a.student_surname}`, agentName: a.agent_name, dueText: niceDate(a.assessment_due), link: `${env.frontendUrl}/coms/applications/${a.id}` });
    await repo.markAlerted(a.id);
    n++;
  }
  return n;
}

module.exports = { queue, detail, startReview, reviewDocument, requestInfo, decide, withdraw, runAlerts, runDraftReminders, acceptAllDocuments, notesList, addNote };
