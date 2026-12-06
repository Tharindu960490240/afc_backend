// Loads AFC's downloadable forms (Genuine Student Assessment Form and English Comparison Table) so agents can download them
// from the enrolment form. Run once: `npm run load:forms`. It skips a form that is already there, and the reset script keeps them.
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const { pool, withTransaction } = require("../src/config/db");
const storage = require("../src/services/fileStorage");
const ddRepo = require("../src/repositories/dueDiligenceRepo");
const repo = require("../src/repositories/studentAppRepo");

const FORMS = [
  ["Genuine Student Assessment Form (V3.2)", "Genuine Student Assessment Form V3.2.pdf"],
  ["English Comparison Table (V3.2)", "English Comparison Table V3.2.pdf"],
];

async function main() {
  const admin = (await pool.query("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1")).rows[0];
  for (const [label, file] of FORMS) {
    if ((await pool.query("SELECT 1 FROM student_forms WHERE label = $1", [label])).rowCount) { console.log(`Already loaded: ${label}`); continue; }
    const buffer = fs.readFileSync(path.join(__dirname, "..", "seed-files", file));
    const saved = await storage.save(buffer, "pdf", "forms", { trusted: true });
    await withTransaction(async (client) => {
      const fileId = await ddRepo.insertFile(client, { kind: "student_form", name: file, ...saved, mime: "application/pdf", actorId: admin ? admin.id : null });
      await repo.insertForm(client, { label, fileId, userId: admin ? admin.id : null });
    });
    console.log(`Loaded: ${label}`);
  }
}
main().catch((e) => { console.error("Failed:", e.message); process.exitCode = 1; }).finally(() => pool.end());
