// What the administrator sees on the Security screen, and the two switches (two-step sign-in required for staff,
// Microsoft sign-in). Everything is audited with before and after values.
const env = require("../config/env");
const { query } = require("../config/db");
const AppError = require("../utils/AppError");
const audit = require("../repositories/auditRepo");
const settings = require("./settingsService");
const virusScan = require("./virusScan");
const mfa = require("./mfaService");
const microsoft = require("./microsoftAuth");
const digest = require("./digestService");

async function overview(actor) {
  await settings.ensureFresh();
  const staff = (await query(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE mfa_enabled_at IS NOT NULL)::int AS with_mfa
                                FROM users WHERE status = 'active' AND role NOT IN ('agent','student','teacher')`)).rows[0];
  const blocked = (await query(`SELECT COUNT(*)::int AS n FROM audit_logs WHERE action = 'upload.blocked' AND created_at > now() - interval '30 days'`)).rows[0].n;
  const files = (await query(`SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE scan_status = 'clean')::int AS checked, COUNT(*) FILTER (WHERE scan_status = 'generated')::int AS made_here, COUNT(*) FILTER (WHERE scan_status IS NULL)::int AS before_phase6 FROM coms_files`)).rows[0];
  return {
    virus: { ...(await virusScan.status()), blocked_30_days: blocked, files },
    mfa: { policy: mfa.policy().mfa_required, staff_total: staff.total, staff_with_mfa: staff.with_mfa, you_enabled: mfa.enabledFor(actor) },
    microsoft: {
      configured: microsoft.configured(), enabled: microsoft.enabled(), switched_on: mfa.policy().microsoft_login,
      redirect_uri: microsoft.redirectUri(),
      // what AFC's Microsoft 365 administrator needs to do (Entra admin centre)
      steps: [
        "Sign in to the Microsoft Entra admin centre (entra.microsoft.com) as an administrator.",
        "Go to Identity > Applications > App registrations > New registration. Name it \"AFC Portal\". Supported account types: this organisation only (single tenant).",
        `Add a Web redirect URI exactly: ${microsoft.redirectUri()}`,
        "Under Certificates & secrets, create a client secret and copy its VALUE.",
        "Copy the Application (client) ID and the Directory (tenant) ID from the Overview page.",
        "Send those three values to the portal developer, who sets MS_TENANT_ID, MS_CLIENT_ID and MS_CLIENT_SECRET on the server. Then turn the switch on here.",
        "Optional: under Enterprise applications > AFC Portal > Properties, set Assignment required to Yes and add only the staff who should use the portal.",
      ],
    },
    digest: digest.getSettings(),
  };
}

async function setPolicy(actor, body, ctx) {
  const current = mfa.policy();
  const next = { ...current, ...body };
  if (body.microsoft_login === true && !microsoft.configured()) {
    throw new AppError(400, "Microsoft sign-in cannot be turned on yet. The Microsoft 365 values have not been set on the server (see the steps on this page).");
  }
  if (body.mfa_required === true && !mfa.enabledFor(actor)) {
    throw new AppError(400, "Turn on two-step sign-in for your own account first (My profile), so you are not locked out when this is switched on.");
  }
  await settings.save("security", next, actor.id);
  await audit.log({ actorId: actor.id, action: "security.policy_changed", entityType: "settings", entityId: "security", before: current, after: next, ...ctx });
  return { mfa_required: next.mfa_required, microsoft_login: next.microsoft_login };
}

module.exports = { overview, setPolicy };
