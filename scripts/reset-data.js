// Wipes ALL data and keeps only the administrator login(s) plus the system configuration.
//
// KEPT:    administrator users, and the set-up tables (public holidays, agreement template, courses and campuses,
//          document types, induction modules, privacy policy versions, onboarding task templates, application settings and forms, settings).
// DELETED: every other user, agents and everything about them, agreements, tasks, student applications and letters,
//          communications, marketing, inductions, invitations, files records and the audit log.
//          The stored files themselves (uploads) that belong to the deleted records are removed too, unless you pass --keep-files.
//
// Usage:   npm run reset:data                  (asks you to type the database name)
//          npm run reset:data -- --force       (no question: for scripts only)
//          npm run reset:data -- --keep-files  (leave uploaded files on disk)
// Any table that is added later is WIPED unless it is listed in KEEP below.
require("dotenv").config();
const readline = require("readline");
const { pool } = require("../src/config/db");

const KEEP = [
  "users", "schema_migrations", "public_holidays", "agreement_templates", "application_doc_types", "campuses", "course_offerings", "courses",
  "document_types", "induction_modules", "onboarding_task_templates", "pp_versions", "reference_questions", "settings",
  "student_app_settings", "student_forms",
];

const ask = (q) => new Promise((resolve) => { const rl = readline.createInterface({ input: process.stdin, output: process.stdout }); rl.question(q, (a) => { rl.close(); resolve(a.trim()); }); });

async function main() {
  const info = (await pool.query("SELECT current_database() AS db, inet_server_addr()::text AS host")).rows[0];
  const admins = (await pool.query("SELECT email FROM users WHERE role = 'admin' ORDER BY id")).rows;
  if (admins.length === 0) throw new Error("There is no administrator account. Run `npm run seed:admin` first, then try again. Nothing was deleted.");
  const tables = (await pool.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")).rows.map((r) => r.tablename);
  const wipe = tables.filter((t) => !KEEP.includes(t));
  const others = (await pool.query("SELECT count(*)::int AS n FROM users WHERE role <> 'admin'")).rows[0].n;

  console.log(`\nDatabase: ${info.db}  (server ${info.host || "local socket"})`);
  console.log(`Will KEEP: administrator login(s) (${admins.map((a) => a.email).join(", ")}) and the set-up tables.`);
  console.log(`Will DELETE: ${others} other user(s) and every record in ${wipe.length} tables (agents, applications, letters, tasks, communications, audit log, ...).\n`);

  if (!process.argv.includes("--force")) {
    const typed = await ask(`This cannot be undone. Type the database name (${info.db}) to continue: `);
    if (typed !== info.db) { console.log("Cancelled. Nothing was deleted."); return; }
  }

  // the downloadable student forms are set-up data: their file records are kept (and so is the file on disk)
  const keys = process.argv.includes("--keep-files") ? [] : (await pool.query("SELECT storage_key FROM coms_files WHERE id NOT IN (SELECT file_id FROM student_forms)")).rows.map((r) => r.storage_key);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL afc.allow_audit_purge = 'on'"); // the audit log is otherwise kept for 7 years
    // TRUNCATE ... CASCADE on coms_files would also empty student_forms, so those rows are saved and put back
    const keepFiles = (await client.query("SELECT to_jsonb(f) AS r FROM coms_files f WHERE id IN (SELECT file_id FROM student_forms)")).rows.map((x) => ({ ...x.r, uploaded_by: null }));
    const keepForms = (await client.query("SELECT to_jsonb(f) AS r FROM student_forms f")).rows.map((x) => ({ ...x.r, uploaded_by: null }));
    await client.query("DELETE FROM audit_logs");
    // TRUNCATE does not run the 7-year record guards, so it clears those tables as well
    await client.query(`TRUNCATE ${wipe.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);
    await client.query("ALTER SEQUENCE IF EXISTS student_application_seq RESTART"); // student reference numbers start again at 0001
    if (keepFiles.length) await client.query("INSERT INTO coms_files SELECT * FROM jsonb_populate_recordset(null::coms_files, $1::jsonb)", [JSON.stringify(keepFiles)]);
    if (keepForms.length) await client.query("INSERT INTO student_forms SELECT * FROM jsonb_populate_recordset(null::student_forms, $1::jsonb)", [JSON.stringify(keepForms)]);
    const r = await client.query("DELETE FROM users WHERE role <> 'admin'");
    await client.query("UPDATE users SET failed_login_count = 0, locked_until = NULL WHERE role = 'admin'");
    await client.query("COMMIT");
    console.log(`Done. Removed ${r.rowCount} user(s) and all data. Kept ${admins.length} administrator(s).`);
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
}
main().catch((e) => { console.error("Failed, nothing was changed:", e.message); process.exitCode = 1; }).finally(() => pool.end());
