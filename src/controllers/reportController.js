const asyncHandler = require("../utils/asyncHandler");
const { clientInfo } = require("../utils/request");
const { sendCsv } = require("../utils/csv");
const report = require("../services/reportService");
const digest = require("../services/digestService");
const security = require("../services/securityService");

const csvOr = (type, fn) => asyncHandler(async (req, res) => {
  if (req.query.format === "csv") return sendCsv(res, `afc-${type}-report`, await report.csv(type, req.query));
  res.json({ success: true, data: await fn(req.query) });
});

const compliance = csvOr("compliance", () => report.compliance());
const pipeline = csvOr("pipeline", (q) => report.pipeline(q));
const renewals = csvOr("renewals", () => report.renewals());

const digestPreview = asyncHandler(async (req, res) => {
  const d = await digest.build();
  res.json({ success: true, data: { ...d, recipients: (await digest.recipients()).map((u) => u.email), settings: digest.getSettings() } });
});
const digestSend = asyncHandler(async (req, res) => res.json({ success: true, data: await digest.send({ force: true, actor: req.user }) }));
const digestSettings = asyncHandler(async (req, res) => res.json({ success: true, data: await digest.setEnabled(req.body.enabled, req.user, clientInfo(req)) }));

const securityOverview = asyncHandler(async (req, res) => res.json({ success: true, data: await security.overview(req.user) }));
const securityPolicy = asyncHandler(async (req, res) => res.json({ success: true, data: await security.setPolicy(req.user, req.body, clientInfo(req)) }));

module.exports = { compliance, pipeline, renewals, digestPreview, digestSend, digestSettings, securityOverview, securityPolicy };
