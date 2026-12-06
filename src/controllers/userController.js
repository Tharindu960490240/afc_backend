const asyncHandler = require("../utils/asyncHandler");
const { clientInfo } = require("../utils/request");
const userService = require("../services/userService");

const list = asyncHandler(async (req, res) => {
  const r = await userService.list(req.query);
  res.json({ success: true, data: r.rows, pagination: { total: r.total, page: r.page, limit: r.limit } });
});

const setStatus = asyncHandler(async (req, res) => {
  const user = await userService.setStatus(req.user, req.params.id, req.body.status, clientInfo(req));
  res.json({ success: true, data: user });
});

const setAuthorised = asyncHandler(async (req, res) => {
  const user = await userService.setAuthorised(req.user, req.params.id, req.body.authorised, clientInfo(req));
  res.json({ success: true, data: user });
});

const resetMfa = asyncHandler(async (req, res) => {
  await require("../services/mfaService").adminReset(req.user, req.params.id, clientInfo(req));
  res.json({ success: true, message: "Two-step sign-in was cleared. The person sets it up again at their next sign-in." });
});

module.exports = { list, setStatus, setAuthorised, resetMfa };
