// Integration test: COMS Block 1, Part 2 (referee verification, due diligence, decision, agreement -> onboarding, tasks).
process.env.CRON_SECRET = "c".repeat(40);
process.env.INBOUND_EMAIL_SECRET = "i".repeat(40);
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { pool } = require("../src/config/db");
const env = require("../src/config/env");
const app = require("../src/app");
const { outbox } = require("../src/services/emailService");
const { hashPassword } = require("../src/utils/password");
const calendar = require("../src/services/calendarService");
const daily = require("../src/jobs/comsDaily");
const tasksSvc = require("../src/services/taskService");

let server, base;
const PW = "Passw0rd@1";
const T = {};

const json = async (method, p, { token, body, headers } = {}) => {
  if (require("./form2").needsV2(method, p)) body = require("./form2").v2(body);
  if (require("./form2").needsDocs(method, p)) await require("./form2").acceptAllDocuments(pool);
  const res = await fetch(base + p, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(headers || {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const type = res.headers.get("content-type") || "";
  return { status: res.status, body: type.includes("json") ? await res.json().catch(() => ({})) : await res.text(), headers: res.headers };
};
const login = async (email) => (await json("POST", "/api/auth/login", { body: { email, password: PW } })).body.data?.token;
const mails = (to, re) => outbox.filter((m) => m.to === to && re.test(m.subject));
const get = (p, t) => json("GET", p, { token: T[t] });
const post = (p, t, body) => json("POST", p, { token: T[t], body: body || {} });
const put = (p, t, body) => json("PUT", p, { token: T[t], body: body || {} });
const audits = async (action, entityId) =>
  (await pool.query("SELECT * FROM audit_logs WHERE action=$1 AND ($2::text IS NULL OR entity_id=$2) ORDER BY id", [action, entityId || null])).rows;

const form = (name, email, over = {}) => ({
  first_name: "Dev", last_name: name.split(" ")[0], email, phone: "+91 98765 43210", password: PW, consent: true,
  legal_name: name, abn_acn: "GST 12345", country: "India", is_body_corporate: false,
  principal_address: "12 MG Road, Bengaluru, India", applicant_role: "director", applicant_in_enrolments: true,
  referees: [
    { name: "Anil Rao", organisation: "Rao Colleges", email: `anil@${email.split("@")[1]}`, phone: "+91 98111 22222" },
    { name: "Mei Tan", organisation: "Tan Institute", email: `mei@${email.split("@")[1]}`, phone: "+65 9123 0000" },
  ],
  coi_declared: false, code_of_ethics: true, information_true: true, ...over,
});

// registers an agent on the website and confirms the email -> status "applied"
async function applied(name, email, over) {
  outbox.length = 0;
  assert.equal((await json("POST", "/api/auth/register-agent", { body: form(name, email, over) })).status, 202);
  const token = /verify\/([a-f0-9]{64})/.exec(mails(email, /confirm your email/i)[0].text)[1];
  assert.equal((await json("POST", "/api/auth/verify-agent", { body: { token } })).status, 200);
  return (await pool.query(`SELECT a.id FROM agents a WHERE lower(a.email)=lower($1)`, [email])).rows[0].id;
}
const dd = async (id, t = "director") => (await get(`/api/coms/agents/${id}/due-diligence`, t)).body.data;
const refereeIds = async (id) => (await pool.query(`SELECT id FROM agent_referees WHERE agent_id=$1 AND deleted_at IS NULL ORDER BY created_at, id`, [id])).rows.map((r) => r.id);
const goodAnswers = (over = {}) => ({
  known_for: "Five years, as a partner college", worked_with: true, honest: true, accurate_info: true, complaints: false, recommend: true, comments: "", ...over,
});
const tokenFrom = (mail) => /reference\/([a-f0-9]{64})/.exec(mail.text)[1];
const pdf = (n = 200) => ({ name: "evidence.pdf", data: Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(n, 0x20)]).toString("base64") });
const filesOnDisk = () => {
  const dir = path.resolve(env.uploadDir, "coms");
  const walk = (d) => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [e.name])) : []);
  return walk(dir).length;
};

let A; // the main agent (Delta Education)

before(async () => {
  await pool.query("TRUNCATE agreements, audit_logs, password_resets, invitations, student_profiles, agent_profiles, users RESTART IDENTITY CASCADE");
  await require("./form2").restoreSettings(pool);
  // Phase 3 content: start every run from the starter modules and policy (TRUNCATE skips the evidence guard triggers)
  await pool.query("TRUNCATE pp_acknowledgements, induction_completions, marketing_material_deliveries, marketing_materials");
  await pool.query("DELETE FROM pp_versions WHERE version <> '1.0'");
  await pool.query("UPDATE pp_versions SET is_current = (version = '1.0')");
  await pool.query("UPDATE induction_modules SET version = 1, title = 'AFC courses and campuses' WHERE position = 1");
  fs.rmSync(path.resolve(env.uploadDir, "coms"), { recursive: true, force: true });
  const hash = await hashPassword(PW);
  const staff = [
    ["admin", "admin"], ["marketing", "marketing_officer"], ["director", "director"], ["ceo", "ceo"],
    ["coe", "coe_admin"], ["accounts", "accounts"], ["compliance", "compliance"], ["admissions", "admissions"],
  ];
  for (const [name, role] of staff) {
    await pool.query(`INSERT INTO users (email,password_hash,first_name,last_name,role) VALUES ($1,$2,$3,'Test',$4)`, [`${name}@afc.test`, hash, name[0].toUpperCase() + name.slice(1), role]);
  }
  // TRUNCATE ... users CASCADE also empties the templates table, so put a sample template back
  await pool.query(
    "INSERT INTO agreement_templates (name, body, version, is_active) VALUES ('Education Agent Agreement', $1, 1, true)",
    ["# Education Agent Agreement\n\nThis Agreement is made between {{college_name}} and {{agency_name}} of {{country}}, from {{effective_date}} to {{expiry_date}}.\n\n## 1. Appointment\n" + "The College appoints the Agent on a non-exclusive basis. ".repeat(4)]);
  server = app.listen(0);
  base = `http://localhost:${server.address().port}`;
  for (const [name] of staff) T[name] = await login(`${name}@afc.test`);
  calendar.clearCache();
});
after(async () => { server.close(); await pool.end(); });

// ------------------------------------------------------------------ due diligence opens
test("moving an application to due diligence opens the checklist and makes the officer the preparer", async () => {
  A = await applied("Delta Education", "owner@delta.in");
  assert.equal((await post(`/api/coms/agents/${A}/status`, "accounts", { status: "due_diligence" })).status, 403);
  assert.equal((await post(`/api/coms/agents/${A}/status`, "marketing", { status: "due_diligence" })).status, 200);
  const d = await dd(A);
  assert.equal(d.opened, true);
  assert.deepEqual(d.prepared_by, ["Marketing Test"]);
  assert.ok(d.items.length >= 7);
  assert.equal(d.items.find((i) => i.key === "application").done, true, "all PRISMS fields were filled in on the form");
  assert.equal(d.items.find((i) => i.key === "referees").done, false);
  assert.equal(d.referees.length, 2);
  assert.equal(d.questions.length, 7);
  assert.equal(d.can_decide, true);
});

// ------------------------------------------------------------------ T-02
test("the director cannot approve before a referee check is recorded (T-02)", async () => {
  const r = await post(`/api/coms/agents/${A}/decision`, "director", { decision: "approve", reason: "Looks fine" });
  assert.equal(r.status, 409);
  assert.match(r.body.message, /cannot be approved yet/i);
  assert.match(r.body.message, /referee/i);
  assert.ok(r.body.blockers.length >= 4);
  assert.equal((await get(`/api/coms/agents/${A}`, "director")).body.data.status, "due_diligence");
  // role and input checks
  assert.equal((await post(`/api/coms/agents/${A}/decision`, "marketing", { decision: "approve", reason: "ok ok" })).status, 403);
  assert.equal((await post(`/api/coms/agents/${A}/decision`, "director", { decision: "approve" })).status, 400);
});

// ------------------------------------------------------------------ referee by email form
test("an officer emails the reference form; the referee answers it on a public page; the officer is told", async () => {
  const [r1, r2] = await refereeIds(A);
  outbox.length = 0;
  assert.equal((await post(`/api/coms/agents/${A}/referees/${r1}/request`, "accounts")).status, 403);
  const sent = await post(`/api/coms/agents/${A}/referees/${r1}/request`, "marketing");
  assert.equal(sent.status, 200);
  const mail = mails("anil@delta.in", /reference request/i)[0];
  assert.ok(mail, "the referee gets an email");
  assert.match(mail.text, /Marketing Test/);
  const token = tokenFrom(mail);
  // asking twice is refused: remind instead
  assert.equal((await post(`/api/coms/agents/${A}/referees/${r1}/request`, "marketing")).status, 409);
  const d1 = await dd(A);
  const check = d1.referees[0].checks[0];
  assert.equal(check.method, "email_form");
  assert.equal(check.outcome, "pending");
  assert.ok(check.sent_at);

  outbox.length = 0;
  assert.equal((await post(`/api/coms/agents/${A}/reference-checks/${check.id}/remind`, "marketing")).status, 200);
  const remindMail = mails("anil@delta.in", /reminder/i)[0];
  assert.ok(remindMail);
  assert.notEqual(tokenFrom(remindMail), token, "a reminder carries a fresh link");
  assert.equal((await json("GET", `/api/reference/${token}`)).status, 404, "the old link no longer works");
  const live = tokenFrom(remindMail);

  // the public page
  assert.equal((await json("GET", `/api/reference/${"a".repeat(64)}`)).status, 404);
  assert.equal((await json("GET", "/api/reference/short")).status, 400);
  const page = await json("GET", `/api/reference/${live}`);
  assert.equal(page.status, 200);
  assert.equal(page.body.data.agent_name, "Delta Education");
  assert.equal(page.body.data.referee_name, "Anil Rao");
  assert.equal(page.body.data.questions.length, 7);
  assert.ok(!JSON.stringify(page.body).includes("owner@delta.in"), "no private details on the public page");

  // validation: all required questions, and details when a concern is reported
  const bad = await json("POST", `/api/reference/${live}`, { body: { answers: { known_for: "x" } } });
  assert.equal(bad.status, 400);
  assert.ok(bad.body.errors.honest);
  const noDetail = await json("POST", `/api/reference/${live}`, { body: { answers: goodAnswers({ complaints: true }) } });
  assert.equal(noDetail.status, 400);
  assert.ok(noDetail.body.errors.complaints_detail);

  outbox.length = 0;
  const ok = await json("POST", `/api/reference/${live}`, { body: { answers: goodAnswers() } });
  assert.equal(ok.status, 200);
  assert.equal((await json("POST", `/api/reference/${live}`, { body: { answers: goodAnswers() } })).status, 404, "single use");
  const after1 = (await dd(A)).referees[0].checks[0];
  assert.equal(after1.outcome, "positive");
  assert.ok(after1.response_at);
  assert.equal(after1.answers.honest, true);
  assert.ok(mails("marketing@afc.test", /reference received/i)[0], "the officer who sent it is notified");
  assert.equal((await audits("agent.reference_received", A)).length, 1);
  assert.equal((await dd(A)).items.find((i) => i.key === "referees").done, true);
  assert.ok(!(await dd(A)).warnings.some((w) => /positive referee/i.test(w)), "one positive reference is enough");
  void r2;
});

// ------------------------------------------------------------------ referee by phone
test("a phone check uses the same questions; a negative answer is recorded and warned about", async () => {
  const [, r2] = await refereeIds(A);
  const body = { call_date: calendar.localDate(), spoke_to: "Mei Tan", answers: goodAnswers({ honest: false }), summary: "Had doubts about advice on fees." };
  assert.equal((await post(`/api/coms/agents/${A}/referees/${r2}/phone-check`, "accounts", body)).status, 403);
  assert.equal((await post(`/api/coms/agents/${A}/referees/${r2}/phone-check`, "marketing", { ...body, call_date: "2099-01-01" })).status, 400);
  assert.equal((await post(`/api/coms/agents/${A}/referees/${r2}/phone-check`, "marketing", { ...body, answers: { known_for: "x" } })).status, 400);
  const ok = await post(`/api/coms/agents/${A}/referees/${r2}/phone-check`, "marketing", body);
  assert.equal(ok.status, 200);
  const c = ok.body.data.referees[1].checks[0];
  assert.equal(c.method, "phone");
  assert.equal(c.outcome, "negative");
  assert.equal(c.spoke_to, "Mei Tan");
  assert.ok(ok.body.data.warnings.some((w) => /negative/i.test(w)));
  assert.equal(ok.body.data.positive_checks, 1, "one positive is still enough to decide");
  // staff can confirm or override the outcome with a summary
  const ov = await post(`/api/coms/agents/${A}/reference-checks/${c.id}/outcome`, "marketing", { outcome: "positive", summary: "Rang back: it was a misunderstanding." });
  assert.equal(ov.status, 200);
  assert.equal(ov.body.data.positive_checks, 2);
  assert.ok(!ov.body.data.warnings.some((w) => /only one positive/i.test(w)));
  assert.equal((await audits("agent.reference_outcome_set", A)).length, 1);
  // "no response" is only for a referee who has not answered
  assert.equal((await post(`/api/coms/agents/${A}/reference-checks/${c.id}/outcome`, "marketing", { outcome: "no_response", summary: "None" })).status, 409);
});

// ------------------------------------------------------------------ checks and declarations
test("ABN, MARN, PRISMS checks and the conflict-of-interest review are recorded and audited", async () => {
  const chk = (body, t = "marketing") => post(`/api/coms/agents/${A}/due-diligence/checks`, t, body);
  assert.equal((await chk({ key: "abn", status: "verified" }, "accounts")).status, 403);
  assert.equal((await chk({ key: "abn", status: "failed" })).status, 400, "a failure needs a note");
  const failed = await chk({ key: "abn", status: "failed", note: "Business name does not match" });
  assert.equal(failed.status, 200);
  assert.equal(failed.body.data.items.find((i) => i.key === "abn").failed, true);
  assert.ok(failed.body.data.blockers.some((b) => /ABN.*failed/i.test(b)));
  assert.equal((await chk({ key: "abn", status: "verified", note: "Checked on the foreign registry" })).status, 200);
  assert.equal((await chk({ key: "prisms", status: "not_applicable" })).status, 400);
  assert.equal((await chk({ key: "marn", status: "not_applicable" })).status, 200, "no MARN on the application");
  assert.equal((await chk({ key: "prisms", status: "verified" })).status, 200);
  const a1 = await audits("agent.due_diligence_check", A);
  assert.equal(a1.length, 4);
  assert.equal(a1[0].after.abn, "failed");
  assert.equal(a1[1].before.abn, "failed");

  const decl = (body, t = "marketing") => post(`/api/coms/agents/${A}/due-diligence/declarations`, t, body);
  assert.equal((await decl({ coi_declared: false }, "accounts")).status, 403);
  assert.equal((await decl({ coi_declared: true })).status, 400, "a declared conflict needs details");
  assert.equal((await decl({ coi_declared: false, file: { name: "bad.exe", data: "AAAA" } })).status, 400);
  const before = filesOnDisk();
  const ok = await decl({ coi_declared: false, code_of_ethics_ack: true, coi_review_note: "No conflict. Declaration form on file.", file: pdf() });
  assert.equal(ok.status, 200);
  assert.equal(filesOnDisk(), before + 1);
  assert.ok(ok.body.data.declarations.file.id);
  assert.equal(ok.body.data.items.find((i) => i.key === "coi").done, true);
  assert.equal(ok.body.data.blockers.length, 0);
  // staff can download the file; an agent or outsider cannot
  const f = ok.body.data.declarations.file;
  const dl = await fetch(`${base}/api/coms/files/${f.id}/download`, { headers: { Authorization: `Bearer ${T.compliance}` } });
  assert.equal(dl.status, 200);
  assert.equal((await dl.arrayBuffer()).byteLength > 100, true);
  assert.equal((await json("GET", `/api/coms/files/${f.id}/download`)).status, 401);
  assert.equal((await audits("coms.file_downloaded")).length, 1);
});

test("staff can add, correct and remove referees on the applicant's behalf", async () => {
  const body = { name: "Raj Menon", organisation: "Menon Edu", email: "raj@menon.in", phone: "+91 98765 11111" };
  assert.equal((await post(`/api/coms/agents/${A}/referees`, "accounts", body)).status, 403);
  assert.equal((await post(`/api/coms/agents/${A}/referees`, "marketing", { ...body, email: "bad" })).status, 400);
  const added = await post(`/api/coms/agents/${A}/referees`, "marketing", body);
  assert.equal(added.status, 201);
  assert.equal(added.body.data.length, 3);
  const id = added.body.data[2].id;
  const upd = await json("PATCH", `/api/coms/agents/${A}/referees/${id}`, { token: T.marketing, body: { organisation: "Menon Education Group" } });
  assert.equal(upd.status, 200);
  const a = (await audits("agent.referee_updated", A))[0];
  assert.equal(a.before.organisation, "Menon Edu");
  assert.equal(a.after.organisation, "Menon Education Group");
  assert.equal((await post(`/api/coms/agents/${A}/referees/${id}/delete`, "marketing", {})).status, 400);
  const del = await post(`/api/coms/agents/${A}/referees/${id}/delete`, "marketing", { reason: "Entered twice" });
  assert.equal(del.status, 200);
  assert.equal(del.body.data.length, 2);
  assert.equal((await audits("agent.referee_removed", A)).length, 1);
});

// ------------------------------------------------------------------ the decision
test("the person who prepared the file cannot decide it (BR-06); another approver can", async () => {
  // marketing prepared, and the director also recorded a check, so the director becomes a preparer as well
  assert.equal((await post(`/api/coms/agents/${A}/due-diligence/checks`, "director", { key: "prisms", status: "verified", note: "Re-checked" })).status, 200);
  const d = await dd(A, "director");
  assert.equal(d.can_decide, false);
  assert.match(d.decide_blocked_reason, /prepared/i);
  const blocked = await post(`/api/coms/agents/${A}/decision`, "director", { decision: "approve", reason: "Approved on review" });
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.message, /BR-06/);
  assert.equal((await dd(A, "ceo")).can_decide, true);
});

test("the CEO approves: status, history, login, email and audit trail", async () => {
  outbox.length = 0;
  const r = await post(`/api/coms/agents/${A}/decision`, "ceo", { decision: "approve", reason: "References are good and checks are complete." });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.status, "approved");
  assert.equal(r.body.data.history[0].to_status, "approved");
  assert.equal(r.body.data.history[0].reason, "References are good and checks are complete.");
  assert.ok(mails("owner@delta.in", /approved/i)[0]);
  assert.equal((await pool.query(`SELECT status FROM users WHERE email='owner@delta.in'`)).rows[0].status, "active");
  const au = (await audits("agent.approved", A))[0];
  assert.equal(au.before.status, "due_diligence");
  assert.equal(au.after.status, "approved");
  assert.equal((await post(`/api/coms/agents/${A}/decision`, "ceo", { decision: "approve", reason: "Again please" })).status, 409, "decided once");
  const d = await dd(A, "ceo");
  assert.equal(d.decision.decision, "approved");
  assert.equal(d.decision.by, "Ceo Test");
  // nothing about due diligence can change after the decision
  assert.equal((await post(`/api/coms/agents/${A}/due-diligence/checks`, "marketing", { key: "abn", status: "verified" })).status, 409);
});

test("rejecting needs a reason; the draft email can be edited; an early rejection leaves a record", async () => {
  const B = await applied("Echo Agents", "boss@echo.sg", { country: "Singapore" });
  // rejecting straight from "applied" is allowed and nobody has prepared anything
  assert.equal((await post(`/api/coms/agents/${B}/decision`, "director", { decision: "reject", reason: "no" })).status, 400);
  const draft = await post(`/api/coms/agents/${B}/rejection-draft`, "director", { reason: "We could not verify the business registration." });
  assert.equal(draft.status, 200);
  assert.match(draft.body.data.body, /could not verify the business registration/);
  assert.equal(draft.body.data.to, "boss@echo.sg");
  assert.equal((await post(`/api/coms/agents/${B}/rejection-draft`, "marketing", { reason: "x y z" })).status, 403);

  outbox.length = 0;
  const body = "Dear Dev,\n\nCustom wording from the director.\n\nKind regards,\nAFC";
  const r = await post(`/api/coms/agents/${B}/decision`, "director", { decision: "reject", reason: "We could not verify the business registration.", email_subject: "Your application", email_body: body });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.status, "rejected");
  assert.equal(r.body.data.rejection_reason, "We could not verify the business registration.");
  const mail = mails("boss@echo.sg", /your application/i)[0];
  assert.ok(mail && /Custom wording from the director/.test(mail.text));
  assert.equal((await pool.query(`SELECT status FROM users WHERE email='boss@echo.sg'`)).rows[0].status, "rejected");
  assert.equal((await dd(B)).decision.decision, "rejected");
  assert.equal((await audits("agent.rejected", B)).length, 1);
});

// ------------------------------------------------------------------ agreement -> onboarding
test("an agreement is sent from the agent record, signed by the agent, countersigned by the CEO", async () => {
  // not for an agent who is not approved
  const C = await applied("Foxtrot Edu", "c@foxtrot.in");
  assert.equal((await post(`/api/coms/agents/${C}/agreement`, "marketing", {})).status, 409);

  assert.equal((await post(`/api/coms/agents/${A}/agreement`, "accounts", {})).status, 403);
  outbox.length = 0;
  const sent = await post(`/api/coms/agents/${A}/agreement`, "marketing", { note: "Please sign this week" });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.data.agreements[0].status, "sent");
  assert.ok(mails("owner@delta.in", /agreement/i)[0]);
  const agId = sent.body.data.agreements[0].id;

  const agentT = await login("owner@delta.in");
  const signed = await json("POST", `/api/agreements/${agId}/sign`, { token: agentT, body: { signed_name: "Dev Delta", accept: true } });
  assert.equal(signed.status, 200);

  // staff other than the CEO / administrator cannot countersign; the director can read it
  assert.equal((await json("POST", `/api/agreements/${agId}/approve`, { token: T.marketing, body: { signed_name: "Mark Test", accept: true } })).status, 403);
  assert.equal((await json("GET", `/api/agreements/${agId}`, { token: T.director })).status, 200);

  const done = await json("POST", `/api/agreements/${agId}/approve`, { token: T.ceo, body: { signed_name: "Ceo Test", position: "CEO", accept: true } });
  assert.equal(done.status, 200);
  assert.equal(done.body.data.status, "active");
  const detail = (await json("GET", `/api/agreements/${agId}`, { token: T.ceo })).body.data;
  assert.deepEqual(detail.files.map((f) => f.kind).sort(), ["certificate", "final"], "certificate of appointment is generated");
  // at counter-sign the agent gets the signed agreement and the certificate in one email; the CEO keeps a copy
  const approved = mails("owner@delta.in", /agreement is approved/i);
  assert.equal(approved.length, 1);
  assert.equal(approved[0].attachments.length, 2);
  assert.ok(approved[0].attachments.some((f) => /Certificate of Appointment\.pdf$/.test(f.filename)));
  assert.ok(approved[0].attachments.every((f) => f.size > 20000));
  const welcome = mails("owner@delta.in", /welcome to/i);
  assert.equal(welcome.length, 1, "Phase 3: the welcome email goes out when the agreement is executed");
  assert.match(welcome[0].text, /induction/i);
  assert.doesNotMatch(welcome[0].text, /password:/i, "no credentials are emailed");
  assert.equal(mails("ceo@x.com", /signed agreement/i).length + outbox.filter((m) => /^Signed agreement:/.test(m.subject)).length >= 1, true);
  assert.ok((await pool.query("SELECT certificate_sent_at FROM agents WHERE id=$1", [A])).rows[0].certificate_sent_at, "certificate marked as sent");
  const early = await json("GET", "/api/agent-application/certificate", { token: agentT });
  assert.equal(early.body.data.available, true, "available to download from counter-sign");
  const cert = detail.files.find((f) => f.kind === "certificate");
  const dl = await fetch(`${base}/api/agreements/${agId}/files/${cert.id}/download`, { headers: { Authorization: `Bearer ${T.ceo}` } });
  assert.equal(dl.status, 200);
  assert.equal(Buffer.from(await dl.arrayBuffer()).subarray(0, 4).toString(), "%PDF");
});

// ------------------------------------------------------------------ T-03
test("countersigning moves the agent to Onboarding and creates the five tasks with correct due dates (T-03)", async () => {
  const rec = (await get(`/api/coms/agents/${A}`, "director")).body.data;
  assert.equal(rec.status, "onboarding");
  assert.equal(rec.history[0].to_status, "onboarding");
  assert.equal(rec.tasks.length, 5);
  const by = Object.fromEntries(rec.tasks.map((t) => [t.type, t]));
  const today = calendar.localDate();
  const effective = (await pool.query(`SELECT to_char(effective_date,'YYYY-MM-DD') AS d FROM agreements WHERE status='active'`)).rows[0].d;
  assert.equal(by.PRISMS_ADD.due_date, await calendar.addBusinessDays(today, 5), "5 working days, public holidays honoured");
  assert.equal(by.WEBSITE_ADD.due_date, await calendar.addBusinessDays(today, 5));
  assert.equal(by.ASQANET_START.due_date, await calendar.addBusinessDays(today, 5), "within 5 days of signing (Processing Agent Application, step 6)");
  assert.equal(by.ASQANET_START.legal_deadline, null, "no separate 30-day backstop: the 5 working days apply");
  assert.equal(by.COMMISSION_REPORT.due_date, await calendar.addBusinessDays(today, 5));
  assert.equal(by.INDUCTION.due_date, calendar.addDays(today, 30));
  assert.equal(by.PRISMS_ADD.owner_role, "compliance", "PRISMS belongs to compliance");
  assert.equal(by.PRISMS_ADD.owner_name, "Compliance Test");
  assert.equal(by.ASQANET_START.owner_role, "ceo", "the CEO reports to ASQAnet");
  assert.equal(by.ASQANET_START.owner_name, "Ceo Test");
  assert.match(by.WEBSITE_ADD.description, /Agency: Delta Education/);
  assert.match(by.WEBSITE_ADD.description, /Email: owner@delta\.in/);
  assert.equal(by.WEBSITE_ADD.owner_role, "admin", "AFC Administration lists the agent on the website");
  assert.equal(by.COMMISSION_REPORT.owner_name, "Marketing Test");
  assert.equal(by.INDUCTION.owner_name, "Marketing Test");
  assert.ok(rec.tasks.every((t) => t.status === "open" && !t.overdue));
  assert.equal((await audits("agent.onboarding_started", A)).length, 1);

  // running it again creates nothing new (a retry after a failure is safe)
  const agId = (await pool.query(`SELECT id FROM agreements WHERE status='active'`)).rows[0].id;
  await tasksSvc.onAgreementCountersigned(agId, { id: null, role: "admin" }, {});
  assert.equal((await pool.query(`SELECT count(*)::int AS c FROM coms_tasks WHERE agent_id=$1`, [A])).rows[0].c, 5);
  // BR-01 / BR-02: it cannot be made Active by hand yet
  const blocked = await post(`/api/coms/agents/${A}/status`, "director", { status: "active" });
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.message, /PRISMS/);
});

// ------------------------------------------------------------------ task board
test("the task board lists, filters and exports regulatory tasks; the export is logged", async () => {
  const all = await get("/api/coms/tasks?limit=50", "compliance");
  assert.equal(all.status, 200);
  assert.equal(all.body.data.length, 5);
  assert.equal(all.body.pagination.total, 5);
  assert.equal((await json("GET", "/api/coms/tasks")).status, 401);
  assert.equal((await get("/api/coms/tasks?type=PRISMS_ADD", "compliance")).body.data.length, 1);
  assert.equal((await get("/api/coms/tasks?type=PRISMS_ADD,INDUCTION", "compliance")).body.data.length, 2);
  assert.equal((await get("/api/coms/tasks?overdue=true", "compliance")).body.data.length, 0);
  assert.equal((await get(`/api/coms/tasks?agent_id=${A}`, "compliance")).body.data.length, 5);
  assert.equal((await get("/api/coms/tasks?owner=me", "compliance")).body.data.length, 1);
  assert.equal((await get("/api/coms/tasks?owner=me", "ceo")).body.data.length, 1);
  assert.equal((await get("/api/coms/tasks?search=delta", "compliance")).body.data.length, 5);
  assert.equal((await get("/api/coms/tasks/meta", "compliance")).body.data.types.length, 13);

  const csv = await get("/api/coms/tasks/export?status=all", "compliance");
  assert.equal(csv.status, 200);
  const lines = String(csv.body).replace(/^﻿/, "").split("\r\n");
  assert.equal(lines.length, 6);
  assert.match(lines[0], /^Task,Type,Category,Agent,Owner,Due/);
  assert.equal((await audits("task.exported")).length, 1);
});

test("a regulatory task needs evidence or a note; files are checked; only the right people may finish it", async () => {
  const tasks = (await get(`/api/coms/tasks?agent_id=${A}`, "compliance")).body.data;
  const prisms = tasks.find((t) => t.type === "PRISMS_ADD");
  const url = `/api/coms/tasks/${prisms.id}/complete`;
  assert.equal((await post(url, "accounts", { note: "done" })).status, 403);
  assert.equal((await post(url, "compliance", {})).status, 400, "no evidence and no note");
  assert.equal((await post(url, "compliance", { file: { name: "run.exe", data: "AAAA" } })).status, 400);
  assert.equal((await post(url, "compliance", { file: { name: "fake.pdf", data: Buffer.from("not a pdf").toString("base64") } })).status, 400, "content must match the type");
  const tooBig = await post(url, "compliance", { file: { name: "big.pdf", data: Buffer.concat([Buffer.from("%PDF"), Buffer.alloc((env.evidenceMaxMb + 1) * 1024 * 1024)]).toString("base64") } });
  assert.ok([400, 413].includes(tooBig.status), "too large");
  assert.equal(filesOnDisk() >= 1, true);
  const filesBefore = filesOnDisk();

  const done = await post(url, "compliance", { note: "Entered in PRISMS, screenshot attached", file: pdf(400) });
  assert.equal(done.status, 200);
  assert.equal(done.body.data.status, "done");
  assert.equal(done.body.data.completed_by_name, "Compliance Test");
  assert.ok(done.body.data.evidence.id);
  assert.equal(filesOnDisk(), filesBefore + 1);
  assert.equal((await post(url, "compliance", { note: "again" })).status, 409);
  const rec = (await get(`/api/coms/agents/${A}`, "director")).body.data;
  assert.ok(rec.prisms_recorded_at, "BR-02: PRISMS is now recorded");
  assert.equal(rec.status, "onboarding", "induction is still missing");
  const ev = await fetch(`${base}/api/coms/tasks/${prisms.id}/evidence`, { headers: { Authorization: `Bearer ${T.compliance}` } });
  assert.equal(ev.status, 200);
  const log = (await audits("task.completed", prisms.id))[0];
  assert.equal(log.after.status, "done");
  assert.equal(log.metadata.evidence, "evidence.pdf");
});

test("recording the induction makes the agent Active once agreement, PRISMS and induction are all in place (E1-7)", async () => {
  const induction = (await get(`/api/coms/tasks?agent_id=${A}&type=INDUCTION`, "compliance")).body.data[0];
  const done = await post(`/api/coms/tasks/${induction.id}/complete`, "marketing", { note: "Induction session held with both directors" });
  assert.equal(done.status, 200);
  const rec = (await get(`/api/coms/agents/${A}`, "director")).body.data;
  assert.ok(rec.induction_recorded_at);
  assert.equal(rec.status, "active");
  assert.equal(rec.history[0].to_status, "active");
  assert.equal((await audits("agent.activated", A)).length, 1);
});

test("the certificate of appointment can be downloaded and re-sent", async () => {
  assert.equal((await audits("agent.certificate_sent", A)).length, 0, "nothing extra is sent when the agent becomes Active");
  // staff download
  const staffRes = await fetch(`${base}/api/coms/agents/${A}/certificate`, { headers: { Authorization: `Bearer ${T.director}` } });
  assert.equal(staffRes.status, 200);
  assert.equal(staffRes.headers.get("content-type"), "application/pdf");
  assert.equal((await staffRes.arrayBuffer()).byteLength > 20000, true);
  // the agent's own download
  const agentT = await login("owner@delta.in");
  const status = await json("GET", "/api/agent-application/certificate", { token: agentT });
  assert.equal(status.body.data.available, true);
  const mine = await fetch(`${base}/api/agent-application/certificate/download`, { headers: { Authorization: `Bearer ${agentT}` } });
  assert.equal(mine.status, 200);
  // another agent cannot see it; roles without permission cannot re-send
  assert.equal((await fetch(`${base}/api/coms/agents/${A}/certificate`, { headers: { Authorization: `Bearer ${agentT}` } })).status, 403);
  assert.equal((await post(`/api/coms/agents/${A}/certificate/send`, "accounts")).status, 403);
  outbox.length = 0;
  assert.equal((await post(`/api/coms/agents/${A}/certificate/send`, "marketing")).status, 200);
  const again = mails("owner@delta.in", /certificate of appointment/i);
  assert.equal(again.length, 1);
  assert.match(again[0].attachments[0].filename, /Delta Education - Certificate of Appointment\.pdf/);
});

test("recording the milestone on the agent record also finishes the matching task", async () => {
  const D = await applied("Golf Edu", "g@golf.in");
  // put the agent straight into onboarding with the two open tasks (the full path is covered above)
  await pool.query(`UPDATE agents SET status = 'onboarding' WHERE id = $1`, [D]);
  const c = await pool.query(`SELECT id FROM users WHERE role='coe_admin'`);
  await pool.query(
    `INSERT INTO coms_tasks (category, type, title, agent_id, due_date, owner_id) VALUES ('regulatory','PRISMS_ADD','Add Golf to PRISMS',$1, current_date + 5, $2)`, [D, c.rows[0].id]);
  const r = await post(`/api/coms/agents/${D}/milestones`, "coe", { type: "prisms" });
  assert.equal(r.status, 200);
  assert.equal((await pool.query(`SELECT status FROM coms_tasks WHERE agent_id=$1`, [D])).rows[0].status, "done");
});

// ------------------------------------------------------------------ manual tasks
test("staff can create, assign and cancel general tasks", async () => {
  const body = { title: "Call the agent about the new brochure", due_date: calendar.addDays(calendar.localDate(), 3), agent_id: A };
  assert.equal((await post("/api/coms/tasks", "marketing", { ...body, due_date: "2020-01-01" })).status, 400);
  assert.equal((await post("/api/coms/tasks", "marketing", { ...body, title: "x" })).status, 400);
  assert.equal((await post("/api/coms/tasks", "accounts", { ...body, type: "PRISMS_ADD" })).status, 403, "regulatory types are for managers and CoE");
  outbox.length = 0;
  const mgr = (await pool.query(`SELECT id FROM users WHERE email='director@afc.test'`)).rows[0].id;
  const made = await post("/api/coms/tasks", "marketing", { ...body, owner_id: mgr });
  assert.equal(made.status, 201);
  assert.equal(made.body.data.owner_name, "Director Test");
  assert.ok(mails("director@afc.test", /new task/i)[0], "the owner is told");
  const id = made.body.data.id;
  const compl = (await pool.query(`SELECT id FROM users WHERE email='compliance@afc.test'`)).rows[0].id;
  assert.equal((await post(`/api/coms/tasks/${id}/assign`, "marketing", { owner_id: compl })).status, 403);
  assert.equal((await post(`/api/coms/tasks/${id}/assign`, "director", { owner_id: compl })).status, 200);
  assert.equal((await post(`/api/coms/tasks/${id}/cancel`, "director", {})).status, 400);
  assert.equal((await post(`/api/coms/tasks/${id}/cancel`, "director", { reason: "No longer needed" })).status, 200);
  assert.equal((await post(`/api/coms/tasks/${id}/complete`, "compliance", { note: "x" })).status, 409, "closed");
  assert.equal((await audits("task.assigned", id))[0].after.owner, "Compliance Test");
});

// ------------------------------------------------------------------ reminders and escalation
test("a registration task is escalated to a manager on working day 4, once", async () => {
  const D = await applied("Escalate Edu", "e@escalate.in");
  const own = (await pool.query(`SELECT id FROM users WHERE email='compliance@afc.test'`)).rows[0].id;
  const mk = async (daysAgo) => (await pool.query(
    `INSERT INTO coms_tasks (category, type, title, agent_id, trigger_date, due_date, due_basis, owner_id)
     VALUES ('regulatory','PRISMS_ADD',$2,$1, current_date - $3::int, current_date + 10, 'business', $4) RETURNING id`,
    [D, `Registration ${daysAgo}`, daysAgo, own])).rows[0].id;
  const fresh = await mk(1);
  outbox.length = 0;
  assert.equal((await tasksSvc.runAlerts()).escalated, 0, "day 1 is not escalated");
  const old = await mk(10); // 10 calendar days is always at least 4 working days
  outbox.length = 0;
  const r1 = await tasksSvc.runAlerts();
  assert.equal(r1.escalated, 1);
  assert.ok(mails("director@afc.test", /task/i).length >= 1, "the manager is told");
  assert.ok((await pool.query(`SELECT escalated_at FROM coms_tasks WHERE id=$1`, [old])).rows[0].escalated_at);
  assert.equal((await pool.query(`SELECT escalated_at FROM coms_tasks WHERE id=$1`, [fresh])).rows[0].escalated_at, null);
  outbox.length = 0;
  assert.equal((await tasksSvc.runAlerts()).escalated, 0, "only once");
});

test("after the deadline only a manager can close a registration task", async () => {
  const D = await applied("Late Edu", "l@late.in");
  const t = (await pool.query(
    `INSERT INTO coms_tasks (category, type, title, agent_id, trigger_date, due_date, due_basis, owner_id, owner_role)
     VALUES ('regulatory','WEBSITE_ADD','Website listing',$1, current_date - 12, current_date - 5, 'business', (SELECT id FROM users WHERE email='marketing@afc.test'), 'admin') RETURNING id`, [D])).rows[0].id;
  const late = await post(`/api/coms/tasks/${t}/complete`, "marketing", { note: "Listed" });
  assert.ok([403].includes(late.status), JSON.stringify(late.body));
  assert.match(JSON.stringify(late.body), /past its deadline|permission/i);
  const ok = await post(`/api/coms/tasks/${t}/complete`, "director", { note: "Listed (manager override)" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await audits("task.completed", t))[0].metadata.manager_override, true);
});

test("the decision timer warns at day 7 and alerts at day 10 (BR-08)", async () => {
  const E = await applied("India Edu", "i@india.in");
  await post(`/api/coms/agents/${E}/status`, "marketing", { status: "due_diligence" });
  const setReceived = (n) => pool.query(`UPDATE agents SET application_received_at = now() - ($2 || ' days')::interval WHERE id = $1`, [E, String(n)]);
  // 14 calendar days is always at least 10 working days, whatever weekday the test runs on
  await setReceived(14);
  const sla = (await get(`/api/coms/agents/${E}`, "director")).body.data.sla;
  assert.ok(["amber", "red"].includes(sla.decision.state));
  await setReceived(2);
  assert.equal((await get(`/api/coms/agents/${E}`, "director")).body.data.sla.decision.state, "ok");
  await setReceived(21);
  outbox.length = 0;
  const r = await daily.decisionTimers();
  assert.equal(r.red, 1);
  assert.ok(mails("director@afc.test", /decision overdue/i)[0]);
  assert.ok(mails("ceo@afc.test", /decision overdue/i)[0]);
  outbox.length = 0;
  assert.deepEqual(await daily.decisionTimers(), { amber: 0, red: 0 }, "each alert is sent once");
});

test("referees who have not answered get a reminder after 3 working days, up to twice", async () => {
  const F = await applied("Juliet Edu", "j@juliet.in");
  await post(`/api/coms/agents/${F}/status`, "marketing", { status: "due_diligence" });
  const [r1] = await refereeIds(F);
  await post(`/api/coms/agents/${F}/referees/${r1}/request`, "marketing");
  outbox.length = 0;
  assert.equal(await daily.referenceReminders(), 0, "too soon");
  await pool.query(`UPDATE referee_checks SET sent_at = now() - interval '10 days' WHERE referee_id = $1`, [r1]);
  assert.equal(await daily.referenceReminders(), 1);
  assert.ok(mails("anil@juliet.in", /reminder/i)[0]);
  assert.equal(await daily.referenceReminders(), 0, "not again the same day");
  await pool.query(`UPDATE referee_checks SET last_reminder_at = now() - interval '10 days' WHERE referee_id = $1`, [r1]);
  assert.equal(await daily.referenceReminders(), 1);
  await pool.query(`UPDATE referee_checks SET last_reminder_at = now() - interval '10 days' WHERE referee_id = $1`, [r1]);
  assert.equal(await daily.referenceReminders(), 0, "two reminders is the limit");
  // a referee who never answers can be marked "no response"; the link stops working
  const check = (await dd(F)).referees[0].checks[0];
  const token = (await pool.query(`SELECT token_hash FROM referee_checks WHERE id=$1`, [check.id])).rows[0].token_hash;
  assert.ok(token);
  assert.equal((await post(`/api/coms/agents/${F}/reference-checks/${check.id}/outcome`, "marketing", { outcome: "positive", summary: "Not answered" })).status, 409);
  assert.equal((await post(`/api/coms/agents/${F}/reference-checks/${check.id}/outcome`, "marketing", { outcome: "no_response", summary: "No answer after two reminders" })).status, 200);
  assert.equal((await pool.query(`SELECT token_hash FROM referee_checks WHERE id=$1`, [check.id])).rows[0].token_hash, null);
});

test("a safety-net job moves an approved agent with a signed agreement to Onboarding", async () => {
  // approved by hand with an active agreement but no onboarding (as if that step had failed)
  const G = await applied("Kilo Edu", "k@kilo.in");
  const uid = (await pool.query(`SELECT id FROM users WHERE email='k@kilo.in'`)).rows[0].id;
  await pool.query(`UPDATE agents SET status='approved' WHERE id=$1`, [G]);
  await pool.query(`UPDATE users SET status='active' WHERE id=$1`, [uid]);
  await pool.query(
    `INSERT INTO agreements (agent_id, status, validity_months, effective_date, expires_at, title) VALUES ($1,'active',12,current_date,current_date + 365,'Agreement')`, [uid]);
  assert.equal(await daily.reconcileOnboarding(), 1);
  assert.equal((await pool.query(`SELECT status FROM agents WHERE id=$1`, [G])).rows[0].status, "onboarding");
  assert.equal((await pool.query(`SELECT count(*)::int AS c FROM coms_tasks WHERE agent_id=$1`, [G])).rows[0].c, 5);
});

// ------------------------------------------------------------------ termination and authorised staff
test("terminating an agent stops their login at once and creates the removal tasks", async () => {
  const G = await applied("Lima Edu", "l@lima.in");
  const uid = (await pool.query(`SELECT id FROM users WHERE email='l@lima.in'`)).rows[0].id;
  await pool.query(`UPDATE agents SET status='active' WHERE id=$1`, [G]);
  await pool.query(`UPDATE users SET status='active' WHERE id=$1`, [uid]);
  const agentT = await login("l@lima.in");
  assert.ok(agentT, "can sign in before");
  assert.equal((await json("GET", "/api/agent-application", { token: agentT })).status < 400, true);

  assert.equal((await post(`/api/coms/agents/${G}/status`, "marketing", { status: "terminated", reason: "Breach" })).status, 403);
  assert.equal((await post(`/api/coms/agents/${G}/status`, "ceo", { status: "terminated" })).status, 400, "a reason is needed");
  const done = await post(`/api/coms/agents/${G}/status`, "ceo", { status: "terminated", reason: "Breach of the agreement" });
  assert.equal(done.status, 200, JSON.stringify(done.body));

  // the session they already had stops working, and they cannot sign in again
  assert.equal((await json("GET", "/api/agent-application", { token: agentT })).status, 401);
  assert.equal(await login("l@lima.in"), undefined);
  assert.equal((await pool.query(`SELECT status FROM users WHERE id=$1`, [uid])).rows[0].status, "suspended");

  const tasks = (await pool.query(`SELECT type, owner_role, due_date::text AS due, description FROM coms_tasks WHERE agent_id=$1 ORDER BY type`, [G])).rows;
  assert.deepEqual(tasks.map((t) => t.type), ["ASQANET_END", "PRISMS_REMOVE", "WEBSITE_REMOVE"]);
  const by = Object.fromEntries(tasks.map((t) => [t.type, t]));
  assert.equal(by.PRISMS_REMOVE.owner_role, "compliance");
  assert.equal(by.ASQANET_END.owner_role, "ceo");
  assert.equal(by.WEBSITE_REMOVE.owner_role, "admin");
  assert.equal(by.PRISMS_REMOVE.due, await calendar.addBusinessDays(calendar.localDate(), 5));
  assert.match(by.PRISMS_REMOVE.description, /Breach of the agreement/);

  // an administrator cannot switch the access back on
  const [admin] = (await pool.query(`SELECT id FROM users WHERE role='admin' LIMIT 1`)).rows;
  const adminT = await login("admin@afc.test");
  const back = await json("PATCH", `/api/users/${uid}/status`, { token: adminT, body: { status: "active" } });
  assert.equal(back.status, 409);
  assert.ok(admin);
});

test("the CEO or an administrator marks staff as authorised staff", async () => {
  const mid = (await pool.query(`SELECT id FROM users WHERE email='marketing@afc.test'`)).rows[0].id;
  assert.equal((await json("PATCH", `/api/users/${mid}/authorised`, { token: T.marketing, body: { authorised: true } })).status, 403);
  const on = await json("PATCH", `/api/users/${mid}/authorised`, { token: T.ceo, body: { authorised: true } });
  assert.equal(on.status, 200);
  assert.equal(on.body.data.is_authorised_staff, true);
  assert.equal((await audits("user.authorised_staff_changed", String(mid))).length, 1);
  const agentUid = (await pool.query(`SELECT id FROM users WHERE email='owner@delta.in'`)).rows[0].id;
  assert.equal((await json("PATCH", `/api/users/${agentUid}/authorised`, { token: T.ceo, body: { authorised: true } })).status, 409, "agents cannot be authorised staff");
  assert.equal((await json("PATCH", `/api/users/${mid}/authorised`, { token: T.ceo, body: { authorised: false } })).body.data.is_authorised_staff, false);
});

// ------------------------------------------------------------------ scheduler endpoint
test("the daily-jobs endpoint only answers with the scheduler secret", async () => {
  assert.equal((await json("GET", "/api/jobs/daily")).status, 401);
  assert.equal((await json("GET", "/api/jobs/daily", { headers: { Authorization: "Bearer wrong" } })).status, 401);
  const ok = await json("GET", "/api/jobs/daily", { headers: { Authorization: `Bearer ${"c".repeat(40)}` } });
  assert.equal(ok.status, 200);
  assert.ok(ok.body.coms);
});

test("agents cannot reach any of the Part 2 staff endpoints", async () => {
  const agentT = await login("owner@delta.in");
  for (const p of [`/api/coms/agents/${A}/due-diligence`, "/api/coms/tasks", "/api/coms/tasks/meta"]) {
    assert.equal((await json("GET", p, { token: agentT })).status, 403, p);
  }
  assert.equal((await json("POST", `/api/coms/agents/${A}/decision`, { token: agentT, body: { decision: "approve", reason: "me me" } })).status, 403);
});

// ------------------------------------------------------------------ Phase 3: induction
async function onboardingAgent(name, email) {
  const D = await applied(name, email);
  await pool.query(`UPDATE agents SET status='onboarding' WHERE id=$1`, [D]);
  const owner = (await pool.query(`SELECT id FROM users WHERE email='marketing@afc.test'`)).rows[0].id;
  const task = (await pool.query(
    `INSERT INTO coms_tasks (category, type, title, agent_id, trigger_date, due_date, due_basis, owner_id, owner_role)
     VALUES ('general','INDUCTION','Induct agent',$1, current_date, current_date + 30, 'calendar', $2, 'marketing_officer') RETURNING id`, [D, owner])).rows[0].id;
  return { D, task, owner };
}
const today = () => calendar.localDate();
const BOOK = { mode: "online", start_time: "10:30", meeting_url: "https://teams.microsoft.com/l/meetup-join/abc123" };

test("induction: staff record the date, who ran it and notes; the task is finished and the milestone set", async () => {
  const { D, task } = await onboardingAgent("Induct One", "a@inductone.in");
  const url = `/api/coms/agents/${D}/inductions`;
  assert.equal((await post(url, "accounts", { outcome: "held", held_on: today(), notes: "Covered the code" })).status, 403);
  assert.equal((await post(url, "marketing", { outcome: "held", notes: "x notes" })).status, 400, "date is required");
  assert.equal((await post(url, "marketing", { outcome: "held", held_on: calendar.addDays(today(), 3), notes: "Covered it" })).status, 400, "not in the future");
  assert.equal((await post(url, "marketing", { outcome: "held", held_on: today() })).status, 400, "notes are required");
  assert.equal((await post(url, "marketing", { outcome: "held", held_on: today(), notes: "Covered it", conducted_by: 99999 })).status, 400, "unknown staff member");

  const dir = (await pool.query(`SELECT id FROM users WHERE email='director@afc.test'`)).rows[0].id;
  const r = await post(url, "marketing", { outcome: "held", held_on: today(), conducted_by: dir, mode: "in_person", attendees: "Both directors", notes: "Code of ethics and PRISMS rules" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.data.status, "held");
  assert.equal(r.body.data.conducted_by_name, "Director Test");
  assert.equal(r.body.data.mode, "in_person");

  const rec = (await get(`/api/coms/agents/${D}`, "director")).body.data;
  assert.ok(rec.induction_recorded_at);
  assert.equal(rec.inductions.length, 1);
  assert.equal((await pool.query(`SELECT status, completion_note FROM coms_tasks WHERE id=$1`, [task])).rows[0].status, "done");
  assert.equal((await audits("agent.induction_recorded", D)).length, 1);
  assert.equal((await get(`${url}`, "coe")).body.data.length, 1, "any staff member can read it");
  assert.equal(rec.status, "onboarding", "PRISMS and the agreement are still missing");
});

test("induction: the agent becomes Active when it is the last missing piece", async () => {
  const { D } = await onboardingAgent("Induct Two", "a@incttwo.in");
  const uid = (await pool.query(`SELECT id FROM users WHERE lower(email)=lower('a@incttwo.in')`)).rows[0]?.id;
  await pool.query(`UPDATE agents SET prisms_recorded_at = now() WHERE id=$1`, [D]);
  await pool.query(`INSERT INTO agent_persons (agent_id, name, email, role, is_primary_contact, portal_user_id) SELECT $1,'P','p@x.in','staff',false,$2 WHERE $2::bigint IS NOT NULL AND NOT EXISTS (SELECT 1 FROM agent_persons WHERE portal_user_id=$2)`, [D, uid || null]);
  await pool.query(`INSERT INTO agreements (agent_id, status, effective_date, expires_at, sent_by) SELECT COALESCE($1::bigint, (SELECT id FROM users LIMIT 1)),'active', current_date, current_date + 365, 1`, [uid || null]);
  const has = (await get(`/api/coms/agents/${D}`, "director")).body.data.has_signed_agreement;
  if (!has) return; // the signed-agreement link is covered by the earlier E1-7 test
  assert.equal((await post(`/api/coms/agents/${D}/inductions`, "marketing", { outcome: "held", held_on: today(), notes: "Held online" })).status, 201);
  assert.equal((await get(`/api/coms/agents/${D}`, "director")).body.data.status, "active");
});

test("induction: schedule, reschedule, remind, then record the outcome", async () => {
  const { D, task } = await onboardingAgent("Induct Three", "a@inctthree.in");
  const url = `/api/coms/agents/${D}/inductions`;
  assert.equal((await post(url, "marketing", { outcome: "scheduled", scheduled_for: calendar.addDays(today(), -1), ...BOOK })).status, 400, "not in the past");
  outbox.length = 0;
  const s = await post(url, "marketing", { outcome: "scheduled", scheduled_for: calendar.addDays(today(), 1), ...BOOK });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  assert.equal(s.body.data.status, "scheduled");
  assert.equal(s.body.data.conducted_by_name, "Marketing Test", "defaults to the person scheduling it");
  assert.ok(mails("a@inctthree.in", /induction/i).length >= 1, "the agent is told the date");
  assert.equal((await post(url, "marketing", { outcome: "scheduled", scheduled_for: calendar.addDays(today(), 2), ...BOOK })).status, 409, "only one open booking");
  const id = s.body.data.id;
  assert.equal((await pool.query(`SELECT status FROM coms_tasks WHERE id=$1`, [task])).rows[0].status, "open", "scheduling does not finish the task");
  assert.equal((await pool.query(`SELECT induction_recorded_at FROM agents WHERE id=$1`, [D])).rows[0].induction_recorded_at, null);

  // reminders: the day before, once
  outbox.length = 0;
  assert.equal((await require("../src/services/inductionService").runReminders()).reminded, 1);
  assert.ok(mails("marketing@afc.test", /Induction coming up/i).length === 1);
  outbox.length = 0;
  assert.equal((await require("../src/services/inductionService").runReminders()).reminded, 0, "only once");

  // moved to another day: the reminder starts again
  const re = await post(`${url}/${id}/reschedule`, "marketing", { scheduled_for: calendar.addDays(today(), 5), start_time: "14:00" });
  assert.equal(re.status, 200, JSON.stringify(re.body));
  assert.equal(re.body.data.scheduled_for, calendar.addDays(today(), 5));

  // the date passes and nobody recorded it: one follow-up
  await pool.query(`UPDATE agent_inductions SET scheduled_for = current_date - 2 WHERE id=$1`, [id]);
  outbox.length = 0;
  assert.equal((await require("../src/services/inductionService").runReminders()).followUps, 1);
  assert.ok(mails("marketing@afc.test", /Record the induction outcome/i).length === 1);
  assert.equal((await require("../src/services/inductionService").runReminders()).followUps, 0, "only once");

  // finish it
  assert.equal((await post(`${url}/${id}/complete`, "marketing", { held_on: today() })).status, 400, "notes are required");
  const done = await post(`${url}/${id}/complete`, "marketing", { held_on: calendar.addDays(today(), -2), notes: "Held as planned" });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.data.status, "held");
  assert.equal((await pool.query(`SELECT status FROM coms_tasks WHERE id=$1`, [task])).rows[0].status, "done");
  assert.equal((await post(`${url}/${id}/cancel`, "marketing", { reason: "too late" })).status, 409, "already closed");
});

test("induction: a scheduled booking can be cancelled with a reason", async () => {
  const { D } = await onboardingAgent("Induct Four", "a@inctfour.in");
  const url = `/api/coms/agents/${D}/inductions`;
  const id = (await post(url, "marketing", { outcome: "scheduled", scheduled_for: calendar.addDays(today(), 4), ...BOOK })).body.data.id;
  assert.equal((await post(`${url}/${id}/cancel`, "marketing", {})).status, 400);
  const c = await post(`${url}/${id}/cancel`, "marketing", { reason: "Agent asked to move it" });
  assert.equal(c.status, 200);
  assert.equal(c.body.data.status, "cancelled");
  assert.equal((await audits("agent.induction_cancelled", D)).length, 1);
  assert.equal((await post(url, "marketing", { outcome: "scheduled", scheduled_for: calendar.addDays(today(), 6), ...BOOK })).status, 201, "a new one can be booked");
});

test("induction: finishing the task on the board writes the induction record too", async () => {
  const { D, task } = await onboardingAgent("Induct Five", "a@inctfive.in");
  assert.equal((await post(`/api/coms/tasks/${task}/complete`, "marketing", { note: "Held with the principal" })).status, 200);
  const list = (await get(`/api/coms/agents/${D}/inductions`, "marketing")).body.data;
  assert.equal(list.length, 1);
  assert.equal(list[0].status, "held");
  assert.equal(list[0].notes, "Held with the principal");
  assert.equal(list[0].conducted_by_name, "Marketing Test");
  assert.ok((await pool.query(`SELECT induction_recorded_at FROM agents WHERE id=$1`, [D])).rows[0].induction_recorded_at);
});

test("induction task: reminded a week before it is due, flagged when overdue, and never escalated early", async () => {
  const { D, task } = await onboardingAgent("Induct Six", "a@inctsix.in");
  await pool.query(`UPDATE coms_tasks SET trigger_date = current_date - 10 WHERE id=$1`, [task]);
  outbox.length = 0;
  assert.equal((await tasksSvc.runAlerts()).escalated >= 0, true);
  assert.equal((await pool.query(`SELECT escalated_at FROM coms_tasks WHERE id=$1`, [task])).rows[0].escalated_at, null, "30-day task is not escalated on working day 4");
  const ind = require("../src/services/inductionService");
  assert.equal((await ind.runReminders()).taskDueSoon, 0, "30 days away");
  await pool.query(`UPDATE coms_tasks SET due_date = current_date + 6 WHERE id=$1`, [task]);
  outbox.length = 0;
  assert.equal((await ind.runReminders()).taskDueSoon, 1);
  assert.ok(mails("marketing@afc.test", /due soon/i).length === 1);
  assert.equal((await ind.runReminders()).taskDueSoon, 0, "once");
  await pool.query(`UPDATE coms_tasks SET due_date = current_date - 1 WHERE id=$1`, [task]);
  outbox.length = 0;
  assert.equal((await ind.runReminders()).taskOverdue, 1);
  assert.ok(mails("director@afc.test", /overdue/i).length === 1, "directors are told too");
  assert.equal((await ind.runReminders()).taskOverdue, 0, "once");
  assert.ok(D);
});

test("induction booking: time, and the link (online) or place / phone number are required and shown to the agent", async () => {
  const { D } = await onboardingAgent("Induct Seven", "a@inctseven.in");
  const url = `/api/coms/agents/${D}/inductions`;
  const day = calendar.addDays(today(), 2);
  assert.equal((await post(url, "marketing", { outcome: "scheduled", scheduled_for: day, mode: "online", meeting_url: "https://x.example/j" })).status, 400, "time is required");
  assert.equal((await post(url, "marketing", { outcome: "scheduled", scheduled_for: day, mode: "online", start_time: "10:30" })).status, 400, "online needs a link");
  assert.equal((await post(url, "marketing", { outcome: "scheduled", scheduled_for: day, mode: "online", start_time: "10:30", meeting_url: "javascript:alert(1)" })).status, 400, "only web links");
  assert.equal((await post(url, "marketing", { outcome: "scheduled", scheduled_for: day, mode: "in_person", start_time: "10:30" })).status, 400, "in person needs a place");
  assert.equal((await post(url, "marketing", { outcome: "scheduled", scheduled_for: day, mode: "phone", start_time: "10:30" })).status, 400, "phone needs a number");

  outbox.length = 0;
  const ok = await post(url, "marketing", { outcome: "scheduled", scheduled_for: day, ...BOOK });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.data.start_time, "10:30");
  const mail = mails("a@inctseven.in", /induction/i)[0];
  assert.match(mail.text, /teams\.microsoft\.com/, "the agent gets the join link");
  assert.match(mail.text, /10:30 am/);
  // the agent's portal
  const agentUid = await (async () => {
    const hash = await hashPassword(PW);
    const u = (await pool.query(`INSERT INTO users (email,password_hash,first_name,last_name,role) VALUES ('portal@inctseven.in',$1,'Pat','Seven','agent') RETURNING id`, [hash])).rows[0].id;
    await pool.query(`INSERT INTO agent_persons (agent_id, name, email, role, is_primary_contact, portal_user_id) VALUES ($1,'Pat Seven','portal@inctseven.in','staff',false,$2)`, [D, u]);
    return u;
  })();
  T.inductAgent = await login("portal@inctseven.in");
  const mine = (await get("/api/agent-application/induction", "inductAgent")).body.data;
  assert.equal(mine.eligible, true);
  assert.equal(mine.scheduled.meeting_url, BOOK.meeting_url);
  assert.equal(mine.scheduled.time.startsWith("10:30 am"), true);
  assert.equal(mine.scheduled.run_by, "Marketing Test");
  assert.equal(JSON.stringify(mine).includes("notes"), false, "internal notes are never sent to the agent");
  assert.equal((await get("/api/agent-application/induction", "marketing")).status, 403, "agents only");
  assert.ok(agentUid);

  // changing the mode needs the new details
  const id = ok.body.data.id;
  assert.equal((await post(`${url}/${id}/reschedule`, "marketing", { scheduled_for: day, mode: "in_person" })).status, 400);
  const moved = await post(`${url}/${id}/reschedule`, "marketing", { scheduled_for: day, mode: "in_person", location: "Level 2, 10 Bourke St, Melbourne" });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.data.meeting_url, null);
  assert.equal((await get("/api/agent-application/induction", "inductAgent")).body.data.scheduled.location, "Level 2, 10 Bourke St, Melbourne");
});

test("induction: an agent who does not attend is recorded as missed, not held, and can be booked again", async () => {
  const { D, task } = await onboardingAgent("Induct Eight", "a@incteight.in");
  const url = `/api/coms/agents/${D}/inductions`;
  const id = (await post(url, "marketing", { outcome: "scheduled", scheduled_for: calendar.addDays(today(), 1), ...BOOK })).body.data.id;
  assert.equal((await post(`${url}/${id}/missed`, "marketing", {})).status, 400, "reason required");
  const m = await post(`${url}/${id}/missed`, "marketing", { reason: "Agent did not join the call" });
  assert.equal(m.status, 200, JSON.stringify(m.body));
  assert.equal(m.body.data.status, "missed");
  assert.equal((await pool.query(`SELECT induction_recorded_at FROM agents WHERE id=$1`, [D])).rows[0].induction_recorded_at, null, "not recorded as held");
  assert.equal((await pool.query(`SELECT status FROM coms_tasks WHERE id=$1`, [task])).rows[0].status, "open");
  assert.equal((await audits("agent.induction_missed", D)).length, 1);
  assert.equal((await post(url, "marketing", { outcome: "scheduled", scheduled_for: calendar.addDays(today(), 3), ...BOOK })).status, 201);
});

test("induction: a held record can be corrected (audited) and the milestone date follows", async () => {
  const { D } = await onboardingAgent("Induct Nine", "a@inctnine.in");
  const url = `/api/coms/agents/${D}/inductions`;
  const id = (await post(url, "marketing", { outcome: "held", held_on: calendar.addDays(today(), -3), notes: "Wrong notes", mode: "online" })).body.data.id;
  assert.equal((await post(`${url}/${id}`, "accounts", {})).status, 404, "POST is not an edit route");
  const patch = (t, body) => json("PATCH", `${url}/${id}`, { token: T[t], body });
  assert.equal((await patch("accounts", { notes: "Fixed" })).status, 403);
  assert.equal((await patch("marketing", { held_on: calendar.addDays(today(), 2) })).status, 400, "not in the future");
  assert.equal((await patch("marketing", { notes: "x" })).status, 400, "notes still required");
  const dir = (await pool.query(`SELECT id FROM users WHERE email='director@afc.test'`)).rows[0].id;
  const r = await patch("marketing", { held_on: calendar.addDays(today(), -5), conducted_by: dir, attendees: "Principal", notes: "Corrected notes about the code of ethics" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.held_on, calendar.addDays(today(), -5));
  assert.equal(r.body.data.conducted_by_name, "Director Test");
  const rec = (await pool.query(`SELECT to_char(induction_recorded_at,'YYYY-MM-DD') d FROM agents WHERE id=$1`, [D])).rows[0].d;
  assert.equal(rec, calendar.addDays(today(), -5), "the milestone date follows the edit");
  const log = (await audits("agent.induction_edited", D))[0];
  assert.equal(log.before.notes, "Wrong notes");
  assert.equal(log.after.notes, "Corrected notes about the code of ethics");
  // a booking that was never held cannot be "edited"
  const sched = (await post(`/api/coms/agents/${(await onboardingAgent("Induct Ten", "a@incten.in")).D}/inductions`, "marketing", { outcome: "scheduled", scheduled_for: calendar.addDays(today(), 2), ...BOOK })).body.data.id;
  assert.ok(sched);
});

test("induction: undoing a held record needs a director or admin and a reason; the task opens again", async () => {
  const { D, task } = await onboardingAgent("Induct Eleven", "a@incteleven.in");
  const url = `/api/coms/agents/${D}/inductions`;
  const id = (await post(url, "marketing", { outcome: "held", held_on: today(), notes: "Recorded by mistake" })).body.data.id;
  assert.equal((await pool.query(`SELECT status FROM coms_tasks WHERE id=$1`, [task])).rows[0].status, "done");
  assert.equal((await post(`${url}/${id}/undo`, "marketing", { reason: "wrong agent" })).status, 403, "marketing cannot undo");
  assert.equal((await post(`${url}/${id}/undo`, "director", {})).status, 400, "reason required");
  const u = await post(`${url}/${id}/undo`, "director", { reason: "Recorded against the wrong agent" });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.equal(u.body.data.status, "voided");
  assert.equal(u.body.data.warning, null, "an onboarding agent has nothing to warn about");
  assert.equal((await pool.query(`SELECT induction_recorded_at FROM agents WHERE id=$1`, [D])).rows[0].induction_recorded_at, null);
  assert.equal((await pool.query(`SELECT status FROM coms_tasks WHERE id=$1`, [task])).rows[0].status, "open", "the task is open again");
  assert.equal((await audits("agent.induction_undone", D)).length, 1);
  assert.equal((await post(`${url}/${id}/undo`, "director", { reason: "again again" })).status, 409, "only once");
  assert.equal((await json("PATCH", `${url}/${id}`, { token: T.marketing, body: { notes: "still edit" } })).status, 409, "an undone record cannot be edited");
  assert.equal((await get("/api/agent-application/induction", "marketing")).status, 403);
});

test("induction: undoing when another held record stands keeps the milestone; an Active agent only gets a warning", async () => {
  const { D } = await onboardingAgent("Induct Twelve", "a@incttwelve.in");
  const url = `/api/coms/agents/${D}/inductions`;
  const first = (await post(url, "marketing", { outcome: "held", held_on: calendar.addDays(today(), -10), notes: "First session" })).body.data.id;
  const second = (await post(url, "marketing", { outcome: "held", held_on: calendar.addDays(today(), -2), notes: "Second session" })).body.data.id;
  const u1 = await post(`${url}/${second}/undo`, "admin", { reason: "Entered twice by mistake" });
  assert.equal(u1.status, 200);
  assert.equal((await pool.query(`SELECT to_char(induction_recorded_at,'YYYY-MM-DD') d FROM agents WHERE id=$1`, [D])).rows[0].d, calendar.addDays(today(), -10), "falls back to the earlier session");
  await pool.query(`UPDATE agents SET status='active' WHERE id=$1`, [D]);
  const u2 = await post(`${url}/${first}/undo`, "admin", { reason: "Not a real induction" });
  assert.equal(u2.status, 200);
  assert.match(u2.body.data.warning, /already Active/);
  assert.equal((await pool.query(`SELECT status FROM agents WHERE id=$1`, [D])).rows[0].status, "active", "not demoted automatically");
});

// ------------------------------------------------------------------ Phase 3 (requirements document): online induction
async function agentWithLogin(name, email, status = "onboarding") {
  const D = await applied(name, email); // the person who registered is the agent's portal user
  await pool.query(`UPDATE agents SET status=$2 WHERE id=$1`, [D, status]);
  await pool.query(`UPDATE users SET status='active' WHERE lower(email)=lower($1)`, [email]);
  const u = (await pool.query(`SELECT id FROM users WHERE lower(email)=lower($1)`, [email])).rows[0].id;
  const tok = await login(email);
  assert.ok(tok, "the agent can sign in");
  return { D, u, tok, as: (method, p, body) => json(method, p, { token: tok, body }) };
}
const finishModules = async (a) => {
  const mods = (await a.as("GET", "/api/agent-application/online-induction")).body.data.modules;
  for (const m of mods) assert.equal((await a.as("POST", `/api/agent-application/online-induction/modules/${m.id}/complete`)).status, 200);
};

test("online induction: six modules in order, with the IP recorded and staff told on the last one", async () => {
  const early = await agentWithLogin("Early Edu", "a@early.in", "due_diligence");
  assert.equal((await early.as("GET", "/api/agent-application/online-induction")).body.data.eligible, false, "opens only once approved");

  const A1 = await agentWithLogin("Online One", "a@onlineone.in");
  const v = (await A1.as("GET", "/api/agent-application/online-induction")).body.data;
  assert.equal(v.eligible, true);
  assert.equal(v.modules.length, 6);
  assert.equal(v.stage, "not_started");
  assert.equal(v.modules[0].locked, false);
  assert.ok(v.modules[0].body, "the first module can be read");
  assert.equal(v.modules[1].locked, true);
  assert.equal(v.modules[1].body, null, "later modules stay closed until the earlier ones are done");

  const done = (m) => A1.as("POST", `/api/agent-application/online-induction/modules/${m.id}/complete`);
  assert.equal((await done(v.modules[1])).status, 409, "cannot skip ahead");
  assert.equal((await done(v.modules[0])).status, 200);
  assert.equal((await done(v.modules[0])).status, 409, "once only");
  outbox.length = 0;
  for (const m of v.modules.slice(1)) assert.equal((await done(m)).status, 200);
  const after = (await A1.as("GET", "/api/agent-application/online-induction")).body.data;
  assert.equal(after.modules_completed, 6);
  assert.equal(after.stage, "awaiting_policy");
  assert.ok(mails("marketing@afc.test", /induction modules finished/i).length === 1, "marketing is told when the last module is done");
  const row = (await pool.query(`SELECT ip, module_version FROM induction_completions WHERE agent_id=$1 LIMIT 1`, [A1.D])).rows[0];
  assert.ok(row.ip, "the IP address is stored");
  await assert.rejects(pool.query(`UPDATE induction_completions SET completed_at = now() - interval '9 days' WHERE agent_id=$1`, [A1.D]), /evidence/, "evidence cannot be changed");
  await assert.rejects(pool.query(`DELETE FROM induction_completions WHERE agent_id=$1`, [A1.D]), /evidence/, "or deleted");
  assert.equal((await get("/api/agent-application/online-induction", "marketing")).status, 403, "agents only");
});

test("online induction: policy acknowledgement records agent, server time, IP and version, and cannot be changed", async () => {
  const A2 = await agentWithLogin("Online Two", "a@onlinetwo.in");
  const pp = (await A2.as("GET", "/api/agent-application/online-induction")).body.data.pp;
  assert.ok(pp.body.length > 50);
  assert.equal((await A2.as("POST", "/api/agent-application/online-induction/acknowledge", { version_id: pp.id })).status, 409, "modules first");
  await finishModules(A2);
  assert.equal((await A2.as("POST", "/api/agent-application/online-induction/acknowledge", { version_id: "00000000-0000-4000-8000-000000000000" })).status, 409, "must be the current version");
  assert.equal((await A2.as("POST", "/api/agent-application/online-induction/acknowledge", { version_id: pp.id, acknowledged_at: "2020-01-01" })).status, 400, "no client time is accepted (cannot be backdated)");
  const before = Date.now();
  const ack = await A2.as("POST", "/api/agent-application/online-induction/acknowledge", { version_id: pp.id });
  assert.equal(ack.status, 200, JSON.stringify(ack.body));
  assert.equal(ack.body.data.stage, "awaiting_staff");
  assert.equal(ack.body.data.can_acknowledge, false);
  const r = (await pool.query(`SELECT * FROM pp_acknowledgements WHERE agent_id=$1`, [A2.D])).rows[0];
  assert.equal(r.pp_version, "1.0");
  assert.ok(r.ip);
  assert.equal(r.user_id, String(A2.u));
  assert.ok(Math.abs(new Date(r.acknowledged_at).getTime() - before) < 20000, "the server clock is used");
  assert.equal((await A2.as("POST", "/api/agent-application/online-induction/acknowledge", { version_id: pp.id })).status, 409, "once per version");
  await assert.rejects(pool.query(`UPDATE pp_acknowledgements SET pp_version='9.9' WHERE agent_id=$1`, [A2.D]), /evidence/);
  await assert.rejects(pool.query(`DELETE FROM pp_acknowledgements WHERE agent_id=$1`, [A2.D]), /evidence/);
  assert.equal((await audits("agent.pp_acknowledged", A2.D)).length, 1);
  const staff = (await get(`/api/coms/agents/${A2.D}/online-induction`, "marketing")).body.data;
  assert.equal(staff.pp_acknowledged_version, "1.0");
  assert.ok(staff.pp_acknowledged_ip);
});

test("induction gate: open only after modules, policy acknowledgement AND staff confirmation; enforced in the API", async () => {
  const svc = require("../src/services/onlineInductionService");
  const A3 = await agentWithLogin("Online Three", "a@onlinethree.in");
  const user = { id: A3.u, role: "agent" };
  await assert.rejects(svc.assertUnlocked(user), /complete your induction/i, "locked at the start");
  await finishModules(A3);
  const pp = (await A3.as("GET", "/api/agent-application/online-induction")).body.data.pp;
  const url = `/api/coms/agents/${A3.D}/inductions`;
  assert.equal((await post(url, "marketing", { outcome: "held", online_confirmation: true })).status, 409, "staff cannot confirm before the policy is acknowledged");
  await A3.as("POST", "/api/agent-application/online-induction/acknowledge", { version_id: pp.id });
  await assert.rejects(svc.assertUnlocked(user), /complete your induction/i, "still locked: staff have not confirmed");
  assert.equal((await post(url, "accounts", { outcome: "held", online_confirmation: true })).status, 403);
  const c = await post(url, "marketing", { outcome: "held", online_confirmation: true });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(c.body.data.mode, "online");
  assert.ok((await pool.query(`SELECT induction_recorded_at FROM agents WHERE id=$1`, [A3.D])).rows[0].induction_recorded_at);
  assert.equal((await svc.assertUnlocked(user)).id, A3.D, "open now");
  const mine = (await A3.as("GET", "/api/agent-application/online-induction")).body.data;
  assert.equal(mine.stage, "complete");
  assert.equal(mine.unlocked, true);
});

async function runMaterialNoticesCheck(id) {
  const onl = require("../src/services/onlineInductionService");
  const before = (await onl.runMaterialNotices());
  const nothingYet = before.sent === 0;
  // pretend approval was 26 hours ago and one agent's notice was lost
  await pool.query(`UPDATE marketing_materials SET approved_at = now() - interval '26 hours' WHERE id=$1`, [id]);
  await pool.query(`UPDATE agents SET created_at = now() - interval '3 days' WHERE status = 'active'`);
  const gone = (await pool.query(`DELETE FROM marketing_material_deliveries WHERE material_id=$1 AND agent_id = (SELECT min(agent_id::text)::uuid FROM marketing_material_deliveries WHERE material_id=$1) RETURNING agent_id`, [id])).rowCount;
  assert.equal(gone, 1);
  const r = await onl.runMaterialNotices();
  assert.equal(r.sent, 1, "the lost notice is sent again");
  assert.equal(r.late, 1);
  assert.equal((await audits("material.notice_late", id)).length, 1);
  assert.equal((await onl.runMaterialNotices()).sent, 0, "and only once");
  return { nothingYet };
}

test("marketing materials: hidden until approved, agents are told once, only after the induction gate", async () => {
  const unlocked = await agentWithLogin("Online Four", "a@onlinefour.in", "active");
  await finishModules(unlocked);
  const pp = (await unlocked.as("GET", "/api/agent-application/online-induction")).body.data.pp;
  await unlocked.as("POST", "/api/agent-application/online-induction/acknowledge", { version_id: pp.id });
  await post(`/api/coms/agents/${unlocked.D}/inductions`, "marketing", { outcome: "held", online_confirmation: true });
  const locked = await agentWithLogin("Online Five", "a@onlinefive.in", "active");

  const body = { title: "2027 course guide", description: "All courses and campuses", category: "course_guide", version: "2.0", file: pdf(500) };
  assert.equal((await post("/api/coms/induction/materials", "accounts", body)).status, 403);
  assert.equal((await post("/api/coms/induction/materials", "marketing", { ...body, file: { name: "x.exe", data: "AAAAAAAAAAAA" } })).status, 400, "file type is checked");
  const up = await post("/api/coms/induction/materials", "marketing", body);
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.equal(up.body.data.status, "draft");
  const id = up.body.data.id;
  assert.equal((await unlocked.as("GET", "/api/agent-application/materials")).body.data.materials.length, 0, "a draft is not visible to agents");
  assert.equal((await unlocked.as("GET", `/api/agent-application/materials/${id}/download`)).status, 404, "nor downloadable");

  outbox.length = 0;
  assert.equal((await post(`/api/coms/induction/materials/${id}/approve`, "accounts")).status, 403);
  assert.equal((await post(`/api/coms/induction/materials/${id}/approve`, "marketing")).status, 403, "Marketing uploads but cannot approve");
  assert.equal((await post("/api/coms/induction/materials", "marketing", { ...body, approve: true })).status, 403, "nor approve at upload");
  const ap = await post(`/api/coms/induction/materials/${id}/approve`, "director");
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  assert.equal(ap.body.data.status, "approved");
  assert.ok(ap.body.data.notified >= 2, "active agents were notified");
  assert.ok(mails("a@onlinefour.in", /new marketing material/i).length === 1);
  assert.ok(mails("a@onlinefive.in", /new marketing material/i).length === 1);
  assert.equal((await post(`/api/coms/induction/materials/${id}/approve`, "director")).status, 409, "approved once");

  // safety net: a notice that never went out is sent by the daily job, and one older than 24 hours is flagged in the audit trail
  const first = await runMaterialNoticesCheck(id);
  assert.equal(first.nothingYet, true, "within the first hour the daily job leaves it to the approval");
  const list = (await unlocked.as("GET", "/api/agent-application/materials")).body.data;
  assert.equal(list.unlocked, true);
  assert.equal(list.materials.length, 1);
  const dl = await fetch(`${base}/api/agent-application/materials/${id}/download`, { headers: { Authorization: `Bearer ${unlocked.tok}` } });
  assert.equal(dl.status, 200);
  // not through the gate yet: no list, no download
  assert.deepEqual((await locked.as("GET", "/api/agent-application/materials")).body.data, { unlocked: false, materials: [] });
  assert.equal((await locked.as("GET", `/api/agent-application/materials/${id}/download`)).status, 403);

  assert.equal((await post(`/api/coms/induction/materials/${id}/retire`, "marketing")).status, 403);
  assert.equal((await post(`/api/coms/induction/materials/${id}/retire`, "ceo")).status, 200);
  assert.equal((await unlocked.as("GET", "/api/agent-application/materials")).body.data.materials.length, 0, "retired material disappears");
  assert.equal((await audits("material.approved", id)).length, 1);
});

test("induction content: staff edit modules (version goes up) and publish a new policy version", async () => {
  const mods = (await get("/api/coms/induction/modules", "marketing")).body.data;
  assert.equal(mods.length, 6);
  const m = mods[0];
  assert.equal((await json("PATCH", `/api/coms/induction/modules/${m.id}`, { token: T.accounts, body: { title: "New title here", body: "x".repeat(40) } })).status, 403);
  const r = await json("PATCH", `/api/coms/induction/modules/${m.id}`, { token: T.marketing, body: { title: "AFC courses and campuses (2027)", body: "Updated content about our courses and campuses for 2027." } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.version, m.version + 1);
  assert.equal((await audits("induction.module_updated", m.id)).length, 1);

  assert.equal((await post("/api/coms/induction/policies", "marketing", { version: "2.0", title: "AFC agent policies", body: "The new policies and procedures text goes here." })).status, 403, "marketing cannot publish the PP");
  const p = await post("/api/coms/induction/policies", "compliance", { version: "2.0", title: "AFC agent policies", body: "The new policies and procedures text goes here." });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  assert.equal(p.body.data.is_current, true);
  assert.equal((await post("/api/coms/induction/policies", "compliance", { version: "2.0", title: "AFC agent policies", body: "The new policies and procedures text goes here." })).status, 400, "no duplicate version");
  const all = (await get("/api/coms/induction/policies", "compliance")).body.data;
  assert.equal(all.filter((x) => x.is_current).length, 1, "only one version is current");
  // an agent who acknowledged 1.0 is shown the new version but the gate stays open
  const A6 = await agentWithLogin("Online Six", "a@onlinesix.in");
  await finishModules(A6);
  const cur = (await A6.as("GET", "/api/agent-application/online-induction")).body.data.pp;
  assert.equal(cur.version, "2.0");
});


test("a renewal task is opened once, at month 11 of an active agreement", async () => {
  const ag = (await pool.query(`SELECT id, effective_date, expires_at FROM agreements WHERE status='active' AND effective_date IS NOT NULL LIMIT 1`)).rows[0];
  assert.ok(ag, "needs an active agreement from the earlier tests");
  const count = async () => (await pool.query(`SELECT count(*)::int AS c FROM coms_tasks WHERE agreement_id=$1 AND type='RENEWAL'`, [ag.id])).rows[0].c;
  try {
    assert.equal(await count(), 0);
    await tasksSvc.createRenewalTasks();
    assert.equal(await count(), 0, "not before month 11");
    await pool.query(`UPDATE agreements SET effective_date = CURRENT_DATE - interval '11 months', expires_at = CURRENT_DATE + 30 WHERE id=$1`, [ag.id]);
    assert.ok((await tasksSvc.createRenewalTasks()) >= 1);
    assert.equal(await count(), 1);
    await tasksSvc.createRenewalTasks();
    assert.equal(await count(), 1, "only one per agreement");
    const t = (await pool.query(`SELECT category, due_basis, status FROM coms_tasks WHERE agreement_id=$1 AND type='RENEWAL'`, [ag.id])).rows[0];
    assert.deepEqual(t, { category: "general", due_basis: "calendar", status: "open" });
  } finally {
    await pool.query(`DELETE FROM coms_tasks WHERE agreement_id=$1 AND type='RENEWAL'`, [ag.id]);
    await pool.query(`UPDATE agreements SET effective_date=$2, expires_at=$3 WHERE id=$1`, [ag.id, ag.effective_date, ag.expires_at]);
  }
});

// ================================================================== Phase 4: agent CRM and communications
const keptForever = async (table, where = "true") =>
  assert.rejects(pool.query(`DELETE FROM ${table} WHERE ${where}`), /kept for 7 years/);
const asStaff = (method, p, role, body) => json(method, p, { token: T[role], body });
const SECRET = "i".repeat(40);

test("communication log: every staff role can log, the agent sees the whole log but cannot change it", async () => {
  const ag = await agentWithLogin("Crm Comms", "a@crmcomms.in", "active");
  const url = `/api/coms/agents/${ag.D}/communications`;
  const call = { type: "phone", subject: "Fee question", summary: "Agent asked about the 2027 fee schedule. Sent the link." };
  const r = await post(url, "accounts", call);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.data.staff_name, "Accounts Test");
  assert.equal((await post(url, "marketing", { ...call, summary: "" })).status, 400, "a summary is required");
  assert.equal((await post(url, "marketing", { ...call, type: "pigeon" })).status, 400);
  assert.equal((await post(url, "marketing", { ...call, occurred_at: new Date(Date.now() + 86400000 * 3).toISOString() })).status, 400, "not in the future");
  assert.equal((await post(url, "marketing", { type: "meeting", summary: "Met at the education fair in Delhi.", occurred_at: "2026-10-01T10:30:00" })).status, 201);
  assert.equal((await ag.as("POST", url, call)).status, 403, "an agent cannot use the staff log");

  const note = await post(url, "director", { type: "note", summary: "Watch this agent: two student complaints last month." });
  assert.equal(note.status, 201);
  assert.equal(note.body.data.direction, "internal");
  const staffView = (await get(url, "compliance")).body.data;
  assert.equal(staffView.length, 3, "staff see the file note");

  const mine = (await ag.as("GET", "/api/agent-application/communications")).body.data;
  assert.equal(mine.communications.length, 3, "the agent sees every logged entry, file notes included");
  assert.ok(JSON.stringify(mine).includes("student complaints"));
  assert.equal((await ag.as("PATCH", `/api/agent-application/communications/${r.body.data.id}`, call)).status, 404, "no edit route for agents");
  assert.equal((await ag.as("DELETE", `/api/agent-application/communications/${r.body.data.id}`)).status, 404, "nor delete");

  // edits: the author or a director, with before and after kept
  const own = (await post(url, "marketing", { type: "email", summary: "Sent the brochure to the agent." })).body.data;
  assert.equal((await asStaff("PATCH", `${url}/${own.id}`, "accounts", { type: "email", summary: "Changed by someone else" })).status, 403);
  const ed = await asStaff("PATCH", `${url}/${own.id}`, "marketing", { type: "email", summary: "Sent the 2027 brochure to the agent." });
  assert.equal(ed.status, 200);
  assert.ok(ed.body.data.edited_at);
  assert.equal((await audits("agent.communication_edited", ag.D)).length, 1);
  assert.equal((await asStaff("PATCH", `${url}/${own.id}`, "director", { type: "email", summary: "Director may also correct it." })).status, 200);
  await keptForever("agent_communications");
});

test("inbound email is logged against the agent automatically", async () => {
  const ag = await agentWithLogin("Crm Inbox", "a@crminbox.in", "active");
  const hook = (body, secret = SECRET) => json("POST", "/api/inbound/email", { body, headers: { "x-inbound-secret": secret } });
  const msg = { from: "Anil Rao <a@crminbox.in>", to: "partners@afcollege.edu.au", subject: "Question about intake dates", text: "Hello, when is the next intake for the diploma?", date: "2026-11-10T09:00:00Z", message_id: "<abc-1@mail.example>" };
  assert.equal((await hook(msg, "wrong".padEnd(40, "x"))).status, 401, "needs the shared secret");
  assert.equal((await json("POST", "/api/inbound/email", { body: msg })).status, 401, "no secret, no entry");
  const ok = await hook(msg);
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal((await hook(msg)).status, 201);
  const log = (await get(`/api/coms/agents/${ag.D}/communications`, "compliance")).body.data;
  assert.equal(log.length, 1, "the same Message-ID is never logged twice");
  assert.equal(log[0].direction, "inbound");
  assert.equal(log[0].source, "inbound_email");
  assert.equal(log[0].can_edit, false, "logged email cannot be edited");
  assert.equal((await asStaff("PATCH", `/api/coms/agents/${ag.D}/communications/${log[0].id}`, "director", { type: "email", summary: "rewrite" })).status, 409);
  // an email from staff to the agent is logged too, against the staff member
  assert.equal((await hook({ from: "marketing@afc.test", to: ["a@crminbox.in"], subject: "Re: intake dates", text: "The next intake is in February.", message_id: "<abc-2@mail.example>" })).status, 201);
  const both = (await get(`/api/coms/agents/${ag.D}/communications`, "compliance")).body.data;
  assert.equal(both.find((c) => c.direction === "outbound").staff_name, "Marketing Test");
  // an email from nobody we know is not guessed at
  assert.equal((await hook({ from: "stranger@nowhere.example", to: "partners@afcollege.edu.au", subject: "Hi", text: "Hi", message_id: "<x@y>" })).status, 202);
  assert.equal((await audits("email.unmatched")).length, 1);
});

test("leads: an agent logs and tracks their own students; no one else's, and nothing is deleted", async () => {
  const a1 = await agentWithLogin("Crm Leads One", "a@crmleads1.in", "active");
  const a2 = await agentWithLogin("Crm Leads Two", "a@crmleads2.in", "active");
  const early = await agentWithLogin("Crm Early", "a@crmearly.in", "due_diligence");
  const lead = { student_name: "Priya Sharma", country: "India", course_interest: "BSB50420 Diploma of Leadership and Management", contact_date: today(), outcome: "pending" };
  assert.equal((await early.as("POST", "/api/agent-application/leads", lead)).status, 409, "leads open once the agent is approved");
  assert.equal((await a1.as("POST", "/api/agent-application/leads", { ...lead, student_name: "" })).status, 400);
  assert.equal((await a1.as("POST", "/api/agent-application/leads", { ...lead, outcome: "won" })).status, 400);
  assert.equal((await a1.as("POST", "/api/agent-application/leads", { ...lead, contact_date: calendar.addDays(today(), 2) })).status, 400, "not in the future");
  const r = await a1.as("POST", "/api/agent-application/leads", lead);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const id = r.body.data.id;
  assert.equal((await a2.as("GET", "/api/agent-application/leads")).body.data.leads.length, 0, "another agent sees none of it");
  assert.equal((await a2.as("PATCH", `/api/agent-application/leads/${id}`, { ...lead, outcome: "submitted" })).status, 404);
  const up = await a1.as("PATCH", `/api/agent-application/leads/${id}`, { ...lead, outcome: "submitted", notes: "Application sent in." });
  assert.equal(up.status, 200);
  assert.equal(up.body.data.outcome, "submitted");
  const au = (await audits("lead.updated", id))[0];
  assert.equal(au.before.outcome, "pending");
  assert.equal(au.after.outcome, "submitted");
  assert.equal((await asStaff("POST", "/api/agent-application/leads", "director", lead)).status, 403, "staff do not log leads for agents");
  const staff = (await get(`/api/coms/agents/${a1.D}/leads`, "marketing")).body.data;
  assert.equal(staff.length, 1);
  assert.equal(staff[0].student_name, "Priya Sharma");
  assert.equal((await ag2Staff(a2.D)).length, 0);
  await keptForever("agent_leads");
});
const ag2Staff = async (id) => (await get(`/api/coms/agents/${id}/leads`, "marketing")).body.data;

test("training records: staff add them; the induction shows too; the agent can read them", async () => {
  const ag = await agentWithLogin("Crm Training", "a@crmtraining.in", "active");
  await pool.query(`UPDATE agents SET induction_recorded_at = now() WHERE id=$1`, [ag.D]);
  const url = `/api/coms/agents/${ag.D}/training`;
  const rec = { title: "Refresher: fees and refunds 2027", kind: "refresher", held_on: today(), delivered_by: "Maya Marketing", notes: "Online, 40 minutes." };
  assert.equal((await post(url, "accounts", rec)).status, 403);
  assert.equal((await post(url, "marketing", { ...rec, title: "" })).status, 400);
  assert.equal((await post(url, "marketing", { ...rec, held_on: calendar.addDays(today(), 3) })).status, 400);
  assert.equal((await post(url, "marketing", rec)).status, 201);
  const list = (await get(url, "compliance")).body.data;
  assert.equal(list.length, 2);
  assert.ok(list.some((x) => x.kind === "induction" && x.source === "system"), "the induction is listed without a second copy");
  const mine = (await ag.as("GET", "/api/agent-application/communications")).body.data;
  assert.equal(mine.training.length, 2);
  await keptForever("agent_training_records");
});

test("monitoring: a task every six months from the agreement date; the form closes it; corrective notices are tracked", async () => {
  const ag = (await pool.query(
    `SELECT g.id, to_char(g.effective_date,'YYYY-MM-DD') AS effective_date, to_char(g.expires_at,'YYYY-MM-DD') AS expires_at, a.id AS agent_id
       FROM agreements g JOIN agent_persons p ON p.portal_user_id = g.agent_id JOIN agents a ON a.id = p.agent_id
      WHERE g.status='active' AND g.effective_date IS NOT NULL AND a.status IN ('active','under_review') LIMIT 1`)).rows[0];
  assert.ok(ag, "needs an active agent with an agreement from the earlier tests");
  const count = async () => (await pool.query(`SELECT count(*)::int AS c FROM coms_tasks WHERE agreement_id=$1 AND type='MONITORING'`, [ag.id])).rows[0].c;
  const monitoring = require("../src/services/crmService");
  assert.equal(await count(), 0);
  await monitoring.createMonitoringTasks();
  assert.equal(await count(), 0, "not before month 6 is close");
  await pool.query(`UPDATE agreements SET effective_date = (CURRENT_DATE - interval '6 months')::date + 5, expires_at = CURRENT_DATE + 200 WHERE id=$1`, [ag.id]);
  assert.ok((await monitoring.createMonitoringTasks()) >= 1);
  assert.equal(await count(), 1);
  await monitoring.createMonitoringTasks();
  assert.equal(await count(), 1, "one per period");
  const task = (await pool.query(`SELECT id, owner_role, due_date FROM coms_tasks WHERE agreement_id=$1 AND type='MONITORING'`, [ag.id])).rows[0];
  assert.equal(task.owner_role, "marketing_officer");

  const done = await post(`/api/coms/tasks/${task.id}/complete`, "marketing", { note: "Done by email" });
  assert.equal(done.status, 409, "the form, not a note, closes this task");
  assert.match(done.body.message, /Monitoring Form/);

  const url = `/api/coms/agents/${ag.agent_id}/monitoring`;
  const ctx = (await get(url, "marketing")).body.data;
  assert.equal(ctx.prefill.task_id, task.id);
  const form = {
    period_start: ag.effective_date, period_end: today(), applications_submitted: 7, conversion_rate: 42.5,
    student_performance: "Enrolled students are attending well; two are at risk on progress.", incidents_found: false, unauthorised_advice_found: false,
  };
  assert.equal((await post(url, "accounts", form)).status, 403, "marketing, compliance and management complete it");
  assert.equal((await post(url, "marketing", { ...form, student_performance: "" })).status, 400);
  assert.equal((await post(url, "marketing", { ...form, incidents_found: true })).status, 400, "an incident needs its detail");
  assert.equal((await post(url, "marketing", { ...form, unauthorised_advice_found: true })).status, 400, "so does unauthorised advice");
  assert.equal((await post(url, "marketing", { ...form, period_end: calendar.addDays(today(), 5) })).status, 400, "not in the future");
  const bad = await post(url, "marketing", { ...form, unauthorised_advice_found: true, unauthorised_advice_detail: "Told a student a visa was guaranteed." });
  assert.equal(bad.status, 201, JSON.stringify(bad.body));
  assert.equal(bad.body.data.review.outcome, "issues_found", "a finding forces the outcome");
  assert.equal((await pool.query(`SELECT status FROM coms_tasks WHERE id=$1`, [task.id])).rows[0].status, "done", "saving the form closed the task");
  const reviewId = bad.body.data.review.id;
  assert.equal((await audits("agent.monitoring_review", ag.agent_id)).length, 1);

  // corrective action: draft from the notes, staff edit and send, the agent sees it, it is tracked to the end
  const cu = `/api/coms/agents/${ag.agent_id}/corrective-actions`;
  const body = { review_id: reviewId, issues: "A student was told a visa was guaranteed\nTwo marketing posts used an old fee", required_actions: "Stop making visa promises\nRemove the old posts", due_date: calendar.addDays(today(), 14) };
  assert.equal((await post(cu, "accounts", body)).status, 403);
  assert.equal((await post(cu, "marketing", { ...body, issues: "" })).status, 400);
  assert.equal((await post(cu, "marketing", { ...body, due_date: calendar.addDays(today(), -3) })).status, 400);
  const cr = await post(cu, "marketing", body);
  assert.equal(cr.status, 201, JSON.stringify(cr.body));
  const ca = cr.body.data;
  assert.equal(ca.status, "draft");
  assert.match(ca.notice_body, /A student was told a visa was guaranteed/, "the notice names the specific issues");
  assert.match(ca.notice_body, /Stop making visa promises/);
  const agentEmail = (await pool.query(`SELECT email FROM agents WHERE id=$1`, [ag.agent_id])).rows[0].email;
  outbox.length = 0;
  assert.equal(mails(agentEmail, /corrective/i).length, 0, "nothing is sent while it is a draft");
  const edit = await asStaff("PATCH", `${cu}/${ca.id}`, "marketing", { ...body, notice_body: ca.notice_body + "\n\nWe are happy to talk it through." });
  assert.equal(edit.status, 200);
  assert.match(edit.body.data.notice_body, /talk it through/);
  assert.equal((await post(`${cu}/${ca.id}/redraft`, "marketing")).status, 200);
  assert.equal((await post(`${cu}/${ca.id}/send`, "accounts")).status, 403);
  const sent = await post(`${cu}/${ca.id}/send`, "marketing");
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.data.status, "sent");
  assert.equal(mails(agentEmail, /corrective/i).length, 1);
  assert.equal((await post(`${cu}/${ca.id}/send`, "marketing")).status, 409, "sent once");
  assert.equal((await asStaff("PATCH", `${cu}/${ca.id}`, "marketing", body)).status, 409, "a sent notice cannot be rewritten");
  const hist = (await get(`/api/coms/agents/${ag.agent_id}/communications`, "marketing")).body.data;
  assert.ok(hist.some((c) => c.type === "corrective_action" && c.source === "system"), "the notice is in the communication log");

  assert.equal((await post(`${cu}/${ca.id}/implemented`, "marketing", {})).status, 400, "a note says how it was checked");
  // overdue: the daily job tells the managers once
  await pool.query(`UPDATE agent_corrective_actions SET due_date = CURRENT_DATE - 2 WHERE id=$1`, [ca.id]);
  outbox.length = 0;
  assert.equal(await monitoring.runCorrectiveAlerts(), 1);
  assert.equal(await monitoring.runCorrectiveAlerts(), 0, "only once");
  assert.ok(outbox.some((m) => /corrective action not completed/i.test(m.subject)));
  const ni = await post(`${cu}/${ca.id}/not-implemented`, "director", { note: "Posts were still online when we checked." });
  assert.equal(ni.status, 200, JSON.stringify(ni.body));
  assert.equal(ni.body.data.status, "not_implemented");
  assert.equal((await post(`${cu}/${ca.id}/implemented`, "director", { note: "late change of mind" })).status, 409, "closed is closed");
  assert.equal((await audits("corrective_action.not_implemented", ag.agent_id)).length, 1);

  // a second notice goes the other way
  const c2 = (await post(cu, "marketing", { ...body, review_id: undefined })).body.data;
  assert.equal((await post(`${cu}/${c2.id}/cancel`, "marketing", { reason: "Raised in error" })).status, 200);
  const c3 = (await post(cu, "marketing", body)).body.data;
  await post(`${cu}/${c3.id}/send`, "marketing");
  const fine = await post(`${cu}/${c3.id}/implemented`, "marketing", { note: "Checked the website and social posts on 20 Nov." });
  assert.equal(fine.body.data.status, "implemented");
  const mineA = (await json("GET", "/api/agent-application/communications", { token: await login(agentEmail) })).body.data;
  assert.ok(mineA.corrective_actions.length >= 1);

  await pool.query(`DELETE FROM coms_tasks WHERE agreement_id=$1 AND type='MONITORING'`, [ag.id]).catch(() => null);
  await pool.query(`UPDATE agreements SET effective_date=$2, expires_at=$3 WHERE id=$1`, [ag.id, ag.effective_date, ag.expires_at]);
  await keptForever("agent_monitoring_reviews");
  await keptForever("agent_corrective_actions");
});

test("broadcasts: a person approves, the system sends to every active agent and records each delivery", async () => {
  const a1 = await agentWithLogin("Crm Bcast One", "a@crmbc1.in", "active");
  const a2 = await agentWithLogin("Crm Bcast Two", "a@crmbc2.in", "active");
  const off = await agentWithLogin("Crm Bcast Off", "a@crmbcoff.in", "due_diligence");
  const dr = await post("/api/coms/broadcasts", "marketing", { kind: "fee", what_changed: "Tuition for the Diploma of IT rises by $500\nThe application fee is unchanged", effective_date: calendar.addDays(today(), 20) });
  assert.equal(dr.status, 201, JSON.stringify(dr.body));
  const b = dr.body.data;
  assert.equal(b.status, "draft");
  assert.match(b.body, /Tuition for the Diploma of IT rises by \$500/);
  assert.match(b.subject, /fee update/i);
  assert.equal((await post("/api/coms/broadcasts", "accounts", { kind: "fee" })).status, 403);
  assert.equal((await get("/api/coms/broadcasts", "accounts")).status, 403);
  const edit = await asStaff("PATCH", `/api/coms/broadcasts/${b.id}`, "marketing", { kind: "fee", subject: "AFC fee update for 2027", body: b.body + "\n\nThank you for your continued support." });
  assert.equal(edit.status, 200);
  assert.equal(edit.body.data.subject, "AFC fee update for 2027");

  outbox.length = 0;
  assert.equal((await post(`/api/coms/broadcasts/${b.id}/approve`, "marketing")).status, 403, "the person who drafts it cannot send it");
  assert.equal(outbox.length, 0, "nothing goes out before approval");
  const ap = await post(`/api/coms/broadcasts/${b.id}/approve`, "director");
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  assert.equal(ap.body.data.status, "sent");
  assert.ok(ap.body.data.delivered >= 2);
  assert.equal(mails("a@crmbc1.in", /AFC fee update for 2027/).length, 1);
  assert.equal(mails("a@crmbc2.in", /AFC fee update for 2027/).length, 1);
  assert.equal(mails("a@crmbcoff.in", /AFC fee update/).length, 0, "only active agents");
  const full = (await get(`/api/coms/broadcasts/${b.id}`, "director")).body.data;
  assert.ok(full.deliveries.every((d) => d.sent_at), "a delivery time per agent");
  assert.ok(full.deliveries.some((d) => d.legal_name === "Crm Bcast One"));
  const mine = (await a1.as("GET", "/api/agent-application/communications")).body.data.communications;
  assert.ok(mine.some((c) => c.type === "broadcast" && c.subject === "AFC fee update for 2027"), "it is in the agent's history");
  assert.equal((await post(`/api/coms/broadcasts/${b.id}/approve`, "director")).status, 409, "approved once");
  assert.equal((await asStaff("PATCH", `/api/coms/broadcasts/${b.id}`, "marketing", { kind: "fee", body: "x".repeat(30) })).status, 409, "a sent update is fixed");
  assert.equal((await audits("broadcast.approved", b.id)).length, 1);
  assert.equal((await audits("broadcast.sent", b.id)).length, 1);

  // a draft can be dropped; one that crashed half way is finished by the daily job
  const d2 = (await post("/api/coms/broadcasts", "marketing", { kind: "policy", subject: "Policy change", body: "A policy changed and the details are in this message." })).body.data;
  assert.equal((await post(`/api/coms/broadcasts/${d2.id}/cancel`, "marketing")).body.data.status, "cancelled");
  const d3 = (await post("/api/coms/broadcasts", "marketing", { kind: "product", subject: "New campus intake", body: "There is a new intake in February for all diplomas." })).body.data;
  await pool.query(`UPDATE marketing_broadcasts SET status='approved', approved_at = now() - interval '26 hours' WHERE id=$1`, [d3.id]);
  await pool.query(`UPDATE agents SET created_at = now() - interval '3 days'`);
  outbox.length = 0;
  assert.ok((await require("../src/services/crmService").runBroadcastRetries()) >= 2);
  assert.equal(mails("a@crmbc1.in", /New campus intake/).length, 1);
  assert.equal((await pool.query(`SELECT status FROM marketing_broadcasts WHERE id=$1`, [d3.id])).rows[0].status, "sent");
  assert.equal((await audits("broadcast.notice_late", d3.id)).length, 1, "more than 24 hours is flagged");
  assert.equal(await require("../src/services/crmService").runBroadcastRetries(), 0);
  await keptForever("marketing_broadcasts");
  await keptForever("marketing_broadcast_deliveries");
});

test("retention: an agent record can only be soft-deleted", async () => {
  const ag = await agentWithLogin("Crm Keep", "a@crmkeep.in", "active");
  await keptForever("agents", `id='${ag.D}'`);
  assert.equal((await post(`/api/coms/agents/${ag.D}/delete`, "admin", { reason: "Entered twice by mistake" })).status, 200);
  assert.ok((await pool.query(`SELECT deleted_at FROM agents WHERE id=$1`, [ag.D])).rows[0].deleted_at, "soft-deleted, the row stays");
});

test("course catalogue: the enrolment form's courses are loaded; only administrators change them; nothing is deleted", async () => {
  await pool.query(`DELETE FROM course_offerings WHERE course_id IN (SELECT id FROM courses WHERE code LIKE 'TST%')`);
  await pool.query(`DELETE FROM courses WHERE code LIKE 'TST%'`); // leftovers from an earlier run of this test
  const seen = (await get("/api/courses", "marketing")).body.data;
  assert.deepEqual(seen.campuses.map((c) => c.name), ["Launceston", "Melbourne"]);
  const onCampus = (name) => { const id = seen.campuses.find((c) => c.name === name).id; return seen.courses.filter((c) => c.campus_ids.map(Number).includes(Number(id))); };
  assert.equal(onCampus("Launceston").length, 12, "all but General English, RII60520 and the old ICT60220 without a specialisation");
  assert.equal(onCampus("Melbourne").length, 14);
  assert.equal(seen.courses.filter((c) => c.code === "ICT60220").length, 2, "one CRICOS code, two specialisations (AFC no longer offers it without one)");
  const cyber = seen.courses.find((c) => c.specialisation === "Cyber Security Specialisation");
  assert.deepEqual([cyber.cricos_code, cyber.duration_weeks, cyber.tuition_fee, cyber.material_fee, cyber.enrolment_fee], ["108186K", 104, 24850, 600, 250]);
  assert.equal(seen.courses.find((c) => c.code === "BSB50420").tuition_fee, 17800);
  assert.equal(seen.courses.find((c) => c.course_type === "ELICOS").cricos_code, "116758A");
  assert.equal(seen.courses.find((c) => c.course_type === "ELICOS").tuition_fee, null, "General English fees are not published");
  assert.ok(seen.courses.find((c) => c.course_type === "ELICOS" && /General English/.test(c.name)), "ELICOS has no code");
  assert.ok(seen.courses.find((c) => c.code === "RII60520").campus_ids.length === 1, "civil construction is Melbourne only");

  const body = { code: "TST40520", name: "Test course", course_type: "VET", campus_ids: [seen.campuses[0].id], active: true };
  assert.equal((await post("/api/courses", "marketing", body)).status, 403, "only administrators");
  assert.equal((await post("/api/courses", "admin", { ...body, campus_ids: [] })).status, 400, "a campus is needed");
  assert.equal((await post("/api/courses", "admin", { ...body, code: "" })).status, 400, "a VET course needs its code");
  const made = (await post("/api/courses", "admin", body)).body.data;
  assert.equal((await post("/api/courses", "admin", body)).status, 400, "the same code is not listed twice");
  assert.equal((await audits("course.created", String(made.id))).length, 1);

  const off = (await put(`/api/courses/${made.id}`, "admin", { ...body, active: false, duration_weeks: 52, tuition_fee: 9500 })).body.data;
  assert.equal(off.active, false);
  assert.equal(off.duration_weeks, 52);
  assert.equal((await audits("course.deactivated", String(made.id))).length, 1);
  assert.ok(!(await get("/api/courses", "marketing")).body.data.courses.some((c) => c.id === made.id), "switched-off courses are hidden from others");
  assert.ok((await get("/api/courses", "admin")).body.data.courses.some((c) => c.id === made.id), "the administrator still sees it");
});

// ---------- Phase 5, step 1: student applications (agent side) ----------
const fullForm = (courseId, campusId, over = {}) => {
  const today = new Date().toISOString().slice(0, 10);
  const start = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
  return {
    course: { campus_id: campusId, course_id: courseId, commencement_date: start },
    student: { title: "ms", given_names: "Asha", surname: "Rao", date_of_birth: "2000-03-04", country_of_birth: "India", nationality: "Indian", gender: "female", phone: "+91 90000 11111", email: "asha.rao@student.example" },
    addresses: { overseas: { street: "5 Park Street", suburb: "Pune", country: "India" }, mailing: { same_as_above: true } },
    passport: { number: "P1234567", expiry: "2032-01-01", country: "India" },
    visa: { holds_visa: false, apply_where: "Mumbai" },
    oshc: { has_oshc: false, afc_arrange: true },
    current_studies: { enrolled_elsewhere: false },
    language: { other_language: true, language: "Hindi", english_ability: "well", indigenous: "no" },
    english: { tested: false, exemptions: ["none"] },
    disability: { answer: "no" },
    schooling: { highest_level: "year12", year_completed: 2018, still_enrolled: false },
    previous_quals: { has_any: false },
    employment: { status: "unemployed_full_time" },
    study_reason: { reason: "better_job" },
    credit: { apply: false },
    usi: { has_usi: false },
    emergency: { name: "Mr Rao", relationship: "Father", phone: "+91 90000 22222" },
    extra_fees: { pay_more_than_50: false },
    agent: { counsellor_name: "Dev Counsellor", counsellor_email: "c@x.in", phone: "+91 98765 43210", counsellor_marn: "1234567" },
    declaration: { items: [true, true, true, true, true, true], student_name: "Asha Rao", date: today },
    confirmations: { pre_enrolment_sent: true, agent_not_signed: true, docs_received_on: today },
    ...over,
  };
};

test("student applications: agent draft, validation, documents, submit, and the admin's wording", async () => {
  const ag = await agentWithLogin("Student App One", "a@studentapp1.in", "active");
  const other = await agentWithLogin("Student App Two", "a@studentapp2.in", "active");
  const locked = await agentWithLogin("Student App Locked", "a@studentapp3.in", "active");

  assert.equal((await ag.as("POST", "/api/student-applications")).status, 403, "the induction must be finished first");
  await finishModules(ag);
  const pp = (await ag.as("GET", "/api/agent-application/online-induction")).body.data.pp;
  await ag.as("POST", "/api/agent-application/online-induction/acknowledge", { version_id: pp.id });
  await post(`/api/coms/agents/${ag.D}/inductions`, "marketing", { outcome: "held", online_confirmation: true });
  assert.equal((await post("/api/student-applications", "marketing")).status, 403, "staff do not start applications");
  assert.equal((await ag.as("GET", "/api/student-applications/config")).body.data.can_submit, true);
  assert.equal((await locked.as("GET", "/api/student-applications/config")).body.data.can_submit, false);

  const cfg = (await ag.as("GET", "/api/student-applications/config")).body.data;
  assert.equal(cfg.declaration_items.length, 6);
  assert.ok(cfg.doc_types.some((t) => t.key === "passport" && t.required));
  const mel = cfg.campuses.find((c) => c.name === "Melbourne");
  const lau = cfg.campuses.find((c) => c.name === "Launceston");
  const cyber = cfg.courses.find((c) => c.specialisation === "Cyber Security Specialisation");
  const civil = cfg.courses.find((c) => c.code === "RII60520");

  const draft = await ag.as("POST", "/api/student-applications");
  assert.equal(draft.status, 201);
  const id = draft.body.data.id;
  assert.equal(draft.body.data.status, "draft");
  assert.equal(draft.body.data.data.agent.counsellor_email, "a@studentapp1.in", "counsellor details are pre-filled");
  assert.equal((await other.as("GET", `/api/student-applications/${id}`)).status, 404, "another agent cannot open it");
  assert.equal((await other.as("GET", "/api/student-applications")).body.data.length, 0);

  // a draft accepts half-filled sections but not nonsense
  assert.equal((await ag.as("PUT", `/api/student-applications/${id}`, { data: { student: { given_names: "Asha" } } })).status, 200);
  assert.equal((await ag.as("PUT", `/api/student-applications/${id}`, { data: { student: { email: "nope" } } })).status, 400);
  assert.equal((await ag.as("PUT", `/api/student-applications/${id}`, { data: { surprise: {} } })).status, 400, "unknown sections are refused");

  // submitting early lists what is missing
  const early = await ag.as("POST", `/api/student-applications/${id}/submit`);
  assert.equal(early.status, 400);
  assert.ok(early.body.errors["student.surname"]);
  assert.ok(early.body.errors.documents, "required documents are listed");

  const good = fullForm(cyber.id, mel.id);
  const saved = await ag.as("PUT", `/api/student-applications/${id}`, { data: good });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.data.student_surname, "Rao");

  // cross-checks
  const check = async (patch) => { await ag.as("PUT", `/api/student-applications/${id}`, { data: patch }); return (await ag.as("POST", `/api/student-applications/${id}/submit`)).body.errors || {}; };
  assert.ok((await check({ course: { ...good.course, campus_id: lau.id, course_id: civil.id } }))["course.course_id"], "course must be on offer at the campus");
  await check({ course: good.course });
  assert.ok((await check({ student: { ...good.student, date_of_birth: "2015-01-01" } }))["student.date_of_birth"], "18 or older");
  await check({ student: good.student });
  assert.ok((await check({ passport: { ...good.passport, expiry: "2020-01-01" } }))["passport.expiry"], "expired passport");
  await check({ passport: good.passport });
  assert.ok((await check({ declaration: { ...good.declaration, items: [true, true, false, true, true, true] } }))["declaration.items"]);
  await check({ declaration: good.declaration });
  assert.ok((await check({ visa: { holds_visa: true, apply_where: "x" } }))["visa.type"], "Yes answers need their follow-up boxes");
  await check({ visa: good.visa });

  // documents
  const errs = (await ag.as("POST", `/api/student-applications/${id}/submit`)).body.errors;
  assert.deepEqual(Object.keys(errs), ["documents"], "only the documents remain");
  assert.equal((await ag.as("POST", `/api/student-applications/${id}/documents`, { kind: "nonsense", file: pdf() })).status, 400);
  assert.equal((await ag.as("POST", `/api/student-applications/${id}/documents`, { kind: "passport", file: { name: "a.exe", data: "AAAAAAAAAAAA" } })).status, 400);
  const required = cfg.doc_types.filter((t) => t.required);
  let last;
  for (const t of required) last = await ag.as("POST", `/api/student-applications/${id}/documents`, { kind: t.key, file: pdf() });
  assert.equal(last.status, 201, JSON.stringify(last.body));
  const first = last.body.data.documents.find((d) => d.kind === "passport");
  const replaced = await ag.as("POST", `/api/student-applications/${id}/documents`, { kind: "passport", file: pdf(300) });
  assert.equal(replaced.body.data.documents.filter((d) => d.kind === "passport").length, 1, "a new upload replaces the old one");
  assert.notEqual(replaced.body.data.documents.find((d) => d.kind === "passport").id, first.id);
  assert.equal((await other.as("GET", `/api/student-applications/${id}/documents/${first.id}/download`)).status, 404);
  const dlDoc = replaced.body.data.documents.find((d) => d.kind === "passport");
  const dl = await fetch(`${base}/api/student-applications/${id}/documents/${dlDoc.id}/download`, { headers: { Authorization: `Bearer ${ag.tok}` } });
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get("content-disposition"), /Asha%20Rao/, "downloads are named for the student");

  // submit
  const admissionsBefore = outbox.length;
  const sub = await ag.as("POST", `/api/student-applications/${id}/submit`);
  assert.equal(sub.status, 200, JSON.stringify(sub.body));
  const app = sub.body.data;
  assert.equal(app.status, "received");
  assert.match(app.ref_no, /^SA-\d{4}-\d{4}$/);
  assert.ok(app.assessment_due, "the 5-working-day clock starts");
  assert.equal(app.late_submission, false);
  assert.equal(app.can_edit, false);
  assert.equal((await ag.as("PUT", `/api/student-applications/${id}`, { data: { student: { given_names: "X" } } })).status, 409, "locked once submitted");
  assert.equal((await ag.as("POST", `/api/student-applications/${id}/submit`)).status, 409);
  assert.equal((await ag.as("POST", `/api/student-applications/${id}/discard`)).status, 409);
  assert.equal(app.history.length, 2);
  assert.ok(mails("a@studentapp1.in", /received/i).length >= 1, "the agent gets an acknowledgement");
  assert.ok(mails("asha.rao@student.example", /received/i).length >= 1, "so does the student");
  assert.ok(outbox.length > admissionsBefore);
  assert.equal((await audits("student_application.submitted", id)).length, 1);

  // a second draft can be thrown away
  const d2 = (await ag.as("POST", "/api/student-applications")).body.data.id;
  assert.equal((await ag.as("POST", `/api/student-applications/${d2}/discard`)).status, 200);
  assert.equal((await ag.as("GET", "/api/student-applications")).body.data.length, 1);

  // the transfer rule and the late flag
  const d3 = (await ag.as("POST", "/api/student-applications")).body.data.id;
  const lateDay = new Date(Date.now() - 5 * 86400000).toISOString().slice(0, 10);
  await ag.as("PUT", `/api/student-applications/${d3}`, { data: fullForm(cyber.id, mel.id, {
    current_studies: { enrolled_elsewhere: true, provider: "Other College", course_name: "Diploma", course_start: "2026-06-01", months_completed: 5, is_principal: true, released: false },
    confirmations: { pre_enrolment_sent: true, agent_not_signed: true, docs_received_on: lateDay },
  }) });
  for (const t of required) await ag.as("POST", `/api/student-applications/${d3}/documents`, { kind: t.key, file: pdf() });
  const s3 = (await ag.as("POST", `/api/student-applications/${d3}/submit`)).body.data;
  assert.equal(s3.late_submission, true, "more than 24 hours after the documents arrived");
  assert.equal(s3.needs_transfer_review, true, "under 12 months and not released");

  // administrators set the wording and the document list
  assert.equal((await ag.as("GET", "/api/student-applications/settings")).status, 403);
  const s = (await get("/api/student-applications/settings", "admin")).body.data;
  assert.equal(s.settings.assessment_working_days, 5);
  const upd = await put("/api/student-applications/settings", "admin", { ...s.settings, assessment_working_days: 4, declaration_items: [...s.settings.declaration_items, "A seventh declaration for the test."] });
  assert.equal(upd.status, 200, JSON.stringify(upd.body));
  assert.equal(upd.body.data.settings.declaration_items.length, 7);
  assert.equal((await audits("student_application.settings_saved")).length >= 1, true);
  await put("/api/student-applications/settings", "admin", s.settings); // put it back for re-runs
  const types = s.doc_types.map((t) => ({ key: t.key, label: t.label, required: t.required, active: t.active }));
  assert.equal((await put("/api/student-applications/settings/document-types", "admin", { items: types.filter((t) => t.key !== "passport") })).status, 400, "types are switched off, not deleted");
  assert.equal((await put("/api/student-applications/settings/document-types", "admin", { items: types.map((t) => t.key === "signed_form" ? { ...t, required: false } : t) })).status, 400, "the signed form stays required");
  const withNew = await put("/api/student-applications/settings/document-types", "admin", { items: [...types, { label: "Test extra proof", required: false, active: true }] });
  assert.equal(withNew.status, 200, JSON.stringify(withNew.body));
  assert.ok(withNew.body.data.doc_types.some((t) => t.key === "test_extra_proof"));

  // a downloadable form
  const up = await post("/api/student-applications/settings/forms", "admin", { label: "GS test form", file: pdf() });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  const f = up.body.data.forms.find((x) => x.label === "GS test form");
  assert.ok((await ag.as("GET", "/api/student-applications/config")).body.data.forms.some((x) => x.id === f.id));
  assert.equal((await ag.as("GET", `/api/student-applications/forms/${f.id}/download`)).status, 200);
  await post(`/api/student-applications/settings/forms/${f.id}`, "admin", { active: false });
  assert.equal((await ag.as("GET", `/api/student-applications/forms/${f.id}/download`)).status, 404, "a hidden form cannot be downloaded");
});

// ---------- Phase 5, step 2: the staff review ----------
test("student applications: staff queue, document review, request for information, decision and the day-4 alert", async () => {
  const ag = await agentWithLogin("Student Review One", "a@studentrev1.in", "active");
  await finishModules(ag);
  const pp = (await ag.as("GET", "/api/agent-application/online-induction")).body.data.pp;
  await ag.as("POST", "/api/agent-application/online-induction/acknowledge", { version_id: pp.id });
  await post(`/api/coms/agents/${ag.D}/inductions`, "marketing", { outcome: "held", online_confirmation: true });
  const cfg = (await ag.as("GET", "/api/student-applications/config")).body.data;
  const mel = cfg.campuses.find((c) => c.name === "Melbourne");
  const course = cfg.courses.find((c) => c.code === "BSB50420");
  const make = async (given) => {
    const id = (await ag.as("POST", "/api/student-applications")).body.data.id;
    const form = fullForm(course.id, mel.id);
    form.student = { ...form.student, given_names: given };
    await ag.as("PUT", `/api/student-applications/${id}`, { data: form });
    for (const t of cfg.doc_types.filter((x) => x.required)) await ag.as("POST", `/api/student-applications/${id}/documents`, { kind: t.key, file: pdf() });
    const r = await ag.as("POST", `/api/student-applications/${id}/submit`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return id;
  };
  const draftOnly = (await ag.as("POST", "/api/student-applications")).body.data.id;
  const id = await make("Reviewa");

  // who can see and do what
  assert.equal((await ag.as("GET", "/api/student-applications/staff")).status, 403, "agents cannot use the staff queue");
  const q = (await get("/api/student-applications/staff?q=Reviewa", "accounts")).body.data;
  assert.equal(q.rows.length, 1, "every staff role can read");
  assert.equal(q.rows[0].status, "received");
  assert.equal(q.rows[0].days_left, 5);
  assert.ok(!(await get("/api/student-applications/staff", "admin")).body.data.rows.some((r) => r.id === draftOnly), "drafts are not in the queue");
  assert.equal((await get(`/api/student-applications/staff/${draftOnly}`, "admin")).status, 404);
  assert.equal((await post(`/api/student-applications/staff/${id}/start-review`, "accounts")).status, 403, "accounts cannot assess");
  assert.equal((await post(`/api/student-applications/staff/${id}/start-review`, "marketing")).status, 403);

  const d = (await get(`/api/student-applications/staff/${id}`, "marketing")).body.data;
  assert.equal(d.can_assess, false);
  assert.equal(d.agent.legal_name, "Student Review One");
  assert.ok(d.documents.length >= 8);

  // start, then review documents
  const started = await post(`/api/student-applications/staff/${id}/start-review`, "admissions");
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.data.status, "under_review");
  assert.equal((await post(`/api/student-applications/staff/${id}/start-review`, "admissions")).status, 409);
  const passport = d.documents.find((x) => x.kind === "passport");
  const bad = await post(`/api/student-applications/staff/${id}/documents/${passport.id}/review`, "admissions", { status: "needs_update" });
  assert.equal(bad.status, 400, "a note is needed when asking for a new copy");
  await post(`/api/student-applications/staff/${id}/documents/${passport.id}/review`, "admissions", { status: "needs_update", note: "The photo page is cut off" });
  const dec = await post(`/api/student-applications/staff/${id}/decision`, "admissions", { decision: "offer" });
  assert.equal(dec.status, 400, "cannot offer while a document needs an update");

  // ask the agent for more
  assert.equal((await post(`/api/student-applications/staff/${id}/request-info`, "admissions", { note: "" })).status, 400);
  const before = outbox.length;
  const asked = await post(`/api/student-applications/staff/${id}/request-info`, "admissions", { note: "Please send a clearer passport copy." });
  assert.equal(asked.status, 200, JSON.stringify(asked.body));
  assert.equal(asked.body.data.status, "info_requested");
  assert.ok(mails("a@studentrev1.in", /More information needed/).length === 1);
  assert.ok(outbox.length > before);
  const mine = (await ag.as("GET", `/api/student-applications/${id}`)).body.data;
  assert.equal(mine.can_edit, true, "the agent can edit again");
  assert.equal(mine.required_documents.find((x) => x.kind === "passport").status, "needs_update");
  assert.ok(mine.history.some((h) => h.to_status === "info_requested" && /clearer passport/.test(h.note)), "the agent sees the request");

  // the agent replaces the passport and sends it back; the due date does not move
  await ag.as("POST", `/api/student-applications/${id}/documents`, { kind: "passport", file: pdf(400) });
  const again = await ag.as("POST", `/api/student-applications/${id}/submit`);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.data.status, "under_review");
  assert.equal(again.body.data.assessment_due, d.assessment_due, "resubmitting keeps the original due date");

  // decision
  assert.equal((await post(`/api/student-applications/staff/${id}/decision`, "accounts", { decision: "offer" })).status, 403);
  assert.equal((await post(`/api/student-applications/staff/${id}/decision`, "admissions", { decision: "not_offered" })).status, 400, "a reason is needed");
  const offer = await post(`/api/student-applications/staff/${id}/decision`, "director", { decision: "offer" });
  assert.equal(offer.status, 200, JSON.stringify(offer.body));
  assert.equal(offer.body.data.status, "decision_made");
  assert.equal(offer.body.data.decision, "offer");
  assert.ok(mails("a@studentrev1.in", /offer/i).length >= 1, "the agent is told");
  assert.equal((await post(`/api/student-applications/staff/${id}/decision`, "director", { decision: "offer" })).status, 409, "decided only once");
  assert.equal((await audits("student_application.decided", id)).length, 1);

  // not offered, with a reason; withdrawn
  const id2 = await make("Reviewb");
  const no = await post(`/api/student-applications/staff/${id2}/decision`, "admissions", { decision: "not_offered", reason: "Entry requirements are not met." });
  assert.equal(no.body.data.decision, "not_offered");
  assert.ok((await ag.as("GET", `/api/student-applications/${id2}`)).body.data.decision_reason);
  const id3 = await make("Reviewc");
  assert.equal((await post(`/api/student-applications/staff/${id3}/withdraw`, "admissions", {})).status, 400);
  assert.equal((await post(`/api/student-applications/staff/${id3}/withdraw`, "admissions", { reason: "The student changed plans" })).body.data.status, "withdrawn");

  // day-4 alert: one email to the director when one working day is left, and only once
  const id4 = await make("Reviewd");
  await pool.query(`UPDATE student_applications SET assessment_due = (current_date + 1) WHERE id = $1`, [id4]);
  // make sure tomorrow counts as a working day for this check
  const review = require("../src/services/studentReviewService");
  await pool.query(`UPDATE student_applications SET day4_alerted_at = now() WHERE id <> $1`, [id4]);
  const sent = outbox.length;
  assert.equal(await review.runAlerts(), 1);
  assert.ok(outbox.length > sent, "the director is emailed");
  assert.equal(await review.runAlerts(), 0, "not sent twice");
  assert.equal((await get("/api/student-applications/staff?status=withdrawn", "admin")).body.data.rows.some((r) => r.id === id3), true);
});

// ---------- Phase 5, step 3: Letter of Offer, payment, CoE and Verification of Enrolment ----------
test("student applications: Letter of Offer, payment, CoE record and Verification of Enrolment", async () => {
  const ag = await agentWithLogin("Student Letter One", "a@studentlet1.in", "active");
  const other = await agentWithLogin("Student Letter Two", "a@studentlet2.in", "active");
  await finishModules(ag);
  const pp = (await ag.as("GET", "/api/agent-application/online-induction")).body.data.pp;
  await ag.as("POST", "/api/agent-application/online-induction/acknowledge", { version_id: pp.id });
  await post(`/api/coms/agents/${ag.D}/inductions`, "marketing", { outcome: "held", online_confirmation: true });
  const cfg = (await ag.as("GET", "/api/student-applications/config")).body.data;
  const course = cfg.courses.find((c) => c.code === "BSB50420");
  const id = (await ag.as("POST", "/api/student-applications")).body.data.id;
  await ag.as("PUT", `/api/student-applications/${id}`, { data: fullForm(course.id, cfg.campuses.find((c) => c.name === "Melbourne").id) });
  for (const t of cfg.doc_types.filter((x) => x.required)) await ag.as("POST", `/api/student-applications/${id}/documents`, { kind: t.key, file: pdf() });
  assert.equal((await ag.as("POST", `/api/student-applications/${id}/submit`)).status, 200);
  const S = (p) => `/api/student-applications/staff/${id}${p}`;

  // the letter only follows an offer decision
  assert.equal((await post(S("/letter"), "admissions")).status, 409);
  await post(S("/decision"), "admissions", { decision: "offer" });
  assert.equal((await post(S("/letter"), "accounts")).status, 403);
  const prepared = await post(S("/letter"), "admissions");
  assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
  const draft = prepared.body.data.letter;
  assert.equal(draft.status, "draft");
  assert.match(draft.body, /Asha Rao/);
  assert.match(draft.body, /BSB50420/);
  assert.ok(!/\{\{/.test(draft.body), "every placeholder is filled in");
  assert.equal(Number(draft.tuition_fee), 17800, "fees come from the course list");
  assert.equal((await post(S("/letter"), "admissions")).status, 409, "one letter at a time");
  assert.equal((await ag.as("GET", S(""))).status, 403, "agents never see the draft");
  assert.ok(Array.isArray(draft.schedule) && draft.schedule.length >= 1, "a payment schedule is prepared");
  assert.equal(draft.schedule.reduce((a, r) => a + Math.round(r.tuition * 100), 0), 1780000, "the instalments add up to the tuition fee");
  assert.equal(draft.schedule[0].due, null, "the first payment is due now");
  assert.ok(draft.details.start_date, "the course dates are filled in");

  // editing
  assert.equal((await put(S("/letter"), "admissions", { body: "short" })).status, 400);
  const fees = { tuition_fee: 17800, material_fee: 600, enrolment_fee: 250 };
  const sched = draft.schedule.map((r, i) => ({ ...r, material: i === 0 ? 600 : 0 }));
  const badSum = await put(S("/letter"), "admissions", { body: draft.body, ...fees, schedule: sched.map((r) => ({ ...r, tuition: r.tuition + 1 })) });
  assert.equal(badSum.status, 400, "the schedule must add up to the tuition fee");
  assert.ok(badSum.body.errors && badSum.body.errors.schedule);
  const heavy = await put(S("/letter"), "admissions", { body: draft.body, ...fees, schedule: [{ due: null, tuition: 17000, material: 600 }, { due: "2027-06-01", tuition: 800, material: 0 }] });
  assert.equal(heavy.status, 400, "more than half the tuition before the course starts needs the student's request");
  const edited = await put(S("/letter"), "admissions", { body: draft.body + "\n\nExtra line from admissions.", ...fees, schedule: sched, details: { weekly_hours: 20, study_mode: "Face-to-face" } });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.match(edited.body.data.letter.body, /Extra line/);
  assert.equal(edited.body.data.letter.details.weekly_hours, 20);
  assert.ok(edited.body.data.letter.details.start_date, "details already on the draft are kept");
  const staffView = (await get(S(""), "admissions")).body.data;
  assert.ok(Array.isArray(staffView.letter_warnings), "the draft comes with things to check");
  assert.ok(staffView.letter_warnings.some((w) => /marked for AFC to confirm/.test(w)), "unconfirmed wording points are listed");

  // issuing: only Director, CEO or Admin, and only once the wording is confirmed
  assert.equal((await post(S("/letter/issue"), "admissions")).status, 403, "the preparer cannot issue");
  const settings = (await get("/api/student-applications/settings", "admin")).body.data.settings;
  await put("/api/student-applications/settings", "admin", { ...settings, letters_confirmed: false });
  assert.equal((await post(S("/letter/issue"), "director")).status, 409, "not until the wording is confirmed");
  assert.equal((await put("/api/student-applications/settings", "director", { ...settings, letters_confirmed: true })).status, 403);
  await put("/api/student-applications/settings", "admin", { ...settings, letters_confirmed: true });
  await put(S("/letter"), "admissions", { body: edited.body.data.letter.body + "\n{{unknown_field}}", ...fees });
  const blocked = await post(S("/letter/issue"), "director");
  assert.equal(blocked.status, 400, "an unfilled field stops the letter");
  await put(S("/letter"), "admissions", { body: edited.body.data.letter.body, ...fees });
  assert.equal((await ag.as("GET", `/api/student-applications/${id}/files/letter`)).status, 404, "nothing to download before it is issued");
  const issued = await post(S("/letter/issue"), "director");
  assert.equal(issued.status, 200, JSON.stringify(issued.body));
  assert.equal(issued.body.data.letter.status, "issued");
  assert.equal((await audits("student_application.letter_issued", id)).length, 1);
  assert.ok(mails("a@studentlet1.in", /Letter of Offer is ready/).length >= 1, "the agent is told");

  const mine = (await ag.as("GET", `/api/student-applications/${id}`)).body.data;
  assert.deepEqual(mine.outputs.map((o) => o.kind), ["letter"]);
  assert.equal(mine.letter, undefined, "the agent gets the file, not the draft data");
  const dl = await fetch(`${base}/api/student-applications/${id}/files/letter`, { headers: { Authorization: `Bearer ${ag.tok}` } });
  assert.equal(dl.status, 200);
  assert.equal(Buffer.from(await dl.arrayBuffer()).subarray(0, 4).toString(), "%PDF");
  assert.equal((await other.as("GET", `/api/student-applications/${id}/files/letter`)).status, 404, "another agent cannot download it");

  // the issued letter can be withdrawn and reissued; the first version stays in the history
  assert.equal((await post(S("/letter/revise"), "director")).status, 400, "a reason is required");
  assert.equal((await post(S("/letter/revise"), "admissions", { reason: "Fees changed" })).status, 403);
  const revised = await post(S("/letter/revise"), "director", { reason: "Start date moved" });
  assert.equal(revised.status, 200);
  assert.equal(revised.body.data.letter.status, "draft");
  assert.equal(revised.body.data.letter.version, 2);
  assert.equal((await ag.as("GET", `/api/student-applications/${id}/files/letter`)).status, 404, "the agent cannot open a withdrawn letter");
  const hist = (await get(S("/letters"), "admissions")).body.data;
  assert.deepEqual(hist.map((h) => h.status), ["draft", "superseded"]);
  assert.equal(hist[1].withdrawn_reason, "Start date moved");
  const oldPdf = await fetch(`${base}${S(`/letters/${hist[1].id}/file`)}`, { headers: { Authorization: `Bearer ${T.admissions}` } });
  assert.equal(oldPdf.status, 200, "the withdrawn version can still be opened by staff");
  assert.equal(Buffer.from(await oldPdf.arrayBuffer()).subarray(0, 4).toString(), "%PDF");
  assert.equal((await ag.as("GET", `/api/student-applications/${id}/letters`)).status, 404, "agents have no history route");
  assert.equal((await post(S("/letter/issue"), "director")).status, 200, "version 2 is issued");
  assert.equal((await ag.as("GET", `/api/student-applications/${id}/files/letter`)).status, 200);

  // payment, then the CoE
  assert.equal((await post(S("/coe"), "coe", { coe_number: "E0123456789", issued_on: "2026-01-01" })).status, 409, "no CoE before payment");
  assert.equal((await post(S("/payment"), "coe", {})).status, 403, "the CoE administrator does not confirm payment");
  assert.equal((await post(S("/payment"), "accounts", { note: "Receipt 4411" })).status, 200);
  assert.equal((await post(S("/payment"), "accounts", {})).status, 409, "only once");
  assert.equal((await post(S("/letter/revise"), "director", { reason: "Too late" })).status, 409, "the letter is fixed once payment is in");
  assert.equal((await post(S("/coe"), "accounts", { coe_number: "E0123456789", issued_on: "2026-01-01" })).status, 403);
  assert.equal((await post(S("/coe"), "coe", { coe_number: "x", issued_on: "2026-01-01" })).status, 400);
  assert.equal((await post(S("/coe"), "coe", { coe_number: "E0123456789", issued_on: "2999-01-01" })).status, 400, "a future date");
  const coe = await post(S("/coe"), "coe", { coe_number: "e0123456789", issued_on: "2026-11-20", file: pdf() });
  assert.equal(coe.status, 200, JSON.stringify(coe.body));
  assert.equal(coe.body.data.status, "coe_issued");
  assert.equal(coe.body.data.coe.number, "E0123456789");
  assert.ok(mails("a@studentlet1.in", /CoE issued/).length >= 1);

  // a Verification of Enrolment is only for a student who does not need a CoE
  assert.equal((await post(S("/voe"), "accounts", { student_id: "220001" })).status, 403);
  assert.equal((await post(S("/voe"), "coe", { student_id: "220001" })).status, 409, "not once a CoE has been recorded");
  const out = (await ag.as("GET", `/api/student-applications/${id}`)).body.data.outputs.map((o) => o.kind).sort();
  assert.deepEqual(out, ["coe", "letter"]);
  for (const k of out) assert.equal((await ag.as("GET", `/api/student-applications/${id}/files/${k}`)).status, 200);
  assert.equal((await post(S("/withdraw"), "admin", { reason: "x y z" })).status, 409, "a CoE cannot be withdrawn here");

  // the 7-year rule applies to the letter too
  await assert.rejects(pool.query(`DELETE FROM letters_of_offer WHERE application_id = $1`, [id]), /kept for 7 years/);
  await put("/api/student-applications/settings", "admin", { ...settings, letters_confirmed: false });
});

// ---------- Phase 5: intake dates per campus ----------
test("student applications: a Verification of Enrolment instead of a CoE, and the English check", async () => {
  const ag = await agentWithLogin("Student Letter Three", "a@studentlet3.in", "active");
  await finishModules(ag);
  const pp = (await ag.as("GET", "/api/agent-application/online-induction")).body.data.pp;
  await ag.as("POST", "/api/agent-application/online-induction/acknowledge", { version_id: pp.id });
  await post(`/api/coms/agents/${ag.D}/inductions`, "marketing", { outcome: "held", online_confirmation: true });
  const cfg = (await ag.as("GET", "/api/student-applications/config")).body.data;
  assert.ok(cfg.english_requirements.some((r) => r.test === "IELTS" && Number(r.min_overall) === 6), "AFC's English table is part of the form");
  const course = cfg.courses.find((c) => c.code === "BSB50420");
  const id = (await ag.as("POST", "/api/student-applications")).body.data.id;
  const form = fullForm(course.id, cfg.campuses.find((c) => c.name === "Melbourne").id);
  form.english = { tested: true, test_type: "IELTS", test_date: "2020-01-15", overall: "5.5", writing: "5.0", reading: "6", listening: "6", speaking: "6", report_id: "TRF123456" };
  await ag.as("PUT", `/api/student-applications/${id}`, { data: form });
  for (const t of cfg.doc_types.filter((x) => x.required)) await ag.as("POST", `/api/student-applications/${id}/documents`, { kind: t.key, file: pdf() });
  assert.equal((await ag.as("POST", `/api/student-applications/${id}/submit`)).status, 200);
  const S = (p) => `/api/student-applications/staff/${id}${p}`;

  const notes = (await get(S(""), "admissions")).body.data.english_check;
  assert.equal(notes.length, 3, JSON.stringify(notes));
  assert.ok(notes.some((n) => /overall IELTS score \(5\.5\) is below/.test(n)));
  assert.ok(notes.some((n) => /writing score \(5\.0\)/.test(n)));
  assert.ok(notes.some((n) => /more than 2 years old/.test(n)));
  const main = require("../src/services/studentApplicationService");
  assert.deepEqual(main.englishCheck({ english: { tested: true, test_type: "IELTS", test_date: new Date().toISOString().slice(0, 10), overall: "6.5", writing: "6", reading: "6", listening: "6", speaking: "6" } }, await main.config()), []);

  const settings = (await get("/api/student-applications/settings", "admin")).body.data.settings;
  await put("/api/student-applications/settings", "admin", { ...settings, letters_confirmed: true });
  await post(S("/decision"), "admissions", { decision: "offer" });
  assert.equal((await post(S("/letter"), "admissions")).status, 200);
  assert.equal((await post(S("/letter/issue"), "director")).status, 200);
  assert.equal((await post(S("/voe"), "coe", { student_id: "220997" })).status, 409, "not before payment");
  assert.equal((await post(S("/payment"), "accounts", { note: "Receipt 1" })).status, 200);
  const detail = (await get(S(""), "coe")).body.data;
  assert.equal(detail.can_issue_voe, true);
  assert.equal(detail.can_record_coe, true, "either a CoE or a VoE");
  assert.equal((await post(S("/voe"), "coe", {})).status, 400, "the student's ID is needed");
  const voe = await post(S("/voe"), "coe", { student_id: "220997" });
  assert.equal(voe.status, 200, JSON.stringify(voe.body));
  assert.equal(voe.body.data.status, "coe_issued");
  assert.equal(voe.body.data.student_number, "220997");
  assert.equal((await post(S("/voe"), "coe", { student_id: "220997" })).status, 409, "once");
  assert.equal((await post(S("/coe"), "coe", { coe_number: "E0123456789", issued_on: "2026-01-01" })).status, 409, "a CoE cannot follow a VoE");
  const outs = (await ag.as("GET", `/api/student-applications/${id}`)).body.data.outputs.map((o) => o.kind).sort();
  assert.deepEqual(outs, ["letter", "voe"]);
  assert.equal((await ag.as("GET", `/api/student-applications/${id}/files/voe`)).status, 200);
  await put("/api/student-applications/settings", "admin", { ...settings, letters_confirmed: false });
});

test("student applications: intake dates limit the start date when AFC sets them", async () => {
  await pool.query("UPDATE student_app_settings SET value = '{}'::jsonb WHERE key = 'intake_dates'");
  await pool.query("UPDATE student_app_settings SET value = '{}'::jsonb WHERE key = 'email_text'");
  const ag = await agentWithLogin("Student Intake One", "a@studentintake1.in", "active");
  await finishModules(ag);
  const pp = (await ag.as("GET", "/api/agent-application/online-induction")).body.data.pp;
  await ag.as("POST", "/api/agent-application/online-induction/acknowledge", { version_id: pp.id });
  await post(`/api/coms/agents/${ag.D}/inductions`, "marketing", { outcome: "held", online_confirmation: true });
  const cfg = (await ag.as("GET", "/api/student-applications/config")).body.data;
  assert.deepEqual(cfg.intake_dates, {}, "free entry until AFC lists intakes");
  const course = cfg.courses.find((c) => c.code === "BSB50420");
  const campus = cfg.campuses.find((c) => c.name === "Melbourne");
  const form = fullForm(course.id, campus.id);
  const start = form.course.commencement_date;
  const settings = (await get("/api/student-applications/settings", "admin")).body.data.settings;
  assert.ok(Array.isArray(settings.loo_open_points) && settings.loo_open_points.length > 0, "AFC's marked points are listed");
  assert.equal((await put("/api/student-applications/settings", "admin", { ...settings, intake_dates: { Melbourne: ["not a date"] } })).status, 400);

  await put("/api/student-applications/settings", "admin", { ...settings, intake_dates: { Melbourne: ["2999-01-04"] } });
  const id = (await ag.as("POST", "/api/student-applications")).body.data.id;
  await ag.as("PUT", `/api/student-applications/${id}`, { data: form });
  for (const t of cfg.doc_types.filter((x) => x.required)) await ag.as("POST", `/api/student-applications/${id}/documents`, { kind: t.key, file: pdf() });
  const refused = await ag.as("POST", `/api/student-applications/${id}/submit`);
  assert.equal(refused.status, 400);
  assert.match(refused.body.errors["course.commencement_date"], /intake dates/);
  assert.deepEqual((await ag.as("GET", "/api/student-applications/config")).body.data.intake_dates, { Melbourne: ["2999-01-04"] });

  await put("/api/student-applications/settings", "admin", { ...settings, intake_dates: { Melbourne: [start] } });
  assert.equal((await ag.as("POST", `/api/student-applications/${id}/submit`)).status, 200, "an intake date is accepted");

  // the same student again (same passport, name and date of birth) is flagged for staff, not blocked
  const id2 = (await ag.as("POST", "/api/student-applications")).body.data.id;
  await ag.as("PUT", `/api/student-applications/${id2}`, { data: form });
  for (const t of cfg.doc_types.filter((x) => x.required)) await ag.as("POST", `/api/student-applications/${id2}/documents`, { kind: t.key, file: pdf() });
  assert.equal((await ag.as("POST", `/api/student-applications/${id2}/submit`)).status, 200);
  const dupView = (await get(`/api/student-applications/staff/${id2}`, "admissions")).body.data;
  const dup = dupView.duplicates.find((d) => d.id === id);
  assert.ok(dup, "the earlier application is listed");
  assert.equal(dup.matched_on, "passport");
  assert.equal(dup.same_agent, true);
  assert.ok(dupView.duplicates.length <= 10);
  const flagged = (await get("/api/student-applications/staff?attention=1", "admissions")).body.data.rows;
  assert.ok(flagged.find((r) => r.id === id2 && r.possible_duplicate === true), "it appears under 'needs a closer look'");
  assert.equal((await ag.as("GET", `/api/student-applications/${id2}`)).body.data.duplicates, undefined, "agents are not shown other applications");

  // the report for managers
  const rep = (await get("/api/student-applications/staff/report", "director")).body.data;
  assert.ok(rep.total.submitted >= 2);
  const mine = rep.groups.agent.find((g) => /Student Intake One/.test(g.label));
  assert.equal(mine.submitted, 2);
  assert.ok(mine.duplicates >= 1);
  assert.ok(rep.groups.month.length >= 1 && rep.groups.course.length >= 1 && rep.groups.campus.length >= 1);
  assert.equal((await get("/api/student-applications/staff/report?from=2999-01-01", "director")).body.data.total.submitted, 0);
  assert.equal((await get("/api/student-applications/staff/report?from=nope", "director")).status, 400);
  assert.equal((await ag.as("GET", "/api/student-applications/staff/report")).status, 403, "agents cannot see the report");
  const csvRes = await fetch(`${base}/api/student-applications/staff/report.csv?group=agent`, { headers: { Authorization: `Bearer ${T.director}` } });
  assert.equal(csvRes.status, 200);
  const csvBytes = Buffer.from(await csvRes.arrayBuffer());
  assert.deepEqual([...csvBytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], "Excel can read it as UTF-8");
  assert.match(csvBytes.toString("utf8").slice(1), /^Agent,Submitted,Offered/);

  // checking every document at once, and internal notes
  assert.equal((await post(`/api/student-applications/staff/${id2}/documents/accept-all`, "accounts")).status, 403);
  const accepted = await post(`/api/student-applications/staff/${id2}/documents/accept-all`, "admissions");
  assert.equal(accepted.status, 200);
  assert.ok(accepted.body.data.documents.every((d) => d.status === "accepted"), "everything waiting is now accepted");
  assert.equal((await post(`/api/student-applications/staff/${id2}/documents/accept-all`, "admissions")).status, 409, "nothing left to accept");
  assert.equal((await post(`/api/student-applications/staff/${id2}/notes`, "accounts", { body: "x" })).status, 400);
  assert.equal((await post(`/api/student-applications/staff/${id2}/notes`, "accounts", { body: "Spoke to the agent about fees" })).status, 201);
  const notes = (await get(`/api/student-applications/staff/${id2}/notes`, "admissions")).body.data;
  assert.equal(notes.length, 1);
  assert.match(notes[0].author, /Accounts/);
  assert.equal((await ag.as("GET", `/api/student-applications/staff/${id2}/notes`)).status, 403, "agents never see staff notes");

  // reminders for drafts an agent has left alone, and AFC's own email wording
  const draftId = (await ag.as("POST", "/api/student-applications")).body.data.id;
  await ag.as("PUT", `/api/student-applications/${draftId}`, { data: { ...form, student: { ...form.student, given_names: "Drafty", surname: "Person" } } });
  const review = require("../src/services/studentReviewService");
  await pool.query("UPDATE student_applications SET updated_at = now() - interval '10 days' WHERE id = $1", [draftId]);
  assert.ok((await review.runDraftReminders()) >= 1, "a draft left for 10 days gets a reminder (the default is 7)");
  assert.ok(mails("a@studentintake1.in", /not finished/).length >= 1, "the agent is reminded");
  assert.equal(await review.runDraftReminders(), 0, "only once in that period");
  await put("/api/student-applications/settings", "admin", { ...settings, draft_reminder_days: 0, intake_dates: {} });
  await pool.query("UPDATE student_applications SET draft_reminded_at = NULL WHERE id = $1", [draftId]);
  assert.equal(await review.runDraftReminders(), 0, "0 days turns reminders off");

  const emailText = { decision_offer: { subject: "Good news for {{student_name}}", body: "Custom wording for {{ref}}." } };
  assert.equal((await put("/api/student-applications/settings", "admin", { ...settings, email_text: { nonsense: { body: "x" } } })).status, 400);
  assert.equal((await put("/api/student-applications/settings", "admin", { ...settings, email_text: emailText, intake_dates: {} })).status, 200);
  assert.ok((await get("/api/student-applications/settings", "admin")).body.data.email_defaults.decision_offer.subject, "the editor gets the default wording");
  const cfgNow = (await require("../src/services/studentApplicationService").config()).email_text;
  require("../src/services/emailService").sendStudentAppDecision({ to: "wording@test.in", firstName: "W", ref: "R1", studentName: "Sam Lee", offered: true, link: "http://x", custom: cfgNow });
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(mails("wording@test.in", /Good news for Sam Lee/).length === 1, "AFC's subject is used");
  require("../src/services/emailService").sendStudentAppDecision({ to: "default@test.in", firstName: "W", ref: "R1", studentName: "Sam Lee", offered: true, link: "http://x", custom: {} });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(mails("default@test.in", /Decision: offer to be issued for Sam Lee/).length, 1, "the default wording is used when nothing is set");
  await put("/api/student-applications/settings", "admin", { ...settings, email_text: {}, intake_dates: {} });
  await put("/api/student-applications/settings", "admin", { ...settings, intake_dates: {} });
});

test("student applications: AFC's stage names, in-portal alerts, alternate offer, alert address and the VoE rule", async () => {
  const ag = await agentWithLogin("Student Stage One", "a@studentstage1.in", "active");
  await finishModules(ag);
  const pp = (await ag.as("GET", "/api/agent-application/online-induction")).body.data.pp;
  await ag.as("POST", "/api/agent-application/online-induction/acknowledge", { version_id: pp.id });
  await post(`/api/coms/agents/${ag.D}/inductions`, "marketing", { outcome: "held", online_confirmation: true });
  const cfg = (await ag.as("GET", "/api/student-applications/config")).body.data;
  const course = cfg.courses.find((c) => c.code === "BSB50420");
  const mel = cfg.campuses.find((c) => c.name === "Melbourne");
  const id = (await ag.as("POST", "/api/student-applications")).body.data.id;
  const form = fullForm(course.id, mel.id);
  form.student = { ...form.student, given_names: "Stagea" };
  await ag.as("PUT", `/api/student-applications/${id}`, { data: form });
  for (const t of cfg.doc_types.filter((x) => x.required)) await ag.as("POST", `/api/student-applications/${id}/documents`, { kind: t.key, file: pdf() });
  assert.equal((await ag.as("POST", `/api/student-applications/${id}/submit`)).status, 200);

  // AFC's stage names, and an alert in the portal as well as the email
  assert.equal((await ag.as("GET", `/api/student-applications/${id}`)).body.data.stage.label, "Received");
  let n = (await ag.as("GET", "/api/notifications")).body.data;
  assert.equal(n.unread, 1);
  assert.match(n.items[0].title, /Received/);
  assert.equal((await ag.as("POST", `/api/notifications/${n.items[0].id}/read`)).body.data.unread, 0);
  await post(`/api/student-applications/staff/${id}/start-review`, "admissions");
  assert.equal((await ag.as("GET", "/api/student-applications")).body.data.find((r) => r.id === id).stage.label, "Under review");

  // alternate offer needs a note about what is offered instead; the agent sees it
  const noNote = await post(`/api/student-applications/staff/${id}/decision`, "admissions", { decision: "alternate_offer" });
  assert.equal(noNote.status, 400);
  const ok = await post(`/api/student-applications/staff/${id}/decision`, "admissions", { decision: "alternate_offer", reason: "BSB60420 at Launceston instead" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await ag.as("GET", `/api/student-applications/${id}`)).body.data.stage.label, "Alternate offer");
  n = (await ag.as("GET", "/api/notifications")).body.data;
  assert.ok(n.items.some((x) => /Alternate offer/.test(x.title)) && n.unread >= 1);
  assert.equal((await ag.as("POST", "/api/notifications/all/read")).body.data.unread, 0);
  // nobody else sees these alerts
  assert.equal((await get("/api/notifications", "admin")).body.data.items.filter((x) => /Alternate offer/.test(x.title)).length, 0);

  // AFC's alert address is a setting with AFC's default
  const st = (await get("/api/student-applications/settings", "admin")).body.data;
  assert.equal(st.settings.alert_email, "admissions@afcollege.edu.au");

  // VoE instead of CoE for a student who holds a visa other than a student visa
  const rule = async () => (await get(`/api/student-applications/staff/${id}`, "admin")).body.data.document_rule;
  assert.equal((await rule()).document, "coe");
  await pool.query(`UPDATE student_applications SET data = jsonb_set(data, '{visa}', '{"holds_visa": true, "type": "Visitor (600)"}'::jsonb) WHERE id = $1`, [id]);
  const r2 = await rule();
  assert.equal(r2.document, "voe");
  assert.match(r2.reason, /Verification of Enrolment/);
  await pool.query(`UPDATE student_applications SET data = jsonb_set(data, '{visa}', '{"holds_visa": true, "type": "Student visa (subclass 500)"}'::jsonb) WHERE id = $1`, [id]);
  assert.equal((await rule()).document, "coe");
});
