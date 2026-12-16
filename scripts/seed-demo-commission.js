// Sample commission data (Phases 6 to 8): dated commission rates for each agent, students whose four weeks and tuition are confirmed,
// invoices in every state (new, approved, paid, rejected), a clawback after a refund, a CSV-style student portfolio and in-portal notifications.
// It uses the real services, so every rule is applied as in the portal. Nothing is emailed (the caller sets EMAIL_MODE=off).
const { pool } = require("../src/config/db");
const commission = require("../src/services/commissionService");
const rates = require("../src/services/commissionRateService");
const portfolio = require("../src/services/portfolioService");
const notifications = require("../src/services/notificationService");

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

async function seed() {
  const user = async (email) => (await pool.query("SELECT id, role FROM users WHERE lower(email) = $1", [email])).rows[0];
  const director = await user("director@demo.example"), accounts = await user("accounts@demo.example"), coe = await user("coe@demo.example");
  if (!director || !accounts) return null;
  const done = { rates: 0, invoices: 0, clawbacks: 0, portfolio: 0 };

  // ---- the people and applications we can use ----
  const agents = (await pool.query(
    `SELECT a.id, a.legal_name, a.country, u.id AS uid, u.role AS urole FROM agents a
       JOIN agent_persons p ON p.agent_id = a.id AND p.is_primary_contact JOIN users u ON u.id = p.portal_user_id
      WHERE a.email LIKE '%@demo.example' AND a.status = 'active' ORDER BY a.legal_name`)).rows;
  if (!agents.length) return done;
  const asUser = (a) => ({ id: a.uid, role: a.urole });

  // ---- dated commission rates (Schedule 1 of the agreement): every agent has their own, a few changed during the year ----
  for (let i = 0; i < agents.length; i++) {
    const a = agents[i];
    const set = [["onshore_vet", 32 + (i % 4) * 2], ["elicos", 27 + (i % 3) * 2], ["offshore", 22 + (i % 5) * 2]];
    for (const [category, pct] of set) {
      try { await rates.add(director, a.id, { category, rate_pct: pct, effective_from: day(-330), note: "Sample rate" }, {}); done.rates++; } catch (e) { console.log("  rate skipped:", e.message); }
    }
    if (i % 3 === 0) { // a newer rate that replaces the first one from 60 days ago
      try { await rates.add(director, a.id, { category: "onshore_vet", rate_pct: 40, effective_from: day(-60), note: "Raised after the annual review" }, {}); done.rates++; } catch (e) { console.log("  rate skipped:", e.message); }
    }
  }

  // ---- students who already have a CoE: make them far enough into their course to claim ----
  const students = (await pool.query(
    `SELECT s.id, s.agent_id, s.student_given_names AS given, s.student_surname AS surname, s.coe_number
       FROM student_applications s JOIN agents g ON g.id = s.agent_id
      WHERE g.email LIKE '%@demo.example' AND g.status = 'active' AND s.status = 'coe_issued' AND s.coe_number IS NOT NULL ORDER BY s.created_at`)).rows;
  let k = 0;
  for (const st of students) {
    const ag = agents.find((a) => a.id === st.agent_id);
    if (!ag) continue;
    const idx = k++;
    const start = day(-(46 + idx * 3));
    await pool.query("ALTER TABLE student_applications DISABLE TRIGGER USER");
    try { await pool.query("UPDATE student_applications SET commencement_date = $2, coe_issued_on = $3 WHERE id = $1", [st.id, start, day(-(70 + idx * 3))]); }
    finally { await pool.query("ALTER TABLE student_applications ENABLE TRIGGER USER"); }
    const fee = 5400 + idx * 450;
    const scenario = ["facts_only", "new", "approved", "paid", "rejected", "new", "paid", "approved", "none", "paid", "new", "facts_only"][idx % 12];
    if (scenario === "none") continue; // not confirmed yet: it will show as "not ready to claim"
    try {
      await commission.setFacts(accounts, st.id, { attendance_confirmed: true, tuition_received: fee, tuition_received_on: day(-(40 + idx * 3)) }, {});
      if (scenario === "facts_only") continue;
      const inv = await commission.submit(asUser(ag), { application_id: st.id, invoice_number: `DEMO-INV-${1000 + idx}`, invoice_date: day(-(14 - Math.min(idx, 12))), tuition_claimed: fee }, {});
      done.invoices++;
      if (scenario === "new") continue;
      if (scenario === "rejected") { await commission.reject(accounts, inv.id, "The invoice number does not match the student's CoE. Please send it again.", {}); continue; }
      await commission.approve(accounts, inv.id, {}, {});
      if (scenario === "approved") continue;
      await commission.pay(accounts, inv.id, { paid_on: day(-3 - idx), amount: inv.total_amount, reference: `EFT-DEMO-${200 + idx}` }, {});
      if (scenario === "paid" && idx === 3) { // a refund after payment: the clawback is flagged for Accounts
        await commission.setFacts(accounts, st.id, { refunded_amount: Math.round(fee / 3), refunded_on: day(-2) }, {});
        done.clawbacks++;
      }
    } catch (e) { console.log(`  commission sample ${idx} (${scenario}): ${e.message}`); }
  }

  // ---- portfolio students (the nightly Axcelerate data, here loaded the way staff load a CSV) ----
  if (coe) {
    for (const a of agents.slice(0, 4)) await pool.query("UPDATE agents SET axcelerate_agent_id = $2 WHERE id = $1", [a.id, `DEMO-AX-${a.id.slice(0, 6)}`]);
    const L = ["student_id,agent_id,first_name,last_name,course,campus,coe_number,coe_start,coe_end,status,attendance"];
    const courses = ["BSB50420 Diploma of Leadership and Management", "ICT50220 Diploma of Information Technology", "SIT50422 Diploma of Hospitality Management", "CHC52025 Diploma of Community Services"];
    const first = ["Anh", "Bao", "Chen", "Dev", "Eka", "Farah", "Gita", "Hana", "Ivan", "Jia", "Kiran", "Lena"], last = ["Pham", "Gurung", "Wong", "Mehta", "Putri", "Khan", "Rai", "Sato", "Ito", "Li", "Das", "Nair"];
    let n = 0;
    for (const a of agents.slice(0, 4)) {
      for (let j = 0; j < 8; j++, n++) {
        const status = j === 7 ? "Cancelled" : j === 6 ? "Completed" : "Current";
        const att = status === "Cancelled" ? 35 : [96, 88, 91, 74, 82, 99][j % 6];
        L.push(`DEMO-S${1000 + n},DEMO-AX-${a.id.slice(0, 6)},${first[(n + j) % 12]},${last[(n * 5 + j) % 12]},${courses[n % 4]},${n % 2 ? "Melbourne" : "Launceston"},E${2000000 + n * 31},${day(-(20 + j * 25))},${day(380 - j * 25)},${status},${att}`);
      }
    }
    const res = await portfolio.importCsv({ id: coe.id, role: coe.role }, L.join("\n"), {}).catch((e) => { console.log("  portfolio skipped:", e.message); return null; });
    if (res) done.portfolio = res.inserted;
  }

  // ---- in-portal notifications (the bell) for each agent login ----
  for (const a of agents.slice(0, 8)) {
    await notifications.notify(a.uid, { title: "Welcome to the AFC portal", body: "Your agreement is active. You can now send student applications.", link: "/agent/applications", kind: "info" }).catch(() => null);
    await notifications.notify(a.uid, { title: "Commission rates updated", body: "Your commission rates are on the Commission page.", link: "/agent/commission", kind: "info" }).catch(() => null);
  }
  return done;
}

module.exports = { seed };
