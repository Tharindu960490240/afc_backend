const express = require("express");
const { authenticate } = require("../middlewares/authenticate");
const notes = require("../services/notificationService");
const router = express.Router();
router.use(authenticate);
const wrap = (fn) => async (req, res, next) => { try { res.json({ success: true, data: await fn(req) }); } catch (e) { next(e); } };
router.get("/", wrap((req) => notes.list(req.user, { limit: req.query.limit })));
router.post("/:id/read", wrap((req) => notes.markRead(req.user, req.params.id)));
module.exports = router;
