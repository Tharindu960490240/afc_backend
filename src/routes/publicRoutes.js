const router = require("express").Router();
const { z } = require("zod");
const repo = require("../repositories/publicAgentRepo");
const validate = require("../middlewares/validate");
const limits = require("../middlewares/rateLimit");
const AppError = require("../utils/AppError");

// Public, read-only, no sign-in. Returns only Active agents that staff have chosen to list on the website.
const csv = (s) => s.split(",").map((x) => x.trim()).filter(Boolean).slice(0, 30);
const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  country: z.string().trim().max(500).optional().transform((v) => (v ? csv(v) : undefined)),
  city: z.string().trim().max(80).optional(),
  marn: z.string().trim().max(20).optional(),
  sort: z.enum(["name", "country"]).default("name"),
  updated_since: z.string().regex(/^\d{4}-\d{2}-\d{2}/, "Use a date like 2026-12-01").optional(),
  page: z.coerce.number().int().min(1).max(10000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
}).strict();

const shape = (r) => ({
  id: r.id,
  name: r.legal_name,
  trading_names: r.trading_names || [],
  country: r.country,
  city: r.city || null,
  website: r.website || null,
  marn: r.marn || null,
  summary: r.summary || null,
  ...(r.show_contact ? { email: r.email, phone: r.phone || null } : {}),
});

const cache = (req, res, next) => { res.set("Cache-Control", "public, max-age=300"); next(); };

router.get("/agents", limits.publicApi, cache, validate(listQuery, "query"), async (req, res, next) => {
  try {
    const { page, limit, sort, ...f } = req.query;
    const { rows, total } = await repo.list(f, { limit, offset: (page - 1) * limit, sort });
    res.json({ success: true, data: rows.map(shape), meta: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } });
  } catch (e) { next(e); }
});

router.get("/agents/filters", limits.publicApi, cache, async (req, res, next) => {
  try { res.json({ success: true, data: await repo.facets() }); } catch (e) { next(e); }
});

router.get("/agents/:id", limits.publicApi, cache, validate(z.object({ id: z.string().uuid() }), "params"), async (req, res, next) => {
  try {
    const r = await repo.find(req.params.id);
    if (!r) throw new AppError(404, "Agent not found.");
    res.json({ success: true, data: shape(r) });
  } catch (e) { next(e); }
});

module.exports = router;
