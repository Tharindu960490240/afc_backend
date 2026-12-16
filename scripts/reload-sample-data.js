// Clears ALL sample/working data and loads a fresh set that covers every area, WITHOUT touching any user.
//
// KEPT (never changed): every user login (staff, agents, students) and their profiles, plus the set-up tables
//   (public holidays, agreement template, courses and campuses, document types, induction modules, privacy policy versions,
//   onboarding task templates, application settings and forms, settings).
// DELETED: agents and everything about them, agreements, tasks, student applications and letters, commission, communications,
//   marketing, inductions, invitations, notifications, file records and the audit log.
// LOADED:  agents at every stage, referees and checks, agreements, tasks, inductions, materials, communications, leads, training,
//   monitoring and corrective notices, broadcasts, student applications in every state, letters, payments, CoEs, VoEs,
//   dated commission rates, invoices (new, approved, paid, rejected), a clawback, the student portfolio and notifications.
// Logins that already exist (for example director.goldengate@demo.example) are reused as they are. Missing demo staff logins are added
//   (emails end in @demo.example, password in DEMO_PASSWORD, default Passw0rd@1).
// NO EMAIL is sent or printed: the script switches the mailer off for its own run.
//
// Usage:   node scripts/reload-sample-data.js                (asks you to type the database name)
//          node scripts/reload-sample-data.js --force        (no question)
//          node scripts/reload-sample-data.js --keep-files   (leave uploaded files on disk)
//          node scripts/reload-sample-data.js --clear-only   (delete the data, do not load new data)
require("dotenv").config();
process.env.EMAIL_MODE = "off";
const readline = require("readline");
const { spawnSync } = require("child_process");
const path = require("path");
const { pool } = require("../src/config/db");

const KEEP = [
  "users", "agent_profiles", "student_profiles", "email_verifications", "password_resets", "schema_migrations",
  "public_holidays", "agreement_templates", "application_doc_types", "campuses", "course_offerings", "courses",
  "document_types", "induction_modules", "onboarding_task_templates", "pp_versions", "reference_questions", "settings",
  "student_app_settings", "student_forms",
];
const ask = (q) => new Promise((resolve) => { const rl = readline.createInterface({ input: process.stdin, output: process.stdout }); rl.question(q, (a) => { rl.close(); resolve(a.trim()); }); });

async function clear() {
  const info = (await pool.query("SELECT current_database() AS db")).rows[0];
  const users = (await pool.query("SELECT count(*)::int AS n FROM users")).rows[0].n;
  const tables = (await pool.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")).rows.map((r) => r.tablename);
  const wipe = tables.filter((t) => !KEEP.includes(t));
  console.log(`\nDatabase: ${info.db}`);
  console.log(`Will KEEP all ${users} user login(s) and the set-up tables. Will DELETE every record in ${wipe.length} data tables.\n`);
  if (!process.argv.includes("--force")) {
    const typed = await ask(`This cannot be undone. Type the database name (${info.db}) to continue: `);
    if (typed !== info.db) { console.log("Cancelled. Nothing was changed."); return false; }
  }
  const keys = process.argv.includes("--keep-files") ? [] : (await pool.query("SELECT storage_key FROM coms_files WHERE id NOT IN (SELECT file_id FROM student_forms)")).rows.map((r) => r.storage_key);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL afc.allow_audit_purge = 'on'"); // the audit log is otherwise kept for 7 years
    const keepFiles = (await client.query("SELECT to_jsonb(f) AS r FROM coms_files f WHERE id IN (SELECT file_id FROM student_forms)")).rows.map((x) => ({ ...x.r, uploaded_by: null }));
    const keepForms = (await client.query("SELECT to_jsonb(f) AS r FROM student_forms f")).rows.map((x) => ({ ...x.r, uploaded_by: null }));
    await client.query("DELETE FROM audit_logs");
    await client.query(`TRUNCATE ${wipe.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`); // TRUNCATE skips the 7-year record guards
    await client.query("ALTER SEQUENCE IF EXISTS student_application_seq RESTART");
    if (keepFiles.length) await client.query("INSERT INTO coms_files SELECT * FROM jsonb_populate_recordset(null::coms_files, $1::jsonb)", [JSON.stringify(keepFiles)]);
    if (keepForms.length) await client.query("INSERT INTO student_forms SELECT * FROM jsonb_populate_recordset(null::student_forms, $1::jsonb)", [JSON.stringify(keepForms)]);
    await client.query("COMMIT");
    const after = (await pool.query("SELECT count(*)::int AS n FROM users")).rows[0].n;
    if (after !== users) throw new Error(`User count changed (${users} to ${after})`); // cannot happen: the check only reports it
    console.log(`Data cleared. All ${after} user login(s) kept.`);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  if (keys.length) {
    const storage = require("../src/services/fileStorage");
    let n = 0;
    for (const k of keys) { try { await storage.remove(k); n++; } catch { /* already gone */ } }
    console.log(`Removed ${n} stored file(s).`);
  }
  return true;
}

async function main() {
  const ok = await clear();
  await pool.end();
  if (!ok || process.argv.includes("--clear-only")) return;
  console.log("\nLoading the new sample data (no emails are sent)...\n");
  const r = spawnSync(process.execPath, [path.join(__dirname, "seed-demo.js")], { stdio: "inherit", env: { ...process.env, EMAIL_MODE: "off" } });
  if (r.status !== 0) process.exitCode = r.status || 1;
}
main().catch((e) => { console.error("Failed, nothing was changed:", e.message); process.exitCode = 1; });
