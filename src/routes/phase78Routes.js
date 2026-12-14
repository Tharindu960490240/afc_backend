// Phases 6, 7 and 8 of AFC's requirements: student portfolio, commission and bonus, monitoring enquiries and termination.
const express = require("express");
const ctrl = require("../controllers/phase78Controller");
const validate = require("../middlewares/validate");
const limits = require("../middlewares/rateLimit");
const { authenticate, requireRole } = require("../middlewares/authenticate");
const v = require("../validators/phase78");
const { STAFF_ROLES } = require("../const");

const agent = requireRole("agent");
const staff = requireRole(...STAFF_ROLES);

// ---------------- commission
const commission = express.Router();
commission.use(authenticate);
commission.get("/mine/eligible", agent, ctrl.eligible);
commission.get("/mine", agent, ctrl.mine);
commission.post("/mine", agent, limits.sensitive, validate(v.submitInvoice), ctrl.submitInvoice);
commission.get("/mine/:id", agent, validate(v.idParam, "params"), ctrl.mineOne);
commission.get("/staff", staff, validate(v.staffQuery, "query"), ctrl.staffList);
commission.get("/staff/settings", staff, ctrl.getCommissionSettings);
commission.put("/staff/settings", requireRole("admin"), validate(v.commissionSettings), ctrl.putCommissionSettings);
commission.get("/staff/rates", staff, ctrl.ratesOverview);
commission.get("/staff/rates/:agentId", staff, validate(v.agentParam, "params"), ctrl.ratesList);
commission.post("/staff/rates/:agentId", staff, validate(v.agentParam, "params"), validate(v.rateBody), ctrl.ratesAdd);
commission.post("/staff/rates/:agentId/:rateId/cancel", staff, validate(v.rateParam, "params"), validate(v.rateCancel), ctrl.ratesCancel);
commission.get("/staff/clawbacks", staff, validate(v.clawQuery, "query"), ctrl.clawbacks);
commission.post("/staff/clawbacks/:id/demand", staff, validate(v.idParam, "params"), validate(v.demandBody), ctrl.clawAct("demand"));
commission.post("/staff/clawbacks/:id/repaid", staff, validate(v.idParam, "params"), validate(v.repaidBody), ctrl.clawAct("repaid"));
commission.post("/staff/clawbacks/:id/waive", staff, validate(v.idParam, "params"), validate(v.waiveBody), ctrl.clawAct("waive"));
commission.get("/staff/applications/:id/facts", staff, validate(v.idParam, "params"), ctrl.getFacts);
commission.put("/staff/applications/:id/facts", staff, validate(v.idParam, "params"), validate(v.factsBody), ctrl.setFacts);
commission.get("/staff/:id", staff, validate(v.idParam, "params"), ctrl.staffGet);
commission.post("/staff/:id/approve", staff, validate(v.idParam, "params"), validate(v.approveBody), ctrl.approve);
commission.post("/staff/:id/reject", staff, validate(v.idParam, "params"), validate(v.rejectBody), ctrl.reject);
commission.post("/staff/:id/pay", staff, validate(v.idParam, "params"), validate(v.payBody), ctrl.pay);

// ---------------- bonus (read: all staff; write: Authorised Staff only, checked in the service)
const bonus = express.Router();
bonus.use(authenticate, staff);
bonus.get("/", ctrl.bonusOverview);
bonus.get("/:agentId", validate(v.agentParam, "params"), ctrl.bonusGet);
bonus.put("/:agentId", validate(v.agentParam, "params"), validate(v.bonusBody), ctrl.bonusSet);
bonus.get("/:agentId/audit", validate(v.agentParam, "params"), ctrl.bonusHistory);

// ---------------- student portfolio
const portfolio = express.Router();
portfolio.use(authenticate);
portfolio.get("/mine", agent, validate(v.portfolioQuery, "query"), ctrl.portfolioMine);
portfolio.get("/mine/:id", agent, validate(v.idParam, "params"), ctrl.portfolioOne);
portfolio.post("/import", staff, limits.sensitive, validate(v.importBody), ctrl.portfolioImport);
portfolio.get("/sync-log", staff, ctrl.portfolioLog);
portfolio.put("/staff/agents/:agentId/axcelerate-id", staff, validate(v.agentParam, "params"), validate(v.axRef), ctrl.portfolioSetRef);
portfolio.get("/staff/agents/:agentId", staff, validate(v.agentParam, "params"), ctrl.portfolioAsAgent);

// ---------------- monitoring enquiry and termination
const lifecycle = express.Router();
lifecycle.use(authenticate);
lifecycle.get("/enquiries/mine", agent, ctrl.enquiryMine);
lifecycle.post("/enquiries/mine/:id/answer", agent, validate(v.idParam, "params"), validate(v.enquiryAnswer), ctrl.enquiryAnswer);
lifecycle.get("/agents/:agentId/enquiries", staff, validate(v.agentParam, "params"), ctrl.enquiryStaff);
lifecycle.post("/agents/:agentId/enquiries", staff, validate(v.agentParam, "params"), validate(v.enquiryBody), ctrl.enquirySend);
lifecycle.get("/agents/:agentId/terminations", staff, validate(v.agentParam, "params"), ctrl.terminationsFor);
lifecycle.post("/agents/:agentId/terminations", staff, limits.sensitive, validate(v.agentParam, "params"), validate(v.noticeBody), ctrl.noticeGive);
lifecycle.get("/terminations", staff, ctrl.terminationList);
lifecycle.get("/terminations/config", staff, ctrl.terminationConfig);
lifecycle.put("/terminations/config", requireRole("admin"), validate(v.terminationSettings), ctrl.saveTermination);
lifecycle.put("/enquiries/config", requireRole("admin"), validate(v.enquirySettings), ctrl.saveEnquiry);
lifecycle.post("/terminations/:id/approve", staff, limits.sensitive, validate(v.idParam, "params"), ctrl.terminationApprove);
lifecycle.post("/terminations/:id/withdraw", staff, validate(v.idParam, "params"), validate(v.withdrawBody), ctrl.terminationWithdraw);

module.exports = { commission, bonus, portfolio, lifecycle };
