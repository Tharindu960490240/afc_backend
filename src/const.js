const ROLES = Object.freeze({
  ADMIN: "admin",
  AGENT: "agent",
  TEACHER: "teacher",
  STUDENT: "student",
  // COMS (Marketing & Sales block) staff groups
  CEO: "ceo",
  DIRECTOR: "director", // Strategy & Growth Director
  MARKETING: "marketing_officer", // Sales & Marketing Officer
  ADMISSIONS: "admissions",
  COE_ADMIN: "coe_admin", // Administration Manager / CoE Administrator
  ACCOUNTS: "accounts",
  COMPLIANCE: "compliance",
});
const ROLE_LIST = Object.values(ROLES);

// everyone who works for the college inside COMS (admin is the system administrator and can do everything)
const STAFF_ROLES = Object.freeze([
  ROLES.ADMIN, ROLES.CEO, ROLES.DIRECTOR, ROLES.MARKETING, ROLES.ADMISSIONS, ROLES.COE_ADMIN, ROLES.ACCOUNTS, ROLES.COMPLIANCE,
]);

// who may invite whom
const INVITE_PERMISSIONS = Object.freeze({
  [ROLES.ADMIN]: ROLE_LIST,
  [ROLES.DIRECTOR]: [ROLES.AGENT],
  [ROLES.MARKETING]: [ROLES.AGENT],
  [ROLES.AGENT]: [ROLES.STUDENT],
});

// ---------- COMS agent register ----------
const AGENT_STATUS = Object.freeze([
  "prospect", "applied", "due_diligence", "approved", "onboarding", "active",
  "under_review", "suspended", "expired", "terminated", "rejected",
]);
const AGENT_TIERS = Object.freeze(["strategic", "growth", "standard", "dormant"]);
const RISK_RATINGS = Object.freeze(["low", "medium", "high"]);
const PERSON_ROLES = Object.freeze(["director", "staff", "sub_agent"]);

// Who may do what with the agent register (NF-03)
// Online induction (Phase 3)
const INDUCTION_PERMS = Object.freeze({
  manageModules: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.COMPLIANCE, ROLES.MARKETING],
  publishPolicy: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO, ROLES.COMPLIANCE],
  manageMaterials: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO, ROLES.MARKETING], // upload and view (Marketing implements)
  approveMaterials: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO], // approve or retire: AFC management only, not the person who uploads
});
// Phase 4: agent CRM. Logging a communication is open to all staff (it is a mandatory duty); the rest is limited by role.
const CRM_PERMS = Object.freeze({
  logComms: STAFF_ROLES,
  editComms: [ROLES.ADMIN, ROLES.DIRECTOR],
  training: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO, ROLES.MARKETING, ROLES.COMPLIANCE],
  monitoring: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO, ROLES.MARKETING, ROLES.COMPLIANCE], // monitoring form, corrective notices
  draftBroadcast: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO, ROLES.MARKETING],
  approveBroadcast: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO], // approving sends it to every active agent
});
const COMM_TYPES = Object.freeze({ email: "Email", phone: "Phone call", meeting: "Meeting", note: "Note", broadcast: "Update broadcast", corrective_action: "Corrective action", other: "Other" });
const MATERIAL_CATEGORIES = Object.freeze({ brochure: "Brochure", fees: "Fees", policy: "Policy", course_guide: "Course guide", other: "Other" });

const AGENT_PERMS = Object.freeze({
  read: STAFF_ROLES,
  create: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.MARKETING],
  edit: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.MARKETING],
  portfolio: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO], // account manager, tier, risk, cadence
  remove: [ROLES.ADMIN, ROLES.DIRECTOR],
  restore: [ROLES.ADMIN],
  recordPrisms: [ROLES.ADMIN, ROLES.COE_ADMIN],
  recordInduction: [ROLES.ADMIN, ROLES.MARKETING, ROLES.DIRECTOR],
  // Part 2
  dueDiligence: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.MARKETING, ROLES.COMPLIANCE], // referee checks, ABN/MARN/PRISMS checks, declarations
  decide: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO],                                // approve or reject (BR-06: never the preparer)
  sendAgreement: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.MARKETING, ROLES.CEO],
});

// The reference verification form. The same questions are used for the emailed form and for phone checks.
// `favourable` is the answer that counts as a good reference; a question without it is for information only.
const REFERENCE_QUESTIONS = Object.freeze([
  { key: "known_for", type: "text", required: true, label: "How long, and in what capacity, have you known this agent?" },
  { key: "worked_with", type: "yesno", required: true, label: "Has your organisation worked with this agent (for example, received student applications from them)?" },
  { key: "honest", type: "yesno", required: true, favourable: true, label: "In your experience, does the agent act honestly and ethically towards students and providers?" },
  { key: "accurate_info", type: "yesno", required: true, favourable: true, label: "Does the agent give students accurate information about courses, fees and visa requirements?" },
  { key: "complaints", type: "yesno", required: true, favourable: false, detail: true, label: "Are you aware of any complaints, concerns or incidents involving this agent?" },
  { key: "recommend", type: "yesno", required: true, favourable: true, label: "Would you recommend this agent to another education provider?" },
  { key: "comments", type: "text", required: false, label: "Anything else we should know?" },
]);

// Regulatory and onboarding tasks (E5). due_basis: business = working days, calendar = calendar days.
const TASK_TYPES = Object.freeze({
  PRISMS_ADD: { category: "regulatory", label: "Add agent to PRISMS", ownerRole: ROLES.COMPLIANCE },
  PRISMS_UPDATE: { category: "regulatory", label: "Update agent in PRISMS", ownerRole: ROLES.COMPLIANCE },
  PRISMS_REMOVE: { category: "regulatory", label: "Remove agent from PRISMS", ownerRole: ROLES.COMPLIANCE },
  ASQANET_START: { category: "regulatory", label: "ASQAnet notice: agreement start", ownerRole: ROLES.CEO },
  ASQANET_END: { category: "regulatory", label: "ASQAnet notice: agreement end", ownerRole: ROLES.CEO },
  WEBSITE_ADD: { category: "regulatory", label: "Add agent to the website list", ownerRole: ROLES.ADMIN },
  WEBSITE_REMOVE: { category: "regulatory", label: "Remove agent from the website list", ownerRole: ROLES.ADMIN },
  S21B_REQUEST: { category: "regulatory", label: "Section 21B request", ownerRole: ROLES.COMPLIANCE },
  INDUCTION: { category: "general", label: "Agent induction and staff training", ownerRole: ROLES.MARKETING },
  MONITORING: { category: "general", label: "6-monthly agent monitoring", ownerRole: ROLES.MARKETING },
  RENEWAL: { category: "general", label: "Agreement renewal review", ownerRole: ROLES.MARKETING },
  COMMISSION_REPORT: { category: "general", label: "Report commission and bonus to Accounts", ownerRole: ROLES.MARKETING },
  GENERAL: { category: "general", label: "Task", ownerRole: null },
});
const TASK_TYPE_LIST = Object.freeze(Object.keys(TASK_TYPES));

// Who may finish a task: its owner, or anyone with the type's role, or these management roles.
const TASK_MANAGERS = Object.freeze([ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO, ROLES.COMPLIANCE]);

// Manual status moves. Approve/reject is a recorded decision (Due diligence tab), Expired is automatic (Part 5).
// "reason" = the person must say why.
const AGENT_TRANSITIONS = Object.freeze({
  prospect: { applied: { roles: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.MARKETING] } },
  applied: { due_diligence: { roles: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.MARKETING] } },
  due_diligence: {},
  approved: {
    suspended: { roles: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO], reason: true },
    terminated: { roles: [ROLES.ADMIN, ROLES.CEO], reason: true },
  },
  onboarding: {
    active: { roles: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.MARKETING] }, // BR-01, BR-02 checked in the service
    suspended: { roles: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO], reason: true },
    terminated: { roles: [ROLES.ADMIN, ROLES.CEO], reason: true },
  },
  active: {
    under_review: { roles: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO], reason: true },
    suspended: { roles: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO], reason: true },
    terminated: { roles: [ROLES.ADMIN, ROLES.CEO], reason: true },
  },
  under_review: {
    active: { roles: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO], reason: true },
    suspended: { roles: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO], reason: true },
    terminated: { roles: [ROLES.ADMIN, ROLES.CEO], reason: true },
  },
  suspended: {
    under_review: { roles: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO], reason: true },
    active: { roles: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO], reason: true },
    terminated: { roles: [ROLES.ADMIN, ROLES.CEO], reason: true },
  },
  expired: {},
  terminated: {},
  rejected: {},
});

// same rule as the React sign-up form
const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]{8,72}$/;

// The agent folder (procedure step 1). 'required' ones must be received and accepted before approval.
const DOC_KINDS = Object.freeze({
  business_registration: { label: "Business registration certificate", required: true, file: "Business registration" },
  agency_profile: { label: "Organisational profile", required: true, file: "Agency profile" },
  mara_certificate: { label: "Certificate of registration with MARA (if available)", required: false, file: "MARA certificate" },
  application_form: { label: "Signed application form", required: false, file: "Application form" },
  other: { label: "Other supporting document", required: false, file: "Supporting document" },
});
const REQUIRED_DOC_KINDS = Object.freeze(Object.keys(DOC_KINDS).filter((k) => DOC_KINDS[k].required));
const DOC_STATUS = Object.freeze(["received", "accepted", "needs_update"]);


// ---- Phase 5: student applications ----
const APP_STATUS = Object.freeze({
  DRAFT: "draft", RECEIVED: "received", UNDER_REVIEW: "under_review", INFO_REQUESTED: "info_requested",
  DECISION_MADE: "decision_made", COE_ISSUED: "coe_issued", WITHDRAWN: "withdrawn",
});
const APP_PERMS = Object.freeze({
  read: STAFF_ROLES,
  assess: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.ADMISSIONS],       // review documents, ask the agent for more, record the decision
  letter: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.ADMISSIONS],       // prepare a Letter of Offer draft
  issueLetter: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO],         // review, sign and issue it
  confirmPayment: [ROLES.ADMIN, ROLES.ACCOUNTS],
  recordCoe: [ROLES.ADMIN, ROLES.COE_ADMIN],                     // PRISMS CoE number and confirmation
  settings: [ROLES.ADMIN],
});

// Phase 7: commission. Who may do what (AFC requirements: staff approve, Accounts pay, only Authorised Staff set bonuses).
const COMMISSION_PERMS = Object.freeze({
  read: STAFF_ROLES,
  approve: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO, ROLES.MARKETING, ROLES.ACCOUNTS],
  override: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO], // a manager must approve an invoice that fails an eligibility check
  pay: [ROLES.ADMIN, ROLES.ACCOUNTS],
  facts: [ROLES.ADMIN, ROLES.ACCOUNTS, ROLES.DIRECTOR],
  clawback: [ROLES.ADMIN, ROLES.ACCOUNTS, ROLES.DIRECTOR, ROLES.CEO],
  settings: [ROLES.ADMIN],
  rates: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO], // per-agent commission rates (Schedule 1 of the agreement)
});
// Phase 8: termination. Immediate termination needs the CEO's final sign-off.
const TERMINATION_PERMS = Object.freeze({
  notice: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO, ROLES.MARKETING],
  immediate: [ROLES.ADMIN, ROLES.CEO],
  enquiry: [ROLES.ADMIN, ROLES.DIRECTOR, ROLES.CEO, ROLES.MARKETING, ROLES.COMPLIANCE],
});
const IMMEDIATE_GROUNDS = Object.freeze({
  misleading_recruitment: "Misleading or deceptive recruitment",
  regulator_cooperation: "Failure to cooperate with regulators",
  regulatory_investigation: "Subject to a regulatory investigation",
  cricos_risk: "Risk to AFC's CRICOS registration",
  integrity_breach: "Breach of integrity obligations",
});

module.exports = {
  COMMISSION_PERMS, TERMINATION_PERMS, IMMEDIATE_GROUNDS,
  APP_STATUS, APP_PERMS,
  ROLES, ROLE_LIST, STAFF_ROLES, INVITE_PERMISSIONS, PASSWORD_REGEX,
  AGENT_STATUS, AGENT_TIERS, RISK_RATINGS, PERSON_ROLES, AGENT_PERMS, INDUCTION_PERMS, MATERIAL_CATEGORIES, CRM_PERMS, COMM_TYPES, AGENT_TRANSITIONS,
  REFERENCE_QUESTIONS, TASK_TYPES, TASK_TYPE_LIST, TASK_MANAGERS, DOC_KINDS, REQUIRED_DOC_KINDS, DOC_STATUS,
};
