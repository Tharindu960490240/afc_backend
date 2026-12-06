// Phase 6: reports, weekly digest and security settings. Administrator only.
const router = require("express").Router();
const ctrl = require("../controllers/reportController");
const validate = require("../middlewares/validate");
const limits = require("../middlewares/rateLimit");
const { authenticate, requireRole } = require("../middlewares/authenticate");
const s = require("../validators/schemas");

router.use(authenticate, requireRole("admin"));
router.get("/compliance", validate(s.reportRange, "query"), ctrl.compliance);
router.get("/pipeline", validate(s.reportRange, "query"), ctrl.pipeline);
router.get("/renewals", validate(s.reportRange, "query"), ctrl.renewals);
router.get("/digest", ctrl.digestPreview);
router.post("/digest/send", limits.sensitive, ctrl.digestSend);
router.put("/digest", validate(s.digestSettings), ctrl.digestSettings);
router.get("/security", ctrl.securityOverview);
router.put("/security", limits.sensitive, validate(s.securityPolicy), ctrl.securityPolicy);

module.exports = router;
