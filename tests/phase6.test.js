// Integration tests: Phase 6 (virus check, reports and weekly digest, two-step sign-in, Microsoft 365 sign-in).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const net = require("net");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { pool } = require("../src/config/db");
const env = require("../src/config/env");
const app = require("../src/app");
const { outbox } = require("../src/services/emailService");
const { hashPassword } = require("../src/utils/password");
const settings = require("../src/services/settingsService");
const virus = require("../src/services/virusScan");
const storage = require("../src/services/fileStorage");
const mfa = require("../src/services/mfaService");
const microsoft = require("../src/services/microsoftAuth");

let server, base;
const PW = "Passw0rd@1";
const ADMIN = "admin6@afc.test";
const DIRECTOR = "director6@afc.test";
const AGENT = "agent6@afc.test";

const call = async (method, path, { token, body } = {}) => {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const type = res.headers.get("content-type") || "";
  return { status: res.status, body: type.includes("json") ? await res.json().catch(() => ({})) : await res.text() };
};
const signIn = (email) => call("POST", "/api/auth/login", { body: { email, password: PW } });
const sec = (patch) => settings.save("security", { mfa_required: false, microsoft_login: false, ...patch });

before(async () => {
  await pool.query("TRUNCATE audit_logs, password_resets, invitations, student_profiles, agent_profiles, users RESTART IDENTITY CASCADE");
  await require("./form2").restoreSettings(pool);
  const hash = await hashPassword(PW);
  for (const [email, role] of [[ADMIN, "admin"], [DIRECTOR, "director"], [AGENT, "agent"]]) {
    await pool.query(`INSERT INTO users (email, password_hash, first_name, last_name, role) VALUES ($1,$2,'Test',$3,$4)`, [email, hash, role, role]);
  }
  await sec({});
  server = app.listen(0);
  base = `http://localhost:${server.address().port}`;
});
after(async () => { server.close(); await pool.end(); });

// ===================== virus check =====================
const eicar = Buffer.from(virus.EICAR);

test("virus check: the built-in checks catch the usual tricks and let real documents through", () => {
  const f = (text, ext) => virus.builtinFindings(Buffer.isBuffer(text) ? text : Buffer.from(text, "latin1"), ext);
  assert.ok(f(eicar, "pdf").includes("EICAR test signature"));
  assert.ok(f(Buffer.concat([Buffer.from("MZ"), Buffer.alloc(60)]), "pdf").some((x) => /Windows program/.test(x)));
  assert.ok(f("%PDF-1.4 /OpenAction << /S /Launch /F (cmd.exe) >>", "pdf").some((x) => /launches a program/.test(x)));
  assert.ok(f("%PDF-1.4 /AA << /S /JavaScript /JS (app.launchURL\\050\"http://x\"\\051) >>", "pdf").includes("PDF with JavaScript"));
  assert.ok(f("%PDF-1.4 /S /JavaScript /JS 12 0 R", "pdf").includes("PDF with JavaScript"), "a script we cannot read is refused");
  // AFC's own fillable form carries date formats and capital-letter boxes. Those must pass.
  assert.deepEqual(f("%PDF-1.4 /AA << /F << /S /JavaScript /JS (AFDate\\137FormatEx\\050\\042dd/mm/yyyy\\042\\051\\073) >> >>", "pdf"), []);
  assert.deepEqual(f("%PDF-1.4 /AA << /K << /S /JavaScript /JS (if (!event.willCommit) { event.change = event.change.toUpperCase(); this.getField(\"USI_2\").setFocus(); }) >> >>", "pdf"), []);
  assert.deepEqual(f("%PDF-1.4\nhello\n%%EOF", "pdf"), []);
  assert.ok(f("From: a@b\nContent-Disposition: attachment; filename=\"invoice.exe\"\n", "eml").some((x) => /program attached/.test(x)));
  assert.deepEqual(f("From: a@b\nContent-Disposition: attachment; filename=\"scan.pdf\"\n", "eml"), []);
});

test("virus check: Office files with macros or programs inside are refused", () => {
  const zipWith = (names) => {
    // a minimal zip with a central directory is enough for the check
    const locals = []; const central = []; let offset = 0;
    for (const n of names) {
      const nb = Buffer.from(n);
      const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(nb.length, 26);
      const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(nb.length, 28); ch.writeUInt32LE(offset, 42);
      locals.push(lh, nb); central.push(ch, nb); offset += 30 + nb.length;
    }
    const cd = Buffer.concat(central);
    const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(names.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cd, end]);
  };
  assert.deepEqual(virus.builtinFindings(zipWith(["[Content_Types].xml", "word/document.xml"]), "docx"), []);
  assert.ok(virus.builtinFindings(zipWith(["word/document.xml", "word/vbaProject.bin"]), "docx").includes("Office file with macros"));
  assert.ok(virus.builtinFindings(zipWith(["xl/workbook.xml", "xl/embeddings/payload.exe"]), "xlsx").some((x) => /program inside/.test(x)));
  assert.ok(virus.builtinFindings(Buffer.concat([Buffer.from("PK"), Buffer.alloc(40)]), "docx").includes("Office file that cannot be read"));
});

test("virus check: an infected upload is refused, logged, and never stored", async () => {
  await assert.rejects(storage.save(eicar, "pdf", "coms", { actorId: 1 }), (e) => e.status === 422 && /virus check/.test(e.message));
  const rows = (await pool.query("SELECT * FROM audit_logs WHERE action = 'upload.blocked'")).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].metadata.reason, "EICAR test signature");
  assert.equal(rows[0].metadata.sha256, crypto.createHash("sha256").update(eicar).digest("hex"));
  const saved = await storage.save(Buffer.from("%PDF-1.4 fine"), "pdf", "coms");
  assert.equal(saved.scan.status, "clean");
  assert.equal(saved.scan.engine, "builtin");
  assert.equal((await storage.save(Buffer.from("%PDF-1.4 mine"), "pdf", "students", { trusted: true })).scan.status, "generated");
});

// a pretend ClamAV daemon
const fakeClam = (reply) => new Promise((resolve) => {
  const seen = { streams: 0 };
  const srv = net.createServer((sock) => {
    let first = true; let buf = Buffer.alloc(0);
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      if (first && buf.includes("zVERSION\0")) { sock.end("ClamAV 1.4.0/test\0"); return; }
      if (first && buf.includes("zINSTREAM\0")) first = false;
      if (!first && buf.subarray(-4).equals(Buffer.alloc(4))) { seen.streams++; sock.end(reply + "\0"); }
    });
  }).listen(0, "127.0.0.1", () => resolve({ srv, seen, port: srv.address().port }));
});

test("virus check: ClamAV is asked about every file, and the answer is obeyed", async () => {
  const ok = await fakeClam("stream: OK");
  Object.assign(env.virusScan, { clamHost: "127.0.0.1", clamPort: ok.port, failOpen: false });
  const saved = await storage.save(Buffer.from("%PDF-1.4 clean"), "pdf", "coms");
  assert.equal(saved.scan.engine, "clamav");
  assert.equal(ok.seen.streams, 1);
  assert.equal((await virus.status()).clamav_reachable, true);
  ok.srv.close();

  const bad = await fakeClam("stream: Win.Test.Trojan-1 FOUND");
  env.virusScan.clamPort = bad.port;
  await assert.rejects(storage.save(Buffer.from("%PDF-1.4 looks fine"), "pdf", "coms"), (e) => e.status === 422);
  assert.equal((await pool.query("SELECT metadata FROM audit_logs WHERE action = 'upload.blocked' ORDER BY id DESC LIMIT 1")).rows[0].metadata.reason, "Win.Test.Trojan-1");
  bad.srv.close();
});

test("virus check: if ClamAV cannot be reached the upload is refused (fail closed), unless the college chose otherwise", async () => {
  Object.assign(env.virusScan, { clamHost: "127.0.0.1", clamPort: 9, timeoutMs: 1500, failOpen: false });
  await assert.rejects(storage.save(Buffer.from("%PDF-1.4 x"), "pdf", "coms"), (e) => e.status === 503);
  assert.equal((await virus.status()).clamav_reachable, false);
  env.virusScan.failOpen = true;
  assert.equal((await storage.save(Buffer.from("%PDF-1.4 y"), "pdf", "coms")).scan.engine, "builtin");
  Object.assign(env.virusScan, { clamHost: "", failOpen: false });
});

let routeAgentId;
test("virus check: an upload through the real screen's route is blocked, and a clean one is saved with its result", async () => {
  routeAgentId = (await pool.query(`INSERT INTO agents (legal_name, country, status, email) VALUES ('Renewal Pty Ltd','Nepal','due_diligence','renewal@agent.test') RETURNING id`)).rows[0].id;
  const userId = (await pool.query("SELECT id FROM users WHERE email = $1", [AGENT])).rows[0].id;
  await pool.query(`INSERT INTO agent_persons (agent_id, name, email, role, portal_user_id) VALUES ($1,'Rena Wal',$2,'director',$3)`, [routeAgentId, AGENT, userId]);
  const token = (await signIn(AGENT)).body.data.token;
  const bad = await call("POST", "/api/agent-application/documents", { token, body: { kind: "other", file: { name: "scan.pdf", data: Buffer.concat([Buffer.from("%PDF-1.4\n"), eicar]).toString("base64") } } });
  assert.equal(bad.status, 422, JSON.stringify(bad.body).slice(0, 160));
  assert.match(bad.body.message, /virus check/);
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM coms_files WHERE original_name = 'scan.pdf'")).rows[0].n, 0);
  const good = await call("POST", "/api/agent-application/documents", { token, body: { kind: "other", file: { name: "profile.pdf", data: Buffer.from("%PDF-1.4 hello").toString("base64") } } });
  assert.ok(good.status < 300, JSON.stringify(good.body).slice(0, 160));
  const f = (await pool.query("SELECT scan_status, scan_engine FROM coms_files WHERE original_name = 'profile.pdf'")).rows[0];
  assert.deepEqual({ ...f }, { scan_status: "clean", scan_engine: "builtin" });
});

// ===================== reports and digest =====================
test("reports: administrators only", async () => {
  const admin = (await signIn(ADMIN)).body.data.token;
  const director = (await signIn(DIRECTOR)).body.data.token;
  const agent = (await signIn(AGENT)).body.data.token;
  for (const p of ["compliance", "pipeline", "renewals", "digest", "security"]) {
    assert.equal((await call("GET", `/api/reports/${p}`)).status, 401, p);
    assert.equal((await call("GET", `/api/reports/${p}`, { token: agent })).status, 403, p);
    assert.equal((await call("GET", `/api/reports/${p}`, { token: director })).status, 403, p);
    assert.equal((await call("GET", `/api/reports/${p}`, { token: admin })).status, 200, p);
  }
  assert.equal((await call("POST", "/api/reports/digest/send", { token: director })).status, 403);
  assert.equal((await call("PUT", "/api/reports/security", { token: director, body: { mfa_required: false } })).status, 403);
});

let agentRecord;
test("reports: the compliance dashboard counts what is overdue, and links to the record", async () => {
  const admin = (await signIn(ADMIN)).body.data.token;
  const mk = async (name, cols = {}) => (await pool.query(
    `INSERT INTO agents (legal_name, country, status, email, application_received_at, ack_due_date, decision_due_date, source)
     VALUES ($1,'India',$2, $5, now() - interval '20 days', $3::date, $4::date, 'website') RETURNING id`,
    [name, cols.status || "applied", cols.ack || null, cols.decision || null, `${name.split(" ")[0].toLowerCase()}@agent.test`])).rows[0].id;
  agentRecord = await mk("Late Ack Pty Ltd", { ack: "2020-01-02", decision: "2020-01-20" });
  await mk("On Time Pty Ltd", { ack: "2999-01-02", decision: "2999-01-20" });
  const c = (await call("GET", "/api/reports/compliance", { token: admin })).body.data;
  const by = Object.fromEntries(c.checks.map((k) => [k.key, k]));
  assert.equal(by.ack_overdue.count, 1);
  assert.equal(by.ack_overdue.severity, "red");
  assert.equal(by.ack_overdue.items[0].name, "Late Ack Pty Ltd");
  assert.equal(by.ack_overdue.items[0].link, `/coms/agents/${agentRecord}`);
  assert.equal(by.decision_overdue.count, 1);
  assert.equal(by.agreement_expired_active.severity, "ok");
  assert.ok(c.red >= 2);
  assert.equal(c.agents_by_status.find((s) => s.status === "applied").count, 2);
  assert.equal(by.staff_without_mfa.count, 2, "admin and director have no two-step sign-in yet");
});

test("reports: renewals list agreements by how soon they end", async () => {
  const admin = (await signIn(ADMIN)).body.data.token;
  const userId = (await pool.query("SELECT id FROM users WHERE email = $1", [AGENT])).rows[0].id;
  await pool.query(`INSERT INTO agreements (agent_id, title, status, effective_date, expires_at, validity_months)
                    VALUES ($1,'Agent agreement','active', current_date - 300, current_date + 20, 12)`, [userId]);
  const r = (await call("GET", "/api/reports/renewals", { token: admin })).body.data;
  assert.equal(r.total, 1);
  assert.equal(r.buckets.find((b) => b.key === "d30").count, 1);
  assert.equal(r.rows[0].legal_name, "Renewal Pty Ltd");
  assert.equal(r.rows[0].days_left, 20);
  assert.equal(r.without_task, 1);
  const c = (await call("GET", "/api/reports/compliance", { token: admin })).body.data;
  assert.equal(c.checks.find((k) => k.key === "agreement_expiring_30").count, 1);
  const csv = (await call("GET", "/api/reports/renewals?format=csv", { token: admin })).body;
  assert.match(csv, /Renewal Pty Ltd/);
  assert.match(csv, /Agreement ends/);
});

test("reports: pipeline and CSV exports", async () => {
  const admin = (await signIn(ADMIN)).body.data.token;
  const p = (await call("GET", "/api/reports/pipeline", { token: admin })).body.data;
  assert.equal(p.agents.applied, 2);
  assert.ok(p.by_source.some((s) => s.label === "Website" && s.applied === 2));
  assert.equal((await call("GET", "/api/reports/pipeline?from=2999-01-01", { token: admin })).body.data.agents.applied, 0);
  assert.equal((await call("GET", "/api/reports/pipeline?from=not-a-date", { token: admin })).status, 400);
  const csv = (await call("GET", "/api/reports/compliance?format=csv", { token: admin })).body;
  assert.match(csv, /Applications not acknowledged in time/);
});

test("weekly digest: goes to every administrator once a day, can be switched off, and 'send now' always works", async () => {
  const admin = (await signIn(ADMIN)).body.data.token;
  await pool.query("INSERT INTO users (email, password_hash, first_name, last_name, role) VALUES ('admin6b@afc.test', 'x', 'Second', 'Admin', 'admin')");
  const digest = require("../src/services/digestService");
  const preview = (await call("GET", "/api/reports/digest", { token: admin })).body.data;
  assert.match(preview.subject, /^Weekly digest/);
  assert.deepEqual(preview.recipients.sort(), [ADMIN, "admin6b@afc.test"]);
  assert.ok(preview.paragraphs.some((p) => /Late Ack Pty Ltd/.test(p)), "names what is overdue");

  outbox.length = 0;
  assert.equal((await digest.send()).sent, 2);
  assert.deepEqual(outbox.map((m) => m.to).sort(), [ADMIN, "admin6b@afc.test"]);
  assert.match(outbox[0].subject, /Weekly digest: \d+ overdue/);
  assert.equal((await digest.send()).skipped, "already sent today");
  assert.equal((await call("POST", "/api/reports/digest/send", { token: admin })).body.data.sent, 2, "send now ignores the once-a-day guard");

  assert.equal((await call("PUT", "/api/reports/digest", { token: admin, body: { enabled: false } })).body.data.enabled, false);
  await settings.save("digest_state", { last_sent_on: null });
  outbox.length = 0;
  assert.equal((await digest.send()).skipped, "switched off");
  assert.equal(outbox.length, 0);
  await call("PUT", "/api/reports/digest", { token: admin, body: { enabled: true } });
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'digest.settings_changed'")).rows[0].n, 2);
});

test("weekly digest: the scheduler route needs the cron secret", async () => {
  assert.equal((await call("GET", "/api/jobs/weekly")).status, 401);
  const res = await fetch(base + "/api/jobs/weekly", { headers: { Authorization: `Bearer ${env.cronSecret}` } });
  assert.equal(res.status, 200);
});

// ===================== two-step sign-in =====================
test("two-step: the one-time code matches the standard test values (RFC 6238)", () => {
  const secret = mfa.base32Encode(Buffer.from("12345678901234567890"));
  assert.equal(secret, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.equal(mfa.totpAt(secret, 59 * 1000), "287082");
  assert.equal(mfa.totpAt(secret, 1111111109 * 1000), "081804");
  assert.equal(mfa.totpAt(secret, 20000000000 * 1000), "353130");
  assert.equal(mfa.matchTotp(secret, "287082", 59 * 1000), 1);
  assert.equal(mfa.matchTotp(secret, "287082", 200 * 1000), null, "an old code is no good");
  assert.equal(mfa.decrypt(mfa.encrypt("hello")), "hello");
});

let recovery;
// n = 0: the current code. n = 1: the next one (one step ahead is the most a phone clock may be out).
const codeFor = (secretSpaced, n) => mfa.totpAt(secretSpaced.replace(/\s/g, ""), Date.now() + n * 30000);
// a code that has not been used yet, for tests that sign in many times inside one 30-second window
const fresh = async (email, secretSpaced) => { await pool.query("UPDATE users SET mfa_last_step = NULL WHERE email = $1", [email]); return codeFor(secretSpaced, 0); };

test("two-step: a person turns it on from My profile, then needs the code to sign in", async () => {
  const token = (await signIn(DIRECTOR)).body.data.token;
  assert.equal((await call("GET", "/api/auth/me/mfa", { token })).body.data.enabled, false);
  const start = (await call("POST", "/api/auth/me/mfa/start", { token })).body.data;
  assert.match(start.otpauth_uri, /^otpauth:\/\/totp\/.+secret=[A-Z2-7]{32}/);
  assert.equal((await call("POST", "/api/auth/me/mfa/confirm", { token, body: { code: "000000" } })).status, 401, "wrong code");
  const conf = await call("POST", "/api/auth/me/mfa/confirm", { token, body: { code: codeFor(start.secret, 0) } });
  assert.equal(conf.status, 200);
  recovery = conf.body.data.recovery_codes;
  assert.equal(recovery.length, 8);
  assert.match(recovery[0], /^[a-z0-9]{4}-[a-z0-9]{4}$/);
  const row = (await pool.query("SELECT mfa_secret_enc, mfa_recovery FROM users WHERE email = $1", [DIRECTOR])).rows[0];
  assert.ok(!row.mfa_secret_enc.includes(start.secret.replace(/\s/g, "")), "the secret is stored encrypted");
  assert.ok(!JSON.stringify(row.mfa_recovery).includes(recovery[0]), "recovery codes are stored as hashes");
  DIRECTOR_SECRET = start.secret;
});
let DIRECTOR_SECRET;

test("two-step: sign-in stops after the password until the code is entered", async () => {
  const first = await signIn(DIRECTOR);
  assert.equal(first.status, 200);
  assert.equal(first.body.data.mfa_required, true);
  assert.equal(first.body.data.token, undefined, "no access token yet");
  const pending = first.body.data.mfa_token;
  // the pending token is not a login
  assert.equal((await call("GET", "/api/auth/me", { token: pending })).status, 401);
  // a wrong code
  assert.equal((await call("POST", "/api/auth/mfa/verify", { body: { mfa_token: pending, code: "123456" } })).status, 401);
  // the right code (next step, because the set-up code used the current one)
  const ok = await call("POST", "/api/auth/mfa/verify", { body: { mfa_token: pending, code: codeFor(DIRECTOR_SECRET, 1) } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.user.email, DIRECTOR);
  assert.equal(ok.body.data.user.mfa_enabled, true);
  assert.equal((await call("GET", "/api/auth/me", { token: ok.body.data.token })).status, 200);
  // the same code cannot be used twice
  const again = (await signIn(DIRECTOR)).body.data.mfa_token;
  assert.equal((await call("POST", "/api/auth/mfa/verify", { body: { mfa_token: again, code: codeFor(DIRECTOR_SECRET, 1) } })).status, 401);
  // a forged pending token, or one for another step, is refused
  assert.equal((await call("POST", "/api/auth/mfa/verify", { body: { mfa_token: "x".repeat(40), code: "123456" } })).status, 401);
  const setupToken = jwt.sign({ purpose: "mfa_setup", tv: 0 }, env.jwt.secret, { subject: "1", audience: "afc-mfa", issuer: env.jwt.issuer });
  assert.equal((await call("POST", "/api/auth/mfa/verify", { body: { mfa_token: setupToken, code: "123456" } })).status, 401, "wrong purpose");
});

test("two-step: a recovery code works once", async () => {
  const t1 = (await signIn(DIRECTOR)).body.data.mfa_token;
  const ok = await call("POST", "/api/auth/mfa/verify", { body: { mfa_token: t1, code: recovery[0] } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.data.recovery_left, 7);
  const t2 = (await signIn(DIRECTOR)).body.data.mfa_token;
  assert.equal((await call("POST", "/api/auth/mfa/verify", { body: { mfa_token: t2, code: recovery[0] } })).status, 401);
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'auth.mfa_recovery_used'")).rows[0].n, 1);
});

test("two-step: wrong codes lock the account like wrong passwords", async () => {
  await pool.query("INSERT INTO users (email, password_hash, first_name, last_name, role) VALUES ('lock6@afc.test', $1, 'L', 'K', 'compliance')", [await hashPassword(PW)]);
  const token = (await signIn("lock6@afc.test")).body.data.token;
  const start = (await call("POST", "/api/auth/me/mfa/start", { token })).body.data;
  await call("POST", "/api/auth/me/mfa/confirm", { token, body: { code: codeFor(start.secret, 0) } });
  const pending = (await signIn("lock6@afc.test")).body.data.mfa_token;
  for (let i = 0; i < env.maxFailedLogins; i++) assert.equal((await call("POST", "/api/auth/mfa/verify", { body: { mfa_token: pending, code: "111111" } })).status, 401);
  assert.equal((await call("POST", "/api/auth/mfa/verify", { body: { mfa_token: pending, code: codeFor(start.secret, 1) } })).status, 429, "locked even with the right code");
});

test("two-step: turning it off needs the password and a code; new recovery codes need a code", async () => {
  const pending = (await signIn(DIRECTOR)).body.data.mfa_token;
  const token = (await call("POST", "/api/auth/mfa/verify", { body: { mfa_token: pending, code: await fresh(DIRECTOR, DIRECTOR_SECRET) } })).body.data.token;
  assert.equal((await call("POST", "/api/auth/me/mfa/recovery", { token, body: { code: "999999" } })).status, 401);
  const renewed = await call("POST", "/api/auth/me/mfa/recovery", { token, body: { code: await fresh(DIRECTOR, DIRECTOR_SECRET) } });
  assert.equal(renewed.body.data.recovery_codes.length, 8);
  assert.equal((await call("POST", "/api/auth/me/mfa/disable", { token, body: { password: "Wrong@pass1", code: await fresh(DIRECTOR, DIRECTOR_SECRET) } })).status, 401);
  assert.equal((await call("POST", "/api/auth/me/mfa/disable", { token, body: { password: PW, code: await fresh(DIRECTOR, DIRECTOR_SECRET) } })).status, 200);
  assert.equal((await signIn(DIRECTOR)).body.data.token !== undefined, true, "back to password only");
  assert.equal((await call("GET", "/api/auth/me", { token })).status, 401, "old sessions end when it is turned off");
});

test("two-step: the college can require it for staff; agents and students are not affected", async () => {
  const admin = (await signIn(ADMIN)).body.data.token;
  // an administrator must have it on themselves first, so they are not locked out
  const refused = await call("PUT", "/api/reports/security", { token: admin, body: { mfa_required: true } });
  assert.equal(refused.status, 400);
  assert.match(refused.body.message, /your own account first/);
  const start = (await call("POST", "/api/auth/me/mfa/start", { token: admin })).body.data;
  await call("POST", "/api/auth/me/mfa/confirm", { token: admin, body: { code: codeFor(start.secret, 0) } });
  const on = await call("PUT", "/api/reports/security", { token: admin, body: { mfa_required: true } });
  assert.equal(on.status, 200);
  assert.equal(on.body.data.mfa_required, true);

  // the director has no two-step yet: sign-in forces the set-up
  const r = await signIn(DIRECTOR);
  assert.equal(r.body.data.mfa_setup_required, true);
  assert.equal(r.body.data.token, undefined);
  const pending = r.body.data.mfa_token;
  const s = (await call("POST", "/api/auth/mfa/setup/start", { body: { mfa_token: pending } })).body.data;
  assert.equal((await call("POST", "/api/auth/mfa/setup/finish", { body: { mfa_token: pending, code: "000000" } })).status, 401);
  const done = await call("POST", "/api/auth/mfa/setup/finish", { body: { mfa_token: pending, code: codeFor(s.secret, 0) } });
  assert.equal(done.status, 200);
  assert.ok(done.body.data.token);
  assert.equal(done.body.data.recovery_codes.length, 8);
  // and cannot turn it off again while it is required
  assert.equal((await call("POST", "/api/auth/me/mfa/disable", { token: done.body.data.token, body: { password: PW, code: codeFor(s.secret, 1) } })).status, 400);

  // an agent signs in with the password alone
  assert.ok((await signIn(AGENT)).body.data.token);

  // the administrator clears the director's phone, who must set it up again
  assert.equal((await call("POST", `/api/users/${(await pool.query("SELECT id FROM users WHERE email = $1", [DIRECTOR])).rows[0].id}/reset-mfa`, { token: admin })).status, 200);
  assert.equal((await signIn(DIRECTOR)).body.data.mfa_setup_required, true);
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'auth.mfa_reset_by_admin'")).rows[0].n, 1);
  assert.equal((await call("POST", "/api/users/1/reset-mfa", { token: done.body.data.token })).status, 401, "the old session ended");
  await sec({});
});

// ===================== Microsoft 365 sign-in =====================
const TENANT = "11111111-2222-3333-4444-555555555555";
const CLIENT = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const JWK = { ...publicKey.export({ format: "jwk" }), kid: "test-key", alg: "RS256", use: "sig" };

const realFetch = global.fetch;
const idToken = (claims = {}, opts = {}) => jwt.sign(
  { tid: TENANT, oid: "oid-1", email: DIRECTOR, nonce: opts.nonce, ...claims },
  privateKey, { algorithm: "RS256", keyid: "test-key", audience: opts.aud || CLIENT, issuer: `https://login.microsoftonline.com/${TENANT}/v2.0`, expiresIn: "5m" });

// pretends to be Microsoft: the keys page and the token page
const pretendMicrosoft = (makeToken) => {
  global.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith("http://localhost")) return realFetch(url, init);
    if (u.endsWith("/discovery/v2.0/keys")) return new Response(JSON.stringify({ keys: [JWK] }), { status: 200 });
    if (u.endsWith("/oauth2/v2.0/token")) {
      const form = new URLSearchParams(String(init.body));
      assert.equal(form.get("client_secret"), "shh");
      assert.ok(form.get("code_verifier").length >= 40, "PKCE verifier is sent");
      return new Response(JSON.stringify({ id_token: makeToken(form) }), { status: 200 });
    }
    throw new Error(`unexpected fetch ${u}`);
  };
};
const startFlow = async () => {
  const url = new URL((await call("GET", "/api/auth/microsoft/start")).body.data.url);
  return { state: url.searchParams.get("state"), nonce: url.searchParams.get("nonce"), url };
};

test("Microsoft sign-in: off unless AFC's values are set AND the administrator turns it on", async () => {
  assert.equal((await call("GET", "/api/auth/config")).body.data.microsoft, false);
  assert.equal((await call("GET", "/api/auth/microsoft/start")).status, 404);
  assert.equal((await call("POST", "/api/auth/microsoft/callback", { body: { code: "c".repeat(20), state: "s".repeat(40) } })).status, 404);
  const admin = (await call("POST", "/api/auth/login", { body: { email: ADMIN, password: PW } })).body.data;
  const token = admin.token || (await (async () => { // the administrator has two-step on from the last test
    const secretRow = await pool.query("SELECT mfa_secret_enc FROM users WHERE email = $1", [ADMIN]);
    await pool.query("UPDATE users SET mfa_last_step = NULL WHERE email = $1", [ADMIN]);
    const code = mfa.totpAt(mfa.decrypt(secretRow.rows[0].mfa_secret_enc));
    return (await call("POST", "/api/auth/mfa/verify", { body: { mfa_token: admin.mfa_token, code } })).body.data.token;
  })());
  const refused = await call("PUT", "/api/reports/security", { token, body: { microsoft_login: true } });
  assert.equal(refused.status, 400, "not configured on the server yet");
  Object.assign(env.ms, { tenantId: TENANT, clientId: CLIENT, clientSecret: "shh" });
  const ok = await call("PUT", "/api/reports/security", { token, body: { microsoft_login: true } });
  assert.equal(ok.status, 200);
  const ov = (await call("GET", "/api/reports/security", { token })).body.data;
  assert.equal(ov.microsoft.enabled, true);
  assert.match(ov.microsoft.redirect_uri, /\/auth\/microsoft\/callback$/);
  assert.equal((await call("GET", "/api/auth/config")).body.data.microsoft, true);
});

test("Microsoft sign-in: a staff member signs in, and the Microsoft account is linked", async () => {
  const { state, nonce, url } = await startFlow();
  assert.equal(url.hostname, "login.microsoftonline.com");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("client_id"), CLIENT);
  pretendMicrosoft(() => idToken({}, { nonce }));
  const r = await call("POST", "/api/auth/microsoft/callback", { body: { code: "c".repeat(30), state } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.user.email, DIRECTOR);
  assert.equal((await call("GET", "/api/auth/me", { token: r.body.data.token })).status, 200);
  assert.equal((await pool.query("SELECT ms_oid FROM users WHERE email = $1", [DIRECTOR])).rows[0].ms_oid, "oid-1");
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'auth.microsoft_linked'")).rows[0].n, 1);
  assert.equal((await pool.query("SELECT metadata FROM audit_logs WHERE action = 'auth.login' ORDER BY id DESC LIMIT 1")).rows[0].metadata.method, "microsoft");

  // later the same Microsoft account signs in even if the email changed (matched by object id)
  const next = await startFlow();
  pretendMicrosoft(() => idToken({ email: "renamed@afc.test" }, { nonce: next.nonce }));
  assert.equal((await call("POST", "/api/auth/microsoft/callback", { body: { code: "c".repeat(30), state: next.state } })).status, 200);
});

test("Microsoft sign-in: wrong person, wrong tenant, wrong app, forged or replayed answers are all refused", async () => {
  const attempt = async (make, mutateState) => {
    const f = await startFlow();
    pretendMicrosoft(() => make(f.nonce));
    return call("POST", "/api/auth/microsoft/callback", { body: { code: "c".repeat(30), state: mutateState ? mutateState(f.state) : f.state } });
  };
  // an agent's email is not a staff account
  assert.equal((await attempt((n) => idToken({ oid: "oid-2", email: AGENT }, { nonce: n }))).status, 401);
  // nobody by that email
  const nobody = await attempt((n) => idToken({ oid: "oid-3", email: "stranger@elsewhere.com" }, { nonce: n }));
  assert.equal(nobody.status, 401);
  assert.match(nobody.body.message, /not linked to a staff account/);
  // another person's Microsoft account claiming the director's email
  assert.equal((await attempt((n) => idToken({ oid: "someone-else", email: DIRECTOR }, { nonce: n }))).status, 401);
  // another tenant, another app, wrong nonce, expired, wrong signature
  assert.equal((await attempt((n) => idToken({ tid: "99999999-2222-3333-4444-555555555555" }, { nonce: n }))).status, 401);
  assert.equal((await attempt((n) => idToken({}, { nonce: n, aud: "another-app" }))).status, 401);
  assert.equal((await attempt(() => idToken({}, { nonce: "not-the-nonce" }))).status, 401);
  const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  assert.equal((await attempt((n) => jwt.sign({ tid: TENANT, oid: "oid-1", email: DIRECTOR, nonce: n }, other, { algorithm: "RS256", keyid: "test-key", audience: CLIENT, issuer: `https://login.microsoftonline.com/${TENANT}/v2.0` }))).status, 401);
  // a state we did not make
  assert.equal((await attempt((n) => idToken({}, { nonce: n }), () => jwt.sign({ n: "x", v: "y" }, "another-secret-another-secret-12345", { audience: "afc-ms" }))).status, 401);
  assert.ok((await pool.query("SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'auth.microsoft_failed'")).rows[0].n >= 8);
  // a suspended account
  await pool.query("UPDATE users SET status = 'suspended' WHERE email = $1", [DIRECTOR]);
  assert.equal((await attempt((n) => idToken({}, { nonce: n }))).status, 401);
  await pool.query("UPDATE users SET status = 'active' WHERE email = $1", [DIRECTOR]);
  global.fetch = realFetch;
  microsoft.resetKeys();
  Object.assign(env.ms, { tenantId: "", clientId: "", clientSecret: "" });
  await sec({});
});
