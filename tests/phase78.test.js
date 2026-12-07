// Integration test: AFC phases 6, 7 and 8 (student portfolio, commission and bonus, monitoring enquiry and termination).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { pool } = require("../src/config/db");
const app = require("../src/app");
const { outbox } = require("../src/services/emailService");
const { hashPassword } = require("../src/utils/password");
const settings = require("../src/services/settingsService");
const calendar = require("../src/services/calendarService");

let server, base;
const PW = "Passw0rd@1";
const T = {};
const A = {};
const json = async (method, p, { token, body } = {}) => {
  const res = await fetch(base + p, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
};
const login = async (email) => (await json("POST", "/api/auth/login", { body: { email, password: PW } })).body.data?.token;
const get = (p, t) => json("GET", p, { token: T[t] });
const post = (p, t, body) => json("POST", p, { token: T[t], body: body || {} });
const put = (p, t, body) => json("PUT", p, { token: T[t], body });
const day = (n) => calendar.addDays(calendar.localDate(), n);

async function mkAgent(name, { axId } = {}) {
  const agent = (await pool.query(
    `INSERT INTO agents (legal_name, country, email, status, axcelerate_agent_id) VALUES ($1,'India',$2,'active',$3) RETURNING id`,
    [name, `${name.toLowerCase().replace(/\W/g, "")}@agency.test`, axId || null])).rows[0].id;
  const email = `${name.toLowerCase().replace(/\W/g, "")}-user@agency.test`;
  const uid = (await pool.query(
    `INSERT INTO users (email,password_hash,first_name,last_name,role) VALUES ($1,$2,$3,'Agent','agent') RETURNING id`,
    [email, await hashPassword(PW), name.split(" ")[0]])).rows[0].id;
  await pool.query(`INSERT INTO agent_persons (agent_id,name,email,role,portal_user_id,is_primary_contact) VALUES ($1,$2,$3,'director',$4,true)`, [agent, name, email, uid]);
  return { id: agent, email, uid };
}

async function mkApp(agentId, { course, start, coe = "COE-1", surname = "Student" }) {
  return (await pool.query(
    `INSERT INTO student_applications (agent_id,status,course_id,commencement_date,student_given_names,student_surname,coe_number,coe_issued_on,data)
     VALUES ($1,'coe_issued',$2,$3,'Sam',$4,$5,$3,'{}') RETURNING id`, [agentId, course, start, surname, coe])).rows[0].id;
}

before(async () => {
  await pool.query(`TRUNCATE commission_payments, commission_clawbacks, commission_invoices, commission_student_facts, agent_bonus_config, portfolio_students,
    axcelerate_sync_log, monitoring_enquiries, agent_terminations, student_applications, agent_persons, agents, audit_logs, users RESTART IDENTITY CASCADE`);
  await pool.query("DELETE FROM courses WHERE code IN ('BSB50','GE')");
  await settings.reload();
  const hash = await hashPassword(PW);
  const staff = [["admin", "admin", false], ["ceo", "ceo", false], ["director", "director", true], ["marketing", "marketing_officer", false], ["accounts", "accounts", false]];
  for (const [name, role, auth] of staff) {
    await pool.query(`INSERT INTO users (email,password_hash,first_name,last_name,role,is_authorised_staff) VALUES ($1,$2,$3,'Test',$4,$5)`, [`${name}@afc.test`, hash, name, role, auth]);
  }
  server = app.listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [name] of staff) T[name] = await login(`${name}@afc.test`);
  A.one = await mkAgent("Alpha Education", { axId: "AX-1" });
  A.two = await mkAgent("Beta Education", { axId: "AX-2" });
  T.one = await login(A.one.email);
  T.two = await login(A.two.email);
  A.vet = (await pool.query(`INSERT INTO courses (code,name,course_type,duration_weeks,tuition_fee) VALUES ('BSB50','Diploma','VET',78,10000) RETURNING id`)).rows[0].id;
  A.short = (await pool.query(`INSERT INTO courses (code,name,course_type,duration_weeks,tuition_fee) VALUES ('GE','General English','ELICOS',10,2000) RETURNING id`)).rows[0].id;
});
after(async () => { await pool.query("TRUNCATE student_applications, commission_invoices, commission_student_facts, commission_clawbacks, commission_payments CASCADE").catch(() => {}); await pool.query("DELETE FROM courses WHERE code IN ('BSB50','GE')"); server.close(); await pool.end(); });

// ---------------------------------------------------------------- Phase 6
const CSV = [
  "Agent ID,Student ID,First name,Last name,Course,Campus,CoE number,CoE start,CoE end,Status,Attendance %,Date of birth,Passport,Visa,Address,Email,Phone",
  "AX-1,S1,Ann,One,Diploma,Sydney,COE-1,2026-02-01,2027-08-01,Enrolled,95,2000-01-01,P1234,500,1 Main St,ann@x.test,0400",
  "AX-1,S2,Bob,Two,Diploma,Sydney,COE-2,2026-02-01,2027-08-01,Enrolled,85,2000-01-01,P2234,500,2 Main St,bob@x.test,0401",
  "AX-1,S3,Cy,Three,Diploma,Sydney,COE-3,2026-02-01,2027-08-01,Enrolled,50,,,,,,",
  "AX-1,S4,Di,Four,Diploma,Sydney,COE-4,2026-02-01,2027-08-01,Enrolled,,,,,,,",
  "AX-2,S5,Eve,Five,Diploma,Sydney,COE-5,2026-02-01,2027-08-01,Enrolled,99,,,,,,",
  "AX-9,S6,Fay,Six,Diploma,Sydney,COE-6,2026-02-01,2027-08-01,Enrolled,99,,,,,,",
].join("\n");

test("portfolio: only staff can import; unknown agents and bad rows are reported", async () => {
  assert.equal((await post("/api/portfolio/import", "one", { csv: CSV })).status, 403);
  assert.equal((await post("/api/portfolio/import", "marketing", { csv: CSV })).status, 403);
  const r = await post("/api/portfolio/import", "admin", { csv: CSV });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.inserted, 5);
  assert.ok(/ax-9/i.test(JSON.stringify(r.body.data.unmatched)));
  const again = await post("/api/portfolio/import", "admin", { csv: CSV });
  assert.equal(again.body.data.updated, 5);
  assert.equal((await pool.query("SELECT count(*) FROM portfolio_students")).rows[0].count, "5");
  const log = await get("/api/portfolio/sync-log", "admin");
  assert.equal(log.body.data.length >= 2, true);
});

test("portfolio: an agent sees only their own students, only safe fields, and an honest attendance flag", async () => {
  const r = await get("/api/portfolio/mine", "one");
  assert.equal(r.status, 200);
  const rows = r.body.data.students || r.body.data;
  assert.equal(rows.length, 4);
  const flags = Object.fromEntries(rows.map((s) => [s.last_name, s.attendance_flag]));
  assert.deepEqual(flags, { One: "green", Two: "amber", Three: "red", Four: "no_data" });
  const text = JSON.stringify(r.body);
  for (const secret of ["P1234", "1 Main St", "ann@x.test", "0400", "2000-01-01", "visa", "Eve"]) assert.ok(!text.includes(secret), `leaked ${secret}`);
  const other = await get("/api/portfolio/mine", "two");
  assert.ok(!JSON.stringify(other.body).includes("Ann"));
  const id = rows[0].id;
  assert.equal((await get(`/api/portfolio/mine/${id}`, "two")).status, 404);
  assert.equal((await get(`/api/portfolio/mine/${id}`, "one")).status, 200);
  assert.equal((await get("/api/portfolio/mine", "admin")).status, 403);
});

test("portfolio: staff can preview exactly what an agent sees", async () => {
  const r = await get(`/api/portfolio/staff/agents/${A.one.id}`, "admin");
  assert.equal(r.status, 200);
  assert.ok(!JSON.stringify(r.body).includes("P1234"));
});

test("portfolio: staff set the Axcelerate agent ID; duplicates are refused", async () => {
  assert.equal((await put(`/api/portfolio/staff/agents/${A.one.id}/axcelerate-id`, "marketing", { axcelerate_agent_id: "AX-77" })).status, 403);
  assert.equal((await put(`/api/portfolio/staff/agents/${A.one.id}/axcelerate-id`, "admin", { axcelerate_agent_id: "AX-2" })).status, 409);
  assert.equal((await put(`/api/portfolio/staff/agents/${A.one.id}/axcelerate-id`, "admin", { axcelerate_agent_id: "AX-1" })).status, 200);
  assert.ok((await pool.query("SELECT 1 FROM audit_logs WHERE action='agent.axcelerate_id_set'")).rowCount >= 1);
});

// ---------------------------------------------------------------- Phase 7
let inv;
test("commission: the agent sees which students can be claimed and why not", async () => {
  A.app1 = await mkApp(A.one.id, { course: A.vet, start: "2026-02-01", coe: "COE-1", surname: "One" });
  A.app2 = await mkApp(A.one.id, { course: A.vet, start: day(-3), coe: "COE-NEW", surname: "Recent" });
  const r = await get("/api/commission/mine/eligible", "one");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const s = Object.fromEntries(r.body.data.students.map((x) => [x.application_id, x]));
  assert.equal(s[A.app1].can_submit, true);
  assert.equal(s[A.app2].can_submit, false);
  assert.equal(s[A.app2].checks.find((c) => c.key === "attendance").result, "fail");
  assert.equal(r.body.data.rate_vet, 35);
  assert.equal((await get("/api/commission/mine/eligible", "admin")).status, 403);
});

test("commission: an invoice is blocked until attendance is met, then sent with a 42-day due date", async () => {
  const bad = await post("/api/commission/mine", "one", { application_id: A.app2, invoice_number: "INV-0", invoice_date: day(0), tuition_claimed: 5000 });
  assert.equal(bad.status, 409);
  const ok = await post("/api/commission/mine", "one", { application_id: A.app1, invoice_number: "INV-1", invoice_date: day(0), tuition_claimed: 10000 });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  inv = ok.body.data.id || ok.body.data.invoice?.id;
  assert.ok(inv);
  const dup = await post("/api/commission/mine", "one", { application_id: A.app1, invoice_number: "INV-1b", invoice_date: day(0), tuition_claimed: 10000 });
  assert.equal(dup.status, 409);
  const other = await post("/api/commission/mine", "two", { application_id: A.app1, invoice_number: "INV-9", invoice_date: day(0), tuition_claimed: 1 });
  assert.equal(other.status, 404);
  const row = (await pool.query("SELECT to_char(due_on,'YYYY-MM-DD') d FROM commission_invoices WHERE id=$1", [inv])).rows[0];
  assert.equal(row.d, day(42));
});

test("commission: approving without confirmed tuition needs a manager override with a reason", async () => {
  const d = await get(`/api/commission/staff/${inv}`, "accounts");
  assert.equal(d.status, 200);
  const marketing = await post(`/api/commission/staff/${inv}/approve`, "marketing", {});
  assert.ok([403, 409].includes(marketing.status));
  const noOverride = await post(`/api/commission/staff/${inv}/approve`, "accounts", {});
  assert.equal(noOverride.status, 403);
  assert.equal((await post(`/api/commission/staff/${inv}/approve`, "ceo", { override_reason: "" })).status, 400);
});

test("commission: staff confirm facts, then approval works and Accounts is told", async () => {
  assert.equal((await put(`/api/commission/staff/applications/${A.app1}/facts`, "marketing", { attendance_confirmed: true })).status, 403);
  const f = await put(`/api/commission/staff/applications/${A.app1}/facts`, "accounts", { attendance_confirmed: true, tuition_received: 10000, tuition_received_on: day(-1) });
  assert.equal(f.status, 200, JSON.stringify(f.body));
  outbox.length = 0;
  const a = await post(`/api/commission/staff/${inv}/approve`, "accounts", {});
  assert.equal(a.status, 200, JSON.stringify(a.body));
  const row = (await pool.query("SELECT status, base_amount, total_amount FROM commission_invoices WHERE id=$1", [inv])).rows[0];
  assert.equal(row.status, "approved");
  assert.equal(Number(row.total_amount), 3500);
  assert.ok(outbox.some((m) => m.to === "accounts@afc.test"));
});

test("bonus: off by default, only Authorised Staff can set it, and every change is logged", async () => {
  const o = await get("/api/bonus", "marketing");
  assert.equal(o.status, 200);
  const body = { enabled: true, bonus_type: "percentage", bonus_value: 5, effective_date: day(0), expiry_date: day(90), notes: "Launch" };
  assert.equal((await put(`/api/bonus/${A.one.id}`, "admin", body)).status, 403);
  assert.equal((await put(`/api/bonus/${A.one.id}`, "one", body)).status, 403);
  assert.equal((await put(`/api/bonus/${A.one.id}`, "director", { ...body, expiry_date: null })).status, 400);
  assert.equal((await put(`/api/bonus/${A.one.id}`, "director", { ...body, bonus_value: 0 })).status, 400);
  const ok = await put(`/api/bonus/${A.one.id}`, "director", body);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const h = await get(`/api/bonus/${A.one.id}/audit`, "admin");
  assert.equal(h.body.data.length, 1);
  await assert.rejects(pool.query("UPDATE agent_bonus_config_audit SET notes='x'"), /./);
  await assert.rejects(pool.query("DELETE FROM agent_bonus_config_audit"), /./);
});

test("commission: the bonus applies to long courses only, once per student, and the person who set it cannot approve", async () => {
  await put(`/api/bonus/${A.one.id}`, "director", { enabled: true, bonus_type: "percentage", bonus_value: 5, effective_date: day(-60), expiry_date: day(90), notes: "Backdated" });
  A.app3 = await mkApp(A.one.id, { course: A.vet, start: day(-40), coe: "COE-3B", surname: "Bonus" });
  A.app4 = await mkApp(A.one.id, { course: A.short, start: day(-40), coe: "COE-4B", surname: "Short" });
  for (const id of [A.app3, A.app4]) await put(`/api/commission/staff/applications/${id}/facts`, "accounts", { attendance_confirmed: true, tuition_received: 10000, tuition_received_on: day(-1) });
  const i3 = (await post("/api/commission/mine", "one", { application_id: A.app3, invoice_number: "INV-3", invoice_date: day(0), tuition_claimed: 10000 })).body.data.id;
  const i4 = (await post("/api/commission/mine", "one", { application_id: A.app4, invoice_number: "INV-4", invoice_date: day(0), tuition_claimed: 2000 })).body.data.id;
  const d3 = (await get(`/api/commission/staff/${i3}`, "accounts")).body.data;
  const d4 = (await get(`/api/commission/staff/${i4}`, "accounts")).body.data;
  assert.equal(Number(d3.now.bonus), 500);
  assert.equal(Number(d4.now.bonus), 0);
  const own = await post(`/api/commission/staff/${i3}/approve`, "director", {});
  assert.equal(own.status, 403);
  assert.equal((await post(`/api/commission/staff/${i3}/approve`, "accounts", {})).status, 200);
  assert.equal((await post(`/api/commission/staff/${i4}/approve`, "accounts", {})).status, 200);
  A.i3 = i3;
});

test("commission: a transfer student who started elsewhere after 31 March 2026 can never be approved", async () => {
  A.app5 = await mkApp(A.one.id, { course: A.vet, start: "2026-02-01", coe: "COE-5B", surname: "Transfer" });
  await pool.query(`UPDATE student_applications SET data = jsonb_build_object('current_studies', jsonb_build_object('enrolled_elsewhere',true,'provider','Other College','course_start','2026-05-01')) WHERE id=$1`, [A.app5]);
  await put(`/api/commission/staff/applications/${A.app5}/facts`, "accounts", { attendance_confirmed: true, tuition_received: 5000, tuition_received_on: day(-1) });
  const r = await post("/api/commission/mine", "one", { application_id: A.app5, invoice_number: "INV-5", invoice_date: day(0), tuition_claimed: 5000 });
  assert.equal(r.status, 409);
  assert.equal((await pool.query("SELECT count(*) FROM commission_invoices WHERE application_id=$1", [A.app5])).rows[0].count, "0");
});

test("commission: payment is recorded by Accounts, and a later refund creates a clawback", async () => {
  assert.equal((await post(`/api/commission/staff/${inv}/pay`, "marketing", { paid_on: day(0), amount: 3500 })).status, 403);
  const p = await post(`/api/commission/staff/${inv}/pay`, "accounts", { paid_on: day(0), amount: 3500, reference: "XERO-1" });
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal((await pool.query("SELECT status FROM commission_invoices WHERE id=$1", [inv])).rows[0].status, "paid");
  const f = await put(`/api/commission/staff/applications/${A.app1}/facts`, "accounts", { refunded_amount: 4000, refunded_on: day(0) });
  assert.equal(f.status, 200, JSON.stringify(f.body));
  const c = await get("/api/commission/staff/clawbacks", "accounts");
  assert.equal(c.body.data.length, 1);
  assert.equal(c.body.data[0].status, "flagged");
  A.claw = c.body.data[0].id;
});

test("commission: the clawback is demanded, due in 10 business days, repaid or waived by the right people", async () => {
  outbox.length = 0;
  const d = await post(`/api/commission/staff/clawbacks/${A.claw}/demand`, "accounts", {});
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.ok(outbox.some((m) => m.to === A.one.email));
  const row = (await pool.query("SELECT status, to_char(repay_by,'YYYY-MM-DD') due FROM commission_clawbacks WHERE id=$1", [A.claw])).rows[0];
  assert.equal(row.status, "demanded");
  assert.equal(row.due, await calendar.addBusinessDays(calendar.localDate(), 10));
  assert.equal((await post(`/api/commission/staff/clawbacks/${A.claw}/waive`, "accounts", { reason: "x test" })).status, 403);
  assert.equal((await post(`/api/commission/staff/clawbacks/${A.claw}/repaid`, "accounts", { repaid_on: day(0), repaid_amount: 1400 })).status, 200);
});

test("commission: a rejected invoice can be sent again; settings are editable by admin only", async () => {
  A.app6 = await mkApp(A.two.id, { course: A.vet, start: "2026-02-01", coe: "COE-6B", surname: "Rej" });
  await put(`/api/commission/staff/applications/${A.app6}/facts`, "accounts", { attendance_confirmed: true, tuition_received: 9000, tuition_received_on: day(-1) });
  const i = (await post("/api/commission/mine", "two", { application_id: A.app6, invoice_number: "R-1", invoice_date: day(0), tuition_claimed: 9000 })).body.data.id;
  assert.equal((await post(`/api/commission/staff/${i}/reject`, "accounts", { reason: "Wrong invoice number" })).status, 200);
  assert.equal((await post("/api/commission/mine", "two", { application_id: A.app6, invoice_number: "R-2", invoice_date: day(0), tuition_claimed: 9000 })).status, 201);
  assert.equal((await put("/api/commission/staff/settings", "accounts", { vet_pct: 40 })).status, 403);
  assert.equal((await put("/api/commission/staff/settings", "admin", { vet_pct: 36 })).status, 200);
  assert.equal((await get("/api/commission/mine/eligible", "one")).body.data.rate_vet, 36);
  await put("/api/commission/staff/settings", "admin", { vet_pct: 35 });
});

test("commission: day-35 alert to Accounts goes out once", async () => {
  const c = require("../src/services/commissionService");
  A.app7 = await mkApp(A.two.id, { course: A.vet, start: "2026-02-01", coe: "COE-7B", surname: "Late" });
  await put(`/api/commission/staff/applications/${A.app7}/facts`, "accounts", { attendance_confirmed: true, tuition_received: 9000, tuition_received_on: day(-1) });
  const i = (await post("/api/commission/mine", "two", { application_id: A.app7, invoice_number: "L-1", invoice_date: day(0), tuition_claimed: 9000 })).body.data.id;
  await pool.query("UPDATE commission_invoices SET submitted_at = now() - interval '36 days', due_on = current_date + 6 WHERE id=$1", [i]);
  outbox.length = 0;
  await c.runAlerts();
  const first = outbox.filter((m) => m.to === "accounts@afc.test").length;
  assert.ok(first >= 1);
  await c.runAlerts();
  assert.equal(outbox.filter((m) => m.to === "accounts@afc.test").length, first);
});

// ---------------------------------------------------------------- Phase 8
test("monitoring enquiry: staff send it, the agent answers in the portal, staff see the answers", async () => {
  outbox.length = 0;
  assert.equal((await post(`/api/lifecycle/agents/${A.one.id}/enquiries`, "accounts", {})).status, 403);
  const s = await post(`/api/lifecycle/agents/${A.one.id}/enquiries`, "marketing", {});
  assert.equal(s.status, 201, JSON.stringify(s.body));
  assert.ok(outbox.some((m) => m.to === A.one.email));
  const mine = await get("/api/lifecycle/enquiries/mine", "one");
  const q = mine.body.data[0];
  assert.equal(q.responded_at, null);
  assert.equal((await get("/api/lifecycle/enquiries/mine", "two")).body.data.length, 0);
  assert.equal((await post(`/api/lifecycle/enquiries/mine/${q.id}/answer`, "two", { answers: [{ id: "1", answer: "x" }] })).status, 404);
  const ans = q.questions.map((x) => ({ id: String(x.id), answer: "Fine" }));
  assert.equal((await post(`/api/lifecycle/enquiries/mine/${q.id}/answer`, "one", { answers: ans })).status, 200);
  const staffView = await get(`/api/lifecycle/agents/${A.one.id}/enquiries`, "marketing");
  assert.ok(staffView.body.data[0].responded_at);
});

test("termination: standard notice gives 10 working days and the agent keeps access until then", async () => {
  const r = await post(`/api/lifecycle/agents/${A.two.id}/terminations`, "marketing", { kind: "standard", given_by: "afc", reason: "End of cooperation" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const t = (await pool.query("SELECT status, to_char(notice_ends_on,'YYYY-MM-DD') e FROM agent_terminations WHERE agent_id=$1", [A.two.id])).rows[0];
  assert.equal(t.status, "pending");
  assert.equal(t.e, await calendar.addBusinessDays(calendar.localDate(), 10));
  assert.equal((await get("/api/commission/mine/eligible", "two")).status, 200);
  assert.equal((await pool.query("SELECT status FROM agents WHERE id=$1", [A.two.id])).rows[0].status, "active");
  await pool.query("UPDATE agent_terminations SET notice_ends_on = current_date - 1 WHERE agent_id=$1", [A.two.id]);
  const life = require("../src/services/lifecycleService");
  await life.runDue();
  assert.equal((await pool.query("SELECT status FROM agents WHERE id=$1", [A.two.id])).rows[0].status, "terminated");
  assert.equal((await pool.query("SELECT status FROM agent_terminations WHERE agent_id=$1", [A.two.id])).rows[0].status, "completed");
});

test("termination: immediate termination needs CEO sign-off, cannot be self-approved, and stops logins at once", async () => {
  const a = await mkAgent("Gamma Education");
  const gt = await login(a.email);
  assert.ok(gt);
  const bad = await post(`/api/lifecycle/agents/${a.id}/terminations`, "marketing", { kind: "immediate", given_by: "afc", reason: "Serious", grounds: "not_a_ground" });
  assert.equal(bad.status, 400);
  const r = await post(`/api/lifecycle/agents/${a.id}/terminations`, "marketing", { kind: "immediate", given_by: "afc", reason: "Misleading recruitment found", grounds: "misleading_recruitment" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const id = (await pool.query("SELECT id, status FROM agent_terminations WHERE agent_id=$1", [a.id])).rows[0];
  assert.equal(id.status, "pending");
  assert.equal((await get("/api/portfolio/mine", "marketing")).status, 403);
  assert.equal((await post(`/api/lifecycle/terminations/${id.id}/approve`, "marketing")).status, 403);
  assert.equal((await post(`/api/lifecycle/terminations/${id.id}/approve`, "ceo")).status, 200);
  assert.equal((await pool.query("SELECT status FROM agents WHERE id=$1", [a.id])).rows[0].status, "terminated");
  assert.equal((await json("POST", "/api/auth/login", { body: { email: a.email, password: PW } })).status === 200 && true, false);
  assert.equal((await get("/api/portfolio/mine", "one")).status, 200);
  const audit = (await pool.query("SELECT 1 FROM audit_logs WHERE action LIKE '%terminat%'")).rowCount;
  assert.ok(audit >= 1);
});

test("termination: the CEO can end an agreement at once, and a notice can be withdrawn before it takes effect", async () => {
  const a = await mkAgent("Delta Education");
  const r = await post(`/api/lifecycle/agents/${a.id}/terminations`, "ceo", { kind: "immediate", given_by: "afc", reason: "Regulator request", grounds: "regulatory_investigation" });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await pool.query("SELECT status FROM agents WHERE id=$1", [a.id])).rows[0].status, "terminated");
  const b = await mkAgent("Epsilon Education");
  await post(`/api/lifecycle/agents/${b.id}/terminations`, "marketing", { kind: "standard", given_by: "agent", reason: "Closing the agency" });
  const t = (await pool.query("SELECT id FROM agent_terminations WHERE agent_id=$1", [b.id])).rows[0].id;
  assert.equal((await post(`/api/lifecycle/terminations/${t}/withdraw`, "marketing", { reason: "Changed their mind" })).status, 200);
  assert.equal((await pool.query("SELECT status FROM agent_terminations WHERE id=$1", [t])).rows[0].status, "withdrawn");
  assert.equal((await pool.query("SELECT status FROM agents WHERE id=$1", [b.id])).rows[0].status, "active");
});

test("termination: texts are editable by admin only", async () => {
  assert.equal((await put("/api/lifecycle/terminations/config", "marketing", { notice_working_days: 12 })).status, 403);
  assert.equal((await put("/api/lifecycle/terminations/config", "admin", { notice_working_days: 12 })).status, 200);
  assert.equal((await get("/api/lifecycle/terminations/config", "marketing")).status, 200);
  await put("/api/lifecycle/terminations/config", "admin", { notice_working_days: 10 });
});
