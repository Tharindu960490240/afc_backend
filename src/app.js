const express = require("express");
const helmet = require("helmet");
const cors = require("cors");
const env = require("./config/env");
const limits = require("./middlewares/rateLimit");
const { notFound, errorHandler } = require("./middlewares/errorHandler");

const app = express();
app.disable("x-powered-by");
if (env.trustProxy) app.set("trust proxy", env.trustProxy);

app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
// Public, read-only list of agents for AFC's website: open to any website, GET only, no cookies or sign-in.
const publicOrigin = env.publicApiOrigins.includes("*") ? "*" : (origin, cb) => cb(null, !origin || env.publicApiOrigins.includes(origin) || env.corsOrigins.includes(origin));
app.use("/api/public", cors({ origin: publicOrigin, methods: ["GET", "OPTIONS"], maxAge: 600 }), require("./routes/publicRoutes"));
app.use(
  cors({
    origin(origin, cb) {
      // no Origin header = curl / server-to-server; browsers always send one
      if (!origin || env.corsOrigins.includes(origin)) return cb(null, true);
      cb(new Error("Not allowed by CORS"));
    },
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
);
app.use("/api", limits.global);
// Signatures drawn on screen travel as a small PNG, so agreements get a larger (still tight) limit.
app.use("/api/agreements", express.json({ limit: "300kb" }));
app.use("/api/portfolio", express.json({ limit: "3mb" })); // CSV exports from Axcelerate
// evidence files travel as base64 (about 1.4x their size); see utils/upload.js
app.use("/api/agent-application", express.json({ limit: `${Math.ceil(env.evidenceMaxMb * 1.4) + 1}mb` }));
app.use("/api/coms", express.json({ limit: `${Math.ceil(env.evidenceMaxMb * 1.4) + 1}mb` }));
app.use("/api/settings", express.json({ limit: "400kb" }));
app.use(express.json({ limit: "100kb" }));
// settings are read from a short-lived cache; make sure it is loaded before any route runs
app.use("/api", (req, res, next) => require("./services/settingsService").ensureFresh().then(() => next(), next));
app.use("/api", require("./routes"));
app.get("/", (req, res) => res.send("AFC API is running"));

app.use(notFound);
app.use(errorHandler);

module.exports = app;
