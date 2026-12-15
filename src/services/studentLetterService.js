// Phase 5 step 3: Letter of Offer, payment, CoE record and Verification of Enrolment.
// Admissions (or the Director/Admin) prepare a draft from the editable template. The Director, CEO or Admin review and issue it as a PDF.
// Accounts confirm payment, the CoE Administrator records the PRISMS CoE number, then a Verification of Enrolment can be issued.
// Nothing can be issued until an administrator has confirmed the wording (Application settings).
const AppError = require("../utils/AppError");
const env = require("../config/env");
const { withTransaction } = require("../config/db");
const { APP_STATUS, APP_PERMS, ROLES } = require("../const");
const { parseUpload } = require("../utils/upload");
const repo = require("../repositories/studentAppRepo");
const audit = require("../repositories/auditRepo");
const ddRepo = require("../repositories/dueDiligenceRepo");
const taskRepo = require("../repositories/taskRepo");
const storage = require("./fileStorage");
const calendar = require("./calendarService");
const email = require("./emailService");
const notes = require("./notificationService");
const pdf = require("./studentLetterPdf");
const college = require("../emails/college");
const offerPdf = require("./studentOfferPdf");
const main = require("./studentApplicationService");

const S = APP_STATUS;
const need = (actor, perm) => { if (!APP_PERMS[perm].includes(actor.role)) throw new AppError(403, "You do not have permission to do that."); };
const fieldError = (field, msg) => new AppError(400, "Please check the highlighted fields.", { errors: { [field]: msg } });
const aud = (n) => (n === null || n === undefined || n === "" ? "To be advised" : `AUD ${Number(n).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const longDate = (d) => (d ? new Date(`${String(d).slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-AU", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : "");
const fill = (tpl, vars) => String(tpl).replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
const leftover = (text) => [...new Set((String(text).match(/\{\{[^}]*\}\}/g) || []))];

const shortDate = (d, yearDigits = 4) => (d ? `${String(d).slice(8, 10)}/${String(d).slice(5, 7)}/${String(d).slice(0, 4).slice(-yearDigits)}` : "");
const dollars = (n) => { const v = Number(n || 0); return `$${v.toLocaleString("en-AU", { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 })}`; };
const addDays = (iso, n) => { const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const cents = (n) => Math.round(Number(n || 0) * 100);
const tidy = (v) => (v === null || v === undefined ? "" : String(v));

// Starting figures for a new draft: dates and weeks from the course, fees split into instalments. Everything can be edited on the draft.
function defaultDetails(app, c, cfg) {
  const d = app.data || {};
  const start = app.commencement_date ? String(app.commencement_date).slice(0, 10) : "";
  const weeks = (d.course || {}).elicos_weeks || c.duration_weeks || null;
  return {
    start_date: start, end_date: start && weeks ? addDays(start, weeks * 7 - 1) : "", total_weeks: weeks || "",
    tuition_weeks: c.tuition_weeks || "", holiday_weeks: c.holiday_weeks || "", weekly_hours: c.weekly_hours || "", study_mode: c.study_mode || "",
    study_location: ((cfg.loo_campus_locations || {})[app.campus_name]) || "", notes: "",
  };
}
function defaultSchedule(start, weeks, fees, cfg) {
  const inst = cfg.loo_instalments || { count: 5, every_weeks: 10 };
  const count = weeks && weeks <= 25 ? 1 : Math.max(1, Number(inst.count) || 1);
  const each = Math.floor(cents(fees.tuition) / count);
  return Array.from({ length: count }, (_, i) => ({
    due: i === 0 || !start ? null : addDays(start, i * inst.every_weeks * 7),
    tuition: (i === 0 ? cents(fees.tuition) - each * (count - 1) : each) / 100,
    material: i === 0 ? Number(fees.material || 0) : 0,
  }));
}
// the rules a payment schedule must keep: it adds up to the fees, dates run forward, and no more than half the tuition before the course starts
function checkSchedule(app, fees, schedule, details) {
  if (!Array.isArray(schedule) || !schedule.length) throw fieldError("schedule", "Add the payment schedule");
  const t = schedule.reduce((a, r) => a + cents(r.tuition), 0);
  const m = schedule.reduce((a, r) => a + cents(r.material), 0);
  if (t !== cents(fees.tuition)) throw fieldError("schedule", `The tuition in the schedule (${dollars(t / 100)}) must equal the tuition fee (${dollars(fees.tuition)})`);
  if (m !== cents(fees.material)) throw fieldError("schedule", `The material fees in the schedule (${dollars(m / 100)}) must equal the material fee (${dollars(fees.material)})`);
  let last = "";
  schedule.slice(1).forEach((r) => {
    if (!r.due) throw fieldError("schedule", "Every payment after the first needs a due date");
    if (r.due <= last) throw fieldError("schedule", "Due dates must go forward, one after the other");
    last = r.due;
  });
  const weeks = Number((details || {}).total_weeks) || 0;
  const payMore = ((app.data || {}).extra_fees || {}).pay_more_than_50 === true;
  if (schedule.length > 1 && !payMore && weeks > 25 && cents(schedule[0].tuition) * 2 > cents(fees.tuition)) {
    throw fieldError("schedule", "The first payment is more than half the tuition fee. Only the student can ask for that on the application form.");
  }
}

async function load(id) {
  const app = await repo.find(id);
  if (!app || app.status === S.DRAFT) throw new AppError(404, "Application not found.");
  return app;
}
const course = async (app) => (await require("../repositories/courseRepo").list({ activeOnly: false })).find((c) => Number(c.id) === Number(app.course_id)) || {};

const addressLine = (d) => {
  const a = (d.addresses || {});
  const pick = a.australian && a.australian.street ? a.australian : a.overseas || {};
  return [pick.street, pick.suburb, pick.state, pick.postcode, pick.country].filter(Boolean).join(", ");
};
const oneAddress = (a) => (a ? [a.street, a.suburb, a.state, a.postcode, a.country].filter(Boolean).join(", ") : "");
const capital = (v) => (v ? String(v).replace(/_/g, " ").replace(/^./, (ch) => ch.toUpperCase()) : "");

async function variables(app, cfg, extra = {}) {
  const c = await course(app);
  const total = ["tuition_fee", "material_fee", "enrolment_fee"].map((k) => Number(extra[k] ?? c[k] ?? 0)).reduce((a, b) => a + b, 0);
  const d = app.data || {};
  return {
    student_name: main.studentName(app), ref_no: app.ref_no, course: main.courseTitle(app), cricos_code: c.cricos_code || "To be advised", campus: app.campus_name,
    start_date: longDate(app.commencement_date), duration_weeks: (d.course || {}).elicos_weeks || c.duration_weeks || "To be advised",
    tuition_fee: aud(extra.tuition_fee ?? c.tuition_fee), material_fee: aud(extra.material_fee ?? c.material_fee), enrolment_fee: aud(extra.enrolment_fee ?? c.enrolment_fee), total_fee: aud(total),
    conditions: cfg.loo_conditions, signer_name: cfg.loo_signer_name, signer_title: cfg.loo_signer_title, date: longDate(calendar.localDate()),
    first_name: ((d.student || {}).given_names || "").split(" ")[0] || "Student", student_address: addressLine(d), date_of_birth: longDate(app.date_of_birth), passport_number: (d.passport || {}).number || "", coe_number: app.coe_number || "",
  };
}

// Things for the person issuing to look at. They do not block the letter: fees can be changed on purpose.
function letterWarnings(app, l, c, cfg) {
  const out = [];
  const same = (a, b) => cents(a) === cents(b);
  const fee = (label, mine, cat) => { if (cat != null && mine != null && !same(mine, cat)) out.push(`${label} on this letter (${dollars(mine)}) is different from the course list (${dollars(cat)}).`); };
  if (c && c.id) {
    fee("The tuition fee", l.tuition_fee, c.tuition_fee);
    fee("The material fee", l.material_fee, c.material_fee);
    fee("The enrolment fee", l.enrolment_fee, c.enrolment_fee);
    const w = Number((l.details || {}).total_weeks) || 0;
    if (c.duration_weeks && w && c.course_type !== "ELICOS" && Number(c.duration_weeks) !== w) out.push(`The course length on this letter (${w} weeks) is different from the course list (${c.duration_weeks} weeks).`);
  }
  const det = l.details || {};
  if (det.start_date && app.commencement_date && det.start_date !== String(app.commencement_date).slice(0, 10)) out.push("The start date on this letter is different from the date on the application.");
  if (!cfg.letters_confirmed) out.push("The letter wording has not been confirmed by an administrator yet.");
  const open = (cfg.loo_open_points || []).filter((p) => !p.done).length;
  if (open) out.push(`${open} point${open === 1 ? "" : "s"} in the letter wording ${open === 1 ? "is" : "are"} still marked for AFC to confirm (see Application settings).`);
  return out;
}

// everything the Letter of Offer and Student Agreement PDF prints, taken from the application and the saved draft
function offerData(app, l, cfg, crs) {
  const d = app.data || {};
  const st = d.student || {};
  const det = l.details || {};
  const t = Number(l.tuition_fee || 0);
  const mat = Number(l.material_fee || 0);
  const enr = Number(l.enrolment_fee || 0);
  const sched = l.schedule || [];
  const first = sched[0] || { tuition: 0, material: 0 };
  const rows = sched.map((r, i) => {
    const e = i === 0 ? enr : 0;
    return { n: i + 1, enrolment: e ? dollars(e) : "", material: r.material ? dollars(r.material) : "", tuition: dollars(r.tuition), total: dollars(e + Number(r.material || 0) + Number(r.tuition || 0)), due: i === 0 ? "Due Now" : shortDate(r.due) };
  });
  const notes = [];
  if (cfg.loo_conditions) notes.push(`Conditions of Entry: ${cfg.loo_conditions}`);
  if (det.study_location) notes.push(`Study Location: ${det.study_location}`);
  if (det.study_mode) notes.push(`Study Mode: ${det.study_mode}`);
  String(det.notes || "").split("\n").map((x) => x.trim()).filter(Boolean).forEach((x) => notes.push(x));
  if (det.weekly_hours) notes.push(`Scheduled Weekly Hours: ${det.weekly_hours}`);
  return {
    ref: app.ref_no, provider: require("../emails/college").legal_name,
    letter: l.body, accepting: cfg.loo_accepting, terms: cfg.loo_terms,
    student: {
      first_name: tidy(st.given_names), surname: tidy(st.surname), date_of_birth: shortDate(st.date_of_birth || app.date_of_birth), gender: capital(st.gender),
      nationality: tidy(st.nationality), passport: tidy((d.passport || {}).number), phone: tidy(st.phone), email: tidy(st.email),
      overseas_address: oneAddress((d.addresses || {}).overseas), australian_address: oneAddress((d.addresses || {}).australian),
    },
    course: {
      cricos_code: tidy(crs.cricos_code), title: main.courseTitle(app), start_date: shortDate(det.start_date, 2), end_date: shortDate(det.end_date, 2),
      total_weeks: tidy(det.total_weeks), tuition_weeks: tidy(det.tuition_weeks), holiday_weeks: tidy(det.holiday_weeks),
    },
    notes,
    fees: { enrolment: dollars(enr), material: dollars(mat), tuition: dollars(t), oshc: "N/A", additional: "N/A", total: dollars(enr + mat + t), secure: dollars(enr + Number(first.material || 0) + Number(first.tuition || 0)) },
    schedule: rows,
  };
}

// ---------- Letter of Offer ----------
async function prepareLetter(actor, id, ctx) {
  need(actor, "letter");
  const app = await load(id);
  if (app.status !== S.DECISION_MADE || !["offer", "alternate_offer"].includes(app.decision)) throw new AppError(409, "A Letter of Offer can only be prepared after the decision is to offer a place.");
  if (await repo.liveLetter(id)) throw new AppError(409, "There is already a letter for this application.");
  const cfg = await main.config();
  const c = await course(app);
  const body = fill(cfg.loo_template, await variables(app, cfg));
  const details = defaultDetails(app, c, cfg);
  const schedule = c.tuition_fee == null ? null : defaultSchedule(details.start_date, Number(details.total_weeks) || 0, { tuition: c.tuition_fee, material: c.material_fee || 0 }, cfg);
  await withTransaction(async (client) => {
    const n = await repo.letterCount(id, client);
    const letterId = await repo.insertLetter(client, { appId: id, version: n + 1, body, tuition: c.tuition_fee ?? null, material: c.material_fee ?? null, enrolment: c.enrolment_fee ?? null, details, schedule, userId: actor.id });
    await repo.log(client, { appId: id, from: app.status, to: app.status, actorId: actor.id, note: "Letter of Offer draft prepared" });
    await audit.log({ actorId: actor.id, action: "student_application.letter_prepared", entityType: "student_application", entityId: id, after: { letter: letterId }, ...ctx }, client);
  });
}
async function saveLetter(actor, id, body, ctx) {
  need(actor, "letter");
  await load(id);
  const l = await repo.liveLetter(id);
  if (!l || l.status !== "draft") throw new AppError(409, "There is no draft letter to change.");
  await withTransaction(async (client) => {
    // a draft made before the agreement layout existed has no dates or schedule yet: start from the usual ones
    const app = await load(id);
    const crs = await course(app);
    const cfg = await main.config();
    const usual = Object.keys(l.details || {}).length ? {} : defaultDetails(app, crs, cfg);
    const details = { ...usual, ...(l.details || {}), ...(body.details || {}) };
    let schedule = body.schedule || l.schedule || null;
    if (!schedule && body.tuition_fee != null) schedule = defaultSchedule(details.start_date, Number(details.total_weeks) || 0, { tuition: body.tuition_fee, material: body.material_fee ?? 0 }, cfg);
    if (schedule && body.tuition_fee != null) checkSchedule(app, { tuition: body.tuition_fee, material: body.material_fee ?? 0 }, schedule, details);
    await repo.saveLetter(client, l.id, { body: body.body, tuition: body.tuition_fee ?? null, material: body.material_fee ?? null, enrolment: body.enrolment_fee ?? null, details, schedule });
    await audit.log({ actorId: actor.id, action: "student_application.letter_edited", entityType: "student_application", entityId: id, ...ctx }, client);
  });
}
async function issueLetter(actor, id, ctx) {
  need(actor, "issueLetter");
  const app = await load(id);
  const l = await repo.liveLetter(id);
  if (!l || l.status !== "draft") throw new AppError(409, "There is no draft letter to issue.");
  const cfg = await main.config();
  if (!cfg.letters_confirmed) throw new AppError(409, "The Letter of Offer wording has not been confirmed yet. An administrator must confirm it on the Application settings screen.");
  if (l.tuition_fee === null) throw fieldError("tuition_fee", "Enter the tuition fee before issuing");
  const open = leftover(l.body);
  if (open.length) throw fieldError("body", `Fill in or remove: ${open.join(", ")}`);
  checkSchedule(app, { tuition: l.tuition_fee, material: l.material_fee ?? 0 }, l.schedule, l.details);
  if (!cfg.loo_terms || !cfg.loo_accepting) throw new AppError(409, "The terms and the acceptance wording are empty. Add them on the Application settings screen.");
  const buffer = await offerPdf.render(offerData(app, l, cfg, await course(app)));
  const saved = await storage.save(buffer, "pdf", "students", { trusted: true });
  try {
    await withTransaction(async (client) => {
      const fileId = await ddRepo.insertFile(client, { kind: "letter_of_offer", name: `Letter of Offer - ${main.clean(main.studentName(app))} - ${app.ref_no}.pdf`, ...saved, mime: "application/pdf", actorId: actor.id });
      await repo.issueLetter(client, l.id, { fileId, userId: actor.id });
      await repo.log(client, { appId: id, from: app.status, to: app.status, actorId: actor.id, note: `Letter of Offer issued (version ${l.version})` });
      await audit.log({ actorId: actor.id, action: "student_application.letter_issued", entityType: "student_application", entityId: id, after: { letter: l.id, version: l.version }, ...ctx }, client);
    });
  } catch (e) { await storage.remove(saved.key); throw e; }
  await tellAgent(app, "Your student's Letter of Offer is ready", "The Letter of Offer is ready to download from the application page.");
}
// a new version after an issue: the old one stays on record as superseded
async function reviseLetter(actor, id, { reason } = {}, ctx) {
  need(actor, "issueLetter");
  if (!reason || String(reason).trim().length < 5) throw fieldError("reason", "Say why the letter is being withdrawn");
  const app = await load(id);
  const l = await repo.liveLetter(id);
  if (!l || l.status !== "issued") throw new AppError(409, "Only an issued letter can be revised.");
  if (app.status === S.COE_ISSUED || app.payment_confirmed_at) throw new AppError(409, "Payment has been confirmed, so the letter can no longer be changed.");
  await withTransaction(async (client) => {
    await repo.supersedeLetter(client, l.id, { reason: String(reason).trim(), userId: actor.id });
    await repo.insertLetter(client, { appId: id, version: l.version + 1, body: l.body, tuition: l.tuition_fee, material: l.material_fee, enrolment: l.enrolment_fee, details: l.details, schedule: l.schedule, userId: actor.id });
    await repo.log(client, { appId: id, from: app.status, to: app.status, actorId: actor.id, note: `Letter of Offer version ${l.version} withdrawn for revision: ${String(reason).trim()}` });
    await audit.log({ actorId: actor.id, action: "student_application.letter_revised", entityType: "student_application", entityId: id, metadata: { version: l.version, reason: String(reason).trim() }, ...ctx }, client);
  });
}

// ---------- payment, CoE, VoE ----------
async function confirmPayment(actor, id, { note }, ctx) {
  need(actor, "confirmPayment");
  const app = await load(id);
  const l = await repo.liveLetter(id);
  if (app.status !== S.DECISION_MADE || !l || l.status !== "issued") throw new AppError(409, "Payment can be confirmed after the Letter of Offer has been issued.");
  if (app.payment_confirmed_at) throw new AppError(409, "Payment has already been confirmed.");
  await withTransaction(async (client) => {
    await repo.confirmPayment(client, id, { note, userId: actor.id });
    await repo.log(client, { appId: id, from: app.status, to: app.status, actorId: actor.id, note: "Payment confirmed" });
    await audit.log({ actorId: actor.id, action: "student_application.payment_confirmed", entityType: "student_application", entityId: id, after: { note }, ...ctx }, client);
  });
  const custom = (await main.config()).email_text;
  for (const u of await taskRepo.usersWithRoles([ROLES.COE_ADMIN])) {
    email.sendStudentAppReadyForCoe({ custom, to: u.email, firstName: u.first_name, ref: app.ref_no, studentName: main.studentName(app), link: `${env.frontendUrl}/coms/applications/${id}` });
  }
}
async function recordCoe(actor, id, body, ctx) {
  need(actor, "recordCoe");
  const app = await load(id);
  if (app.status !== S.DECISION_MADE || !app.payment_confirmed_at) throw new AppError(409, "A CoE can be recorded once payment has been confirmed.");
  if (body.issued_on > calendar.localDate()) throw fieldError("issued_on", "The date is in the future");
  let saved = null; let up = null;
  if (body.file) { up = parseUpload(body.file); saved = await storage.save(up.buffer, up.ext, "students", { actorId: actor.id }); }
  try {
    await withTransaction(async (client) => {
      const fileId = saved ? await ddRepo.insertFile(client, { kind: "coe_confirmation", name: up.name, ...saved, mime: up.mime, actorId: actor.id }) : null;
      await repo.recordCoe(client, id, { number: body.coe_number, issuedOn: body.issued_on, fileId, userId: actor.id });
      await repo.log(client, { appId: id, from: app.status, to: S.COE_ISSUED, actorId: actor.id, note: `CoE ${body.coe_number} recorded` });
      await audit.log({ actorId: actor.id, action: "student_application.coe_recorded", entityType: "student_application", entityId: id, after: { coe_number: body.coe_number, issued_on: body.issued_on }, ...ctx }, client);
    });
  } catch (e) { if (saved) await storage.remove(saved.key); throw e; }
  await tellAgent(app, "CoE issued", `The Confirmation of Enrolment ${body.coe_number} has been issued for this student.`);
}
// A Verification of Enrolment is issued instead of a CoE, to a student who is not required to have a CoE.
const dmy = (d) => (d ? `${String(d).slice(8, 10)}/${String(d).slice(5, 7)}/${String(d).slice(0, 4)}` : "");
async function issueVoe(actor, id, body, ctx) {
  need(actor, "recordCoe");
  const app = await load(id);
  if (app.status !== S.DECISION_MADE || !["offer", "alternate_offer"].includes(app.decision) || !app.payment_confirmed_at) throw new AppError(409, "A Verification of Enrolment can be issued once payment has been confirmed.");
  if (app.coe_number) throw new AppError(409, "A CoE has been recorded for this student. A Verification of Enrolment is only for students who do not need a CoE.");
  if (app.voe_issued_at) throw new AppError(409, "The Verification of Enrolment has already been issued.");
  const cfg = await main.config();
  if (!cfg.letters_confirmed) throw new AppError(409, "The letter wording has not been confirmed yet. An administrator must confirm it on the Application settings screen.");
  const studentId = String((body || {}).student_id || "").trim();
  if (!studentId) throw fieldError("student_id", "Enter the student's ID");
  if (!String(cfg.voe_template).includes("{{details}}")) throw new AppError(409, "The Verification of Enrolment template must contain {{details}} where the student and course tables go.");
  const c = await course(app);
  const letter = await repo.liveLetter(id);
  const det = (letter && letter.details) || defaultDetails(app, c, cfg);
  const d = app.data || {};
  const st = d.student || {};
  const vars = { ...(await variables(app, cfg)), details: "{{details}}", date_short: dmy(calendar.localDate()), college_name: college.name, college_phone: college.phone, college_email: college.email,
    his_her: st.gender === "male" ? "his" : st.gender === "female" ? "her" : "their" };
  const text = fill(cfg.voe_template, vars);
  const open = leftover(text).filter((x) => x !== "{{details}}");
  if (open.length) throw new AppError(409, `The Verification of Enrolment template has unknown fields: ${open.join(", ")}`);
  const [before, after] = text.split("{{details}}");
  const cap = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : "");
  const tables = [
    { heading: "Student's Details", rows: [["Student's ID", studentId], ["Student's Name", main.studentName(app)], ["Gender", cap(st.gender)], ["Date of Birth", dmy(app.date_of_birth)], ["Country of Birth", st.country_of_birth || ""]] },
    { heading: "Course Details", rows: [["Provider", `${college.legal_name} T/A ${college.name}`], ["Course Code & Title", main.courseTitle(app)], ["CRICOS Code", c.cricos_code || "To be advised"], ["Course Start Date", dmy(det.start_date || app.commencement_date)],
      ["Course End Date", dmy(det.end_date)], ["Location", det.study_location || app.campus_name || ""]] },
  ];
  const buffer = await pdf.renderVoe({ title: "Verification of Enrolment", before, after, tables, ref: app.ref_no });
  const saved = await storage.save(buffer, "pdf", "students", { trusted: true });
  try {
    await withTransaction(async (client) => {
      const fileId = await ddRepo.insertFile(client, { kind: "voe", name: `Verification of Enrolment - ${main.clean(main.studentName(app))} - ${app.ref_no}.pdf`, ...saved, mime: "application/pdf", actorId: actor.id });
      await repo.recordVoe(client, id, { fileId, userId: actor.id, studentNumber: studentId });
      await repo.log(client, { appId: id, from: app.status, to: S.COE_ISSUED, actorId: actor.id, note: "Verification of Enrolment issued (no CoE required)" });
      await audit.log({ actorId: actor.id, action: "student_application.voe_issued", entityType: "student_application", entityId: id, after: { student_id: studentId }, ...ctx }, client);
    });
  } catch (e) { await storage.remove(saved.key); throw e; }
  await tellAgent(app, "Verification of Enrolment ready", "The Verification of Enrolment is ready to download from the application page.");
}

async function tellAgent(app, subject, message) {
  const user = app.created_by && (await taskRepo.userById(app.created_by));
  if (!user) return;
  await notes.notify(user.id, { title: `${app.ref_no}: ${subject}`, body: message, link: `/agent/applications/${app.id}`, kind: "application", entityType: "student_application", entityId: app.id });
  email.sendStudentAppUpdate({ to: user.email, firstName: user.first_name, ref: app.ref_no, studentName: main.studentName(app), subject, message, link: `${env.frontendUrl}/agent/applications/${app.id}` });
}

// ---------- downloads (the agent sees only what has been issued) ----------
async function outputs(app) {
  const l = await repo.liveLetter(app.id);
  const list = [];
  if (l && l.status === "issued") list.push({ kind: "letter", label: "Letter of Offer", at: l.issued_at });
  if (app.coe_file_id) list.push({ kind: "coe", label: `Confirmation of Enrolment ${app.coe_number}`, at: app.updated_at });
  if (app.voe_file_id) list.push({ kind: "voe", label: "Verification of Enrolment", at: app.voe_issued_at });
  return list;
}
async function history(actor, id) {
  if (!APP_PERMS.read.includes(actor.role)) throw new AppError(403, "You do not have permission to do that.");
  await load(id);
  return repo.letterHistory(id);
}
async function openVersion(actor, id, letterId, ctx) {
  if (!APP_PERMS.read.includes(actor.role)) throw new AppError(403, "You do not have permission to do that.");
  const app = await load(id);
  const l = await repo.letterById(id, letterId);
  const f = l && l.file_id && (await repo.fileOf(l.file_id));
  if (!f || !(await storage.exists(f.storage_key))) throw new AppError(404, "File not found.");
  await audit.log({ actorId: actor.id, action: "coms.file_downloaded", entityType: "file", entityId: f.id, metadata: { kind: "letter_of_offer", version: l.version, application: app.ref_no }, ...ctx });
  return { stream: storage.createReadStream(f.storage_key), name: f.original_name, mime: f.mime_type, size: f.size_bytes };
}
async function openOutput(actor, id, kind, ctx) {
  const app = await load(id);
  if (actor.role === ROLES.AGENT) {
    const agent = await require("../repositories/comsAgentRepo").findByPortalUser(actor.id);
    if (!agent || agent.id !== app.agent_id) throw new AppError(404, "Application not found.");
  } else if (!APP_PERMS.read.includes(actor.role)) throw new AppError(403, "You do not have permission to do that.");
  const l = await repo.liveLetter(id);
  const fileId = kind === "letter" ? (l && l.status === "issued" ? l.file_id : null) : kind === "coe" ? app.coe_file_id : app.voe_file_id;
  const f = fileId && (await repo.fileOf(fileId));
  if (!f || !(await storage.exists(f.storage_key))) throw new AppError(404, "File not found.");
  await audit.log({ actorId: actor.id, action: "coms.file_downloaded", entityType: "file", entityId: f.id, metadata: { kind, application: app.ref_no }, ...ctx });
  return { stream: storage.createReadStream(f.storage_key), name: f.original_name, mime: f.mime_type, size: f.size_bytes };
}

module.exports = { letterWarnings, course, offerData, defaultDetails, defaultSchedule, checkSchedule, prepareLetter, saveLetter, issueLetter, reviseLetter, history, openVersion, confirmPayment, recordCoe, issueVoe, outputs, openOutput, variables };
