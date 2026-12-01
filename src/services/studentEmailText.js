// Wording of the emails about student applications. These are the defaults; AFC can replace any of them on the
// Application settings screen. {{name}} fields are filled in when the email is sent. **text** is printed in bold.
// A blank line starts a new paragraph.
const COMMON = ["first_name", "ref", "student_name", "course", "campus", "agent_name", "due_date"];

const DEFAULTS = {
  received_agent: {
    label: "Application received (sent to the agent)",
    vars: [...COMMON, "by_due"],
    title: "Student application received",
    subject: "Application received: {{ref}}",
    body: "We have received the application for **{{student_name}}** (**{{course}}**, {{campus}} campus).\n\nThe reference number is **{{ref}}**. Admissions will assess it{{by_due}}. You can follow its progress in the portal.",
  },
  received_student: {
    label: "Application received (sent to the student)",
    vars: [...COMMON, "by_due"],
    title: "We have received your application",
    subject: "Application received: {{ref}}",
    body: "{{agent_name}} has submitted your application to study **{{course}}** at the {{campus}} campus.\n\nYour reference number is **{{ref}}**. Our admissions team will assess it and contact your agent{{by_due}}.\n\nIf you did not apply to study with the Australian Federation College, please reply to this email.",
  },
  to_staff: {
    label: "New application (sent to Admissions)",
    vars: [...COMMON, "flags", "look_at"],
    title: "New student application",
    subject: "New student application {{ref}}: {{student_name}}",
    body: "**{{agent_name}}** has submitted an application for **{{student_name}}**: {{course}}, {{campus}} campus. Reference **{{ref}}**.\n\nPlease assess it by **{{due_date}}** (5 working days).{{look_at}}",
  },
  info_request: {
    label: "More information needed (sent to the agent)",
    vars: ["first_name", "ref", "student_name", "note", "documents", "documents_line"],
    title: "More information needed",
    subject: "More information needed: {{ref}}",
    body: "AFC needs more information before it can assess the application for **{{student_name}}** (reference **{{ref}}**).\n\n{{note}}{{documents_line}}\n\nPlease update the application and submit it again. AFC will carry on from where it stopped.",
  },
  decision_offer: {
    label: "Decision: offer (sent to the agent)",
    vars: ["first_name", "ref", "student_name"],
    title: "AFC will make an offer",
    subject: "Decision: offer to be issued for {{student_name}}",
    body: "AFC has assessed the application for **{{student_name}}** (reference **{{ref}}**) and will issue a Letter of Offer. You will be told when it is ready to download.",
  },
  decision_not_offered: {
    label: "Decision: not offered (sent to the agent)",
    vars: ["first_name", "ref", "student_name", "reason"],
    title: "Application not offered",
    subject: "Decision on {{ref}}: not offered",
    body: "AFC has assessed the application for **{{student_name}}** (reference **{{ref}}**) and cannot offer a place.\n\n{{reason}}",
  },
  due_alert: {
    label: "Assessment due soon (sent to the Director)",
    vars: ["first_name", "ref", "student_name", "agent_name", "due_date"],
    title: "Student application due soon",
    subject: "Assessment due soon: {{ref}}",
    body: "The application for **{{student_name}}** from **{{agent_name}}** (reference **{{ref}}**) is at day 4 of 5 working days and has not been decided. It is due by **{{due_date}}**.",
  },
  ready_for_coe: {
    label: "Payment confirmed, CoE needed (sent to the CoE Administrator)",
    vars: ["first_name", "ref", "student_name"],
    title: "Ready for a CoE",
    subject: "Payment confirmed, CoE needed: {{ref}}",
    body: "Accounts have confirmed payment for **{{student_name}}** (reference **{{ref}}**). Please issue the Confirmation of Enrolment in PRISMS and record the number.",
  },
  draft_reminder: {
    label: "Draft application reminder (sent to the agent)",
    vars: ["first_name", "ref", "student_name", "days"],
    title: "An application is waiting to be finished",
    subject: "Your draft application for {{student_name}} is not finished",
    body: "You started an application for **{{student_name}}** and have not changed it for **{{days}} days**.\n\nIt is saved, so you can open it and carry on. AFC cannot assess it until you submit it.",
  },
};

const fill = (text, vars) => String(text || "").replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (m, k) => (vars[k] === undefined || vars[k] === null ? "" : String(vars[k])));
const paras = (text) => String(text || "").split(/\n{2,}/).map((x) => x.trim()).filter(Boolean);

// custom is the settings object { key: { title, subject, body } }; blank parts fall back to the default
function pick(key, custom, vars) {
  const d = DEFAULTS[key];
  const c = (custom && custom[key]) || {};
  const part = (n) => (c[n] && String(c[n]).trim() ? c[n] : d[n]);
  return { title: fill(part("title"), vars), subject: fill(part("subject"), vars), paragraphs: paras(fill(part("body"), vars)) };
}

module.exports = { DEFAULTS, pick, fill };
