// ===============================================================
// Weekly digest (Phase 6): one email each Monday morning to every active administrator, with what needs
// attention this week. Runs from node-cron (Monday 7:00 Melbourne), or GET /api/jobs/weekly on serverless hosting.
// The administrator can switch it off, preview it and send it now from the Compliance page.
// ===============================================================
const cron = require("node-cron");
const env = require("../config/env");
const { query } = require("../config/db");
const settings = require("./settingsService");
const report = require("./reportService");
const email = require("./emailService");
const audit = require("../repositories/auditRepo");
const calendar = require("./calendarService");

const isEnabled = () => settings.value("digest", { enabled: true }).enabled !== false;
const lastSentOn = () => (settings.value("digest_state", {}) || {}).last_sent_on || null;

async function weekFigures() {
  const q = async (sql) => (await query(sql)).rows[0];
  return {
    agents_applied: (await q(`SELECT COUNT(*)::int AS n FROM agents WHERE deleted_at IS NULL AND application_received_at > now() - interval '7 days'`)).n,
    agents_approved: (await q(`SELECT COUNT(*)::int AS n FROM agent_due_diligence WHERE decision = 'approved' AND decided_at > now() - interval '7 days'`)).n,
    agents_activated: (await q(`SELECT COUNT(*)::int AS n FROM agent_status_history WHERE to_status = 'active' AND changed_at > now() - interval '7 days'`)).n,
    students_submitted: (await q(`SELECT COUNT(*)::int AS n FROM student_applications WHERE deleted_at IS NULL AND submitted_at > now() - interval '7 days'`)).n,
    students_decided: (await q(`SELECT COUNT(*)::int AS n FROM student_applications WHERE deleted_at IS NULL AND decided_at > now() - interval '7 days'`)).n,
    students_waiting: (await q(`SELECT COUNT(*)::int AS n FROM student_applications WHERE deleted_at IS NULL AND status IN ('received','under_review','info_requested')`)).n,
    blocked_uploads: (await q(`SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'upload.blocked' AND created_at > now() - interval '7 days'`)).n,
  };
}

// The text of the email (also shown as the preview on the Compliance page)
async function build() {
  await settings.ensureFresh();
  const [c, ren, w] = [await report.compliance(), await report.renewals(), await weekFigures()];
  const needs = c.checks.filter((k) => k.count > 0 && ["red", "amber"].includes(k.severity));
  const paragraphs = [];
  paragraphs.push(needs.length
    ? `**${c.red}** area${c.red === 1 ? "" : "s"} need${c.red === 1 ? "s" : ""} action now (overdue) and **${c.amber}** need${c.amber === 1 ? "s" : ""} attention soon.`
    : "Nothing is overdue and nothing needs attention this week.");
  for (const k of needs) {
    const names = k.items.slice(0, 4).map((i) => i.name).join(", ");
    paragraphs.push(`**${k.count}** ${k.label.charAt(0).toLowerCase()}${k.label.slice(1)}${names ? `: ${names}${k.count > 4 ? ` and ${k.count - 4} more` : ""}` : ""}.`);
  }
  const soon = ren.rows.filter((r) => r.days_left >= 0 && r.days_left <= 60);
  if (soon.length) paragraphs.push(`**Renewals:** ${soon.length} agreement${soon.length === 1 ? "" : "s"} end in the next 60 days (${soon.slice(0, 4).map((r) => `${r.legal_name} ${r.expires_on}`).join(", ")}${soon.length > 4 ? ", ..." : ""}).`);
  paragraphs.push(`**Last 7 days:** ${w.agents_applied} agent application${w.agents_applied === 1 ? "" : "s"}, ${w.agents_approved} approved, ${w.agents_activated} made active; ${w.students_submitted} student application${w.students_submitted === 1 ? "" : "s"} received and ${w.students_decided} decided. ${w.students_waiting} student application${w.students_waiting === 1 ? " is" : "s are"} waiting for a decision.`);
  if (w.blocked_uploads) paragraphs.push(`**Security:** ${w.blocked_uploads} upload${w.blocked_uploads === 1 ? " was" : "s were"} blocked by the virus check this week.`);
  const subject = c.red ? `Weekly digest: ${c.red} overdue, ${c.amber} to watch` : needs.length ? `Weekly digest: ${c.amber} to watch` : "Weekly digest: all clear";
  return { subject, preheader: paragraphs[0].replace(/\*\*/g, ""), paragraphs, red: c.red, amber: c.amber };
}

const recipients = async () => (await query(`SELECT id, first_name, email FROM users WHERE status = 'active' AND role = 'admin' ORDER BY id`)).rows;

// force = the administrator pressed "Send now" (ignores the on/off switch and the once-a-day guard)
async function send({ force = false, actor = null } = {}) {
  await settings.ensureFresh();
  const today = calendar.localDate();
  if (!force) {
    if (!isEnabled()) return { sent: 0, skipped: "switched off" };
    if (lastSentOn() === today) return { sent: 0, skipped: "already sent today" };
  }
  const d = await build();
  const to = await recipients();
  for (const u of to) email.sendWeeklyDigest({ to: u.email, firstName: u.first_name, subject: d.subject, preheader: d.preheader, paragraphs: d.paragraphs, link: `${env.frontendUrl}/admin/reports` });
  await settings.save("digest_state", { last_sent_on: today }, actor?.id);
  await audit.log({ actorId: actor?.id || null, action: "digest.sent", metadata: { recipients: to.length, manual: force, red: d.red, amber: d.amber } });
  return { sent: to.length, subject: d.subject };
}

const getSettings = () => ({ enabled: isEnabled(), last_sent_on: lastSentOn() });
async function setEnabled(enabled, actor, ctx) {
  const before = getSettings();
  await settings.save("digest", { enabled: !!enabled }, actor.id);
  await audit.log({ actorId: actor.id, action: "digest.settings_changed", before: { enabled: before.enabled }, after: { enabled: !!enabled }, ...ctx });
  return getSettings();
}

const start = () => {
  if (!env.digestCronEnabled) return null;
  return cron.schedule("0 7 * * 1", () => send().catch((e) => console.error("Weekly digest failed:", e.message)), { timezone: env.timezone });
};

module.exports = { build, send, getSettings, setEnabled, start, recipients };
