const { z } = require("zod");
const { IMMEDIATE_GROUNDS } = require("../const");

const uuid = z.string().uuid();
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the format YYYY-MM-DD").refine((s) => { const d = new Date(`${s}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; }, "Not a real date");
const money = z.coerce.number().min(0).max(10000000).transform((n) => Math.round(n * 100) / 100);
const text = (max = 2000) => z.string().trim().max(max);
const idParam = z.object({ id: uuid });
const agentParam = z.object({ agentId: uuid });

// ---------------- commission
const submitInvoice = z.object({
  application_id: uuid,
  invoice_number: z.string().trim().min(1, "Enter the invoice number").max(40),
  invoice_date: ymd,
  tuition_claimed: money,
}).strict();
const staffQuery = z.object({ status: z.enum(["submitted", "approved", "rejected", "paid", "cancelled"]).optional(), search: z.string().trim().max(80).optional() });
const approveBody = z.object({ override_reason: text(1000).optional() }).strict();
const rejectBody = z.object({ reason: text(1000).min(3, "Please give a reason") }).strict();
const payBody = z.object({ paid_on: ymd, amount: money, reference: text(80).optional() }).strict();
const factsBody = z.object({
  attendance_confirmed: z.boolean().optional(),
  tuition_received: money.nullable().optional(),
  tuition_received_on: ymd.nullable().optional(),
  refunded_amount: money.optional(),
  refunded_on: ymd.nullable().optional(),
  location_override: z.enum(["onshore", "offshore"]).nullable().optional(),
}).strict().refine((v) => Object.keys(v).length > 0, "Nothing to change");
const demandBody = z.object({ claw_amount: money.optional(), text: text(4000).optional() }).strict();
const repaidBody = z.object({ repaid_on: ymd, repaid_amount: money }).strict();
const waiveBody = z.object({ reason: text(1000).min(3, "Please give a reason") }).strict();
const clawQuery = z.object({ status: z.enum(["flagged", "demanded", "repaid", "waived"]).optional() });
const commissionSettings = z.object({
  vet_pct: z.coerce.number().min(0).max(100), elicos_pct: z.coerce.number().min(0).max(100), offshore_pct: z.coerce.number().min(0).max(100).nullable().optional(), min_attendance_pct: z.coerce.number().min(0).max(100),
  attendance_weeks: z.coerce.number().int().min(0).max(26), pay_within_days: z.coerce.number().int().min(1).max(365), accounts_alert_day: z.coerce.number().int().min(1).max(365),
  clawback_business_days: z.coerce.number().int().min(1).max(60), transfer_cutoff: ymd, bonus_min_weeks: z.coerce.number().int().min(0).max(520),
  invoice_note: text(1000), clawback_text: text(4000),
}).partial().strict();

// ---------------- commission rates per agent
const rateBody = z.object({
  category: z.enum(["onshore_vet", "elicos", "offshore"]), rate_pct: z.coerce.number().min(0).max(100), effective_from: ymd, effective_to: ymd.nullable().optional(),
  agreement_ref: z.string().trim().max(200).optional().or(z.literal("")), notes: z.string().trim().max(1000).optional().or(z.literal("")),
}).strict();
const rateCancel = z.object({ reason: z.string().trim().min(1, "Please give a reason").max(500) }).strict();
const rateParam = z.object({ agentId: z.string().uuid(), rateId: z.string().uuid() });

// ---------------- bonus
const bonusBody = z.object({
  enabled: z.boolean(), bonus_type: z.enum(["percentage", "flat"]), bonus_value: z.coerce.number().min(0).max(1000000),
  effective_date: ymd.nullable().optional(), expiry_date: ymd.nullable().optional(), notes: text(1000).optional(),
}).strict();

// ---------------- portfolio
const portfolioQuery = z.object({ status: z.enum(["current", "historical"]).optional() });
const axRef = z.object({ axcelerate_agent_id: z.string().trim().max(60).nullable() }).strict();
const importBody = z.object({ csv: z.string().min(10).max(2500000) }).strict();

// ---------------- lifecycle
const enquiryBody = z.object({ questions: z.array(text(500).min(3)).max(15).optional(), due_days: z.coerce.number().int().min(1).max(60).optional() }).strict();
const enquiryAnswer = z.object({ answers: z.array(z.object({ id: z.string().max(10), answer: text(2000) })).min(1).max(15) }).strict();
const noticeBody = z.object({
  kind: z.enum(["standard", "immediate"]), given_by: z.enum(["afc", "agent"]),
  grounds: z.enum(Object.keys(IMMEDIATE_GROUNDS)).optional(), reason: text(1500).min(3, "Please give a reason"),
  notice_given_on: ymd.optional(), letter_text: text(5000).optional(),
}).strict();
const withdrawBody = z.object({ reason: text(1000).min(3, "Please give a reason") }).strict();
const terminationSettings = z.object({ notice_working_days: z.coerce.number().int().min(1).max(60), standard_text: text(5000), immediate_text: text(5000), after_text: text(3000) }).partial().strict();
const enquirySettings = z.object({ due_days: z.coerce.number().int().min(1).max(90), questions: z.array(text(500).min(3)).min(1).max(15) }).partial().strict();

module.exports = {
  idParam, agentParam, submitInvoice, staffQuery, approveBody, rejectBody, payBody, factsBody, demandBody, repaidBody, waiveBody, clawQuery, commissionSettings,
  rateBody, rateCancel, rateParam, bonusBody, portfolioQuery, axRef, importBody, enquiryBody, enquiryAnswer, noticeBody, withdrawBody, terminationSettings, enquirySettings,
};
