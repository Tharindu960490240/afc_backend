const router = require("express").Router();
const ctrl = require("../controllers/authController");
const validate = require("../middlewares/validate");
const limits = require("../middlewares/rateLimit");
const { authenticate } = require("../middlewares/authenticate");
const s = require("../validators/schemas");

// public
router.post("/login", limits.login, validate(s.login), ctrl.login);
router.get("/config", ctrl.authConfig);
// second step of sign-in (Phase 6)
router.post("/mfa/verify", limits.login, validate(s.mfaVerify), ctrl.verifyMfa);
router.post("/mfa/setup/start", limits.login, validate(s.mfaSetupStart), ctrl.mfaSetupStart);
router.post("/mfa/setup/finish", limits.login, validate(s.mfaSetupFinish), ctrl.mfaSetupFinish);
// Microsoft 365 sign-in (off until AFC's Microsoft administrator has registered the app)
router.get("/microsoft/start", limits.login, ctrl.microsoftStart);
router.post("/microsoft/callback", limits.login, validate(s.microsoftCallback), ctrl.microsoftCallback);
router.post("/forgot-password", limits.forgotPassword, validate(s.forgotPassword), ctrl.forgotPassword);
router.post("/reset-password/validate", limits.tokenLookup, validate(s.resetPassword.pick({ token: true })), ctrl.validateResetToken);
router.post("/reset-password", limits.sensitive, validate(s.resetPassword), ctrl.resetPassword);

// agents registering from the college website
router.post("/register-agent", limits.register, validate(s.registerAgent), ctrl.registerAgent);
router.post("/verify-agent", limits.tokenLookup, validate(s.verifyAgent), ctrl.verifyAgent);

// signed-in
router.get("/me", authenticate, ctrl.me);
router.get("/me/profile", authenticate, ctrl.myProfile);
router.get("/me/mfa", authenticate, ctrl.myMfa);
router.post("/me/mfa/start", authenticate, limits.sensitive, ctrl.myMfaStart);
router.post("/me/mfa/confirm", authenticate, limits.sensitive, validate(s.mfaCode), ctrl.myMfaConfirm);
router.post("/me/mfa/disable", authenticate, limits.sensitive, validate(s.mfaDisable), ctrl.myMfaDisable);
router.post("/me/mfa/recovery", authenticate, limits.sensitive, validate(s.mfaCodeOrRecovery), ctrl.myMfaRecovery);
router.put("/me", authenticate, validate(s.updateProfile), ctrl.updateMe);
router.put("/me/password", authenticate, limits.sensitive, validate(s.changePassword), ctrl.changePassword);

module.exports = router;
