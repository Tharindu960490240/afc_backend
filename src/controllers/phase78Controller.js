const asyncHandler = require("../utils/asyncHandler");
const { clientInfo } = require("../utils/request");
const AppError = require("../utils/AppError");
const commission = require("../services/commissionService");
const bonus = require("../services/bonusService");
const portfolio = require("../services/portfolioService");
const life = require("../services/lifecycleService");
const settings = require("../services/settingsService");
const audit = require("../repositories/auditRepo");
const { ROLES } = require("../const");

const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });
const h = (fn, status) => asyncHandler(async (req, res) => ok(res, await fn(req), status));

// ---- commission (agent)
const eligible = h((req) => commission.eligible(req.user));
const submitInvoice = h((req) => commission.submit(req.user, req.body, clientInfo(req)), 201);
const mine = h((req) => commission.listMine(req.user));
const mineOne = h((req) => commission.getMine(req.user, req.params.id));

// ---- commission (staff)
const staffList = h((req) => commission.staffList(req.user, req.query));
const staffGet = h((req) => commission.staffGet(req.user, req.params.id));
const approve = h((req) => commission.approve(req.user, req.params.id, req.body, clientInfo(req)));
const reject = h((req) => commission.reject(req.user, req.params.id, req.body.reason, clientInfo(req)));
const pay = h((req) => commission.pay(req.user, req.params.id, req.body, clientInfo(req)));
const getFacts = h((req) => commission.getFacts(req.user, req.params.id));
const setFacts = h((req) => commission.setFacts(req.user, req.params.id, req.body, clientInfo(req)));
const clawbacks = h((req) => commission.clawbackList(req.user, req.query));
const clawAct = (action) => h((req) => commission.clawbackAction(req.user, req.params.id, action, req.body, clientInfo(req)));
const getCommissionSettings = h((req) => commission.getSettings(req.user));
const putCommissionSettings = h((req) => commission.saveSettings(req.user, req.body, clientInfo(req)));

// ---- commission rates per agent
const ratesOverview = h((req) => commission.rates.overview(req.user, commission.cfg()));
const ratesList = h((req) => commission.rates.list(req.user, req.params.agentId));
const ratesAdd = h((req) => commission.rates.add(req.user, req.params.agentId, req.body, clientInfo(req)), 201);
const ratesCancel = h((req) => commission.rates.cancel(req.user, req.params.agentId, req.params.rateId, req.body.reason, clientInfo(req)));

// ---- bonus
const bonusOverview = h((req) => bonus.overview(req.user));
const bonusGet = h((req) => bonus.get(req.user, req.params.agentId));
const bonusSet = h((req) => bonus.set(req.user, req.params.agentId, req.body, clientInfo(req)));
const bonusHistory = h((req) => bonus.history(req.user, req.params.agentId));

// ---- portfolio
const portfolioMine = h((req) => portfolio.listMine(req.user, req.query));
const portfolioOne = h((req) => portfolio.summaryMine(req.user, req.params.id));
const portfolioImport = h((req) => portfolio.importCsv(req.user, req.body.csv, clientInfo(req)));
const portfolioLog = h((req) => portfolio.syncLog(req.user));
const portfolioSetRef = h((req) => portfolio.setAgentRef(req.user, req.params.agentId, req.body.axcelerate_agent_id, clientInfo(req)));
const portfolioAsAgent = h((req) => portfolio.asAgent(req.user, req.params.agentId));

// ---- lifecycle
const enquirySend = h((req) => life.sendEnquiry(req.user, req.params.agentId, req.body, clientInfo(req)), 201);
const enquiryStaff = h((req) => life.enquiriesFor(req.user, req.params.agentId));
const enquiryMine = h((req) => life.enquiriesMine(req.user));
const enquiryAnswer = h((req) => life.answerEnquiry(req.user, req.params.id, req.body.answers, clientInfo(req)));
const noticeGive = h((req) => life.giveNotice(req.user, req.params.agentId, req.body, clientInfo(req)), 201);
const terminationsFor = h((req) => life.terminationsFor(req.user, req.params.agentId));
const terminationList = h((req) => life.terminationList(req.user));
const terminationApprove = h((req) => life.approveImmediate(req.user, req.params.id, clientInfo(req)));
const terminationWithdraw = h((req) => life.withdraw(req.user, req.params.id, req.body.reason, clientInfo(req)));
const terminationConfig = h((req) => ({ ...life.settingsView(), enquiry: settings.value("monitoring_enquiry", {}) }));

// settings for the two admin-editable texts
const saveSetting = (key) => h(async (req) => {
  if (req.user.role !== ROLES.ADMIN) throw new AppError(403, "Only an administrator can change this.");
  const before = settings.value(key, {}) || {};
  const next = { ...before, ...req.body };
  await settings.save(key, next, req.user.id);
  await audit.log({ actorId: req.user.id, action: `${key}.settings_changed`, entityType: "settings", entityId: key, before, after: next, ...clientInfo(req) });
  return next;
});

module.exports = {
  eligible, submitInvoice, mine, mineOne, staffList, staffGet, approve, reject, pay, getFacts, setFacts, clawbacks, clawAct, getCommissionSettings, putCommissionSettings,
  ratesOverview, ratesList, ratesAdd, ratesCancel, bonusOverview, bonusGet, bonusSet, bonusHistory,
  portfolioMine, portfolioOne, portfolioImport, portfolioLog, portfolioAsAgent, portfolioSetRef,
  enquirySend, enquiryStaff, enquiryMine, enquiryAnswer, noticeGive, terminationsFor, terminationList, terminationApprove, terminationWithdraw, terminationConfig,
  saveTermination: saveSetting("termination"), saveEnquiry: saveSetting("monitoring_enquiry"),
};
