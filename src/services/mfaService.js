// ===============================================================
// Two-step sign-in (TOTP, RFC 6238) for staff. Works with Microsoft Authenticator, Google Authenticator,
// Authy, 1Password and any other authenticator app. No extra package is used.
//
// - The secret is stored encrypted (AES-256-GCM) and is only decrypted to check a code.
// - A code can be used once (the last used 30-second step is remembered).
// - 8 recovery codes are made at set-up, stored only as hashes, each usable once.
// - Wrong codes count towards the same lock-out as wrong passwords.
// ===============================================================
const crypto = require("crypto");
const env = require("../config/env");
const AppError = require("../utils/AppError");
const { query } = require("../config/db");
const userRepo = require("../repositories/userRepo");
const audit = require("../repositories/auditRepo");
const settings = require("./settingsService");
const { comparePassword } = require("../utils/password");
const { STAFF_ROLES } = require("../const");

const ISSUER = "Australian Federation College";
const STEP = 30;

// ---------- base32 + TOTP ----------
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32Encode(buf) {
  let bits = 0; let value = 0; let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0; let value = 0; const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
function hotp(secret, counter) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac("sha1", secret).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 1000000).padStart(6, "0");
}
const stepAt = (ms = Date.now()) => Math.floor(ms / 1000 / STEP);
const totpAt = (secretB32, ms = Date.now()) => hotp(base32Decode(secretB32), stepAt(ms));

// Returns the matching step number (so it can be remembered), or null. Allows one step either side for clock drift.
function matchTotp(secretB32, code, ms = Date.now()) {
  const c = String(code || "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(c)) return null;
  const secret = base32Decode(secretB32);
  const now = stepAt(ms);
  for (const s of [now, now - 1, now + 1]) {
    const expected = Buffer.from(hotp(secret, s));
    if (crypto.timingSafeEqual(expected, Buffer.from(c))) return s;
  }
  return null;
}

const newSecret = () => base32Encode(crypto.randomBytes(20));
const otpauthUri = (secret, account) =>
  `otpauth://totp/${encodeURIComponent(`${ISSUER}:${account}`)}?secret=${secret}&issuer=${encodeURIComponent(ISSUER)}&algorithm=SHA1&digits=6&period=${STEP}`;
const spaced = (secret) => secret.match(/.{1,4}/g).join(" ");

// ---------- encryption of the stored secret ----------
const key = () => crypto.createHash("sha256").update(`afc-mfa:${env.mfaKey || env.jwt.secret}`).digest();
function encrypt(text) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64")).join(".");
}
function decrypt(blob) {
  const [iv, tag, enc] = String(blob).split(".").map((p) => Buffer.from(p, "base64"));
  const d = crypto.createDecipheriv("aes-256-gcm", key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
}

// ---------- recovery codes ----------
const hashCode = (c) => crypto.createHash("sha256").update(String(c).toLowerCase().replace(/[^a-z0-9]/g, "")).digest("hex");
const looksLikeRecovery = (c) => /^[a-z0-9]{4}-?[a-z0-9]{4}$/i.test(String(c || "").trim());
function makeRecoveryCodes(n = 8) {
  const codes = Array.from({ length: n }, () => {
    const raw = Array.from(crypto.randomBytes(8), (b) => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");
    return `${raw.slice(0, 4)}-${raw.slice(4)}`;
  });
  return { codes, hashes: codes.map(hashCode) };
}

// ---------- policy ----------
const policy = () => ({ mfa_required: !!settings.value("security", {}).mfa_required, microsoft_login: !!settings.value("security", {}).microsoft_login });
const isStaff = (user) => STAFF_ROLES.includes(user.role);
const requiredFor = (user) => isStaff(user) && policy().mfa_required;
const enabledFor = (user) => Boolean(user.mfa_enabled_at && user.mfa_secret_enc);

// ---------- checking a code at sign-in or a sensitive action ----------
const BAD_CODE = "That code is not right. Check the code in your authenticator app and try again.";

async function lockedCheck(user) {
  if (user.locked_until && user.locked_until > new Date()) {
    const mins = Math.ceil((user.locked_until - new Date()) / 60000);
    throw new AppError(429, `Too many failed attempts. Please try again in ${mins} minute${mins === 1 ? "" : "s"}.`);
  }
}
async function failed(user, reason, ctx) {
  await userRepo.registerFailedLogin(user.id, env.maxFailedLogins, env.lockoutMinutes);
  await audit.log({ actorId: user.id, action: "auth.mfa_failed", metadata: { reason }, ...ctx });
  throw new AppError(401, BAD_CODE);
}

// A 6-digit code or a recovery code. Returns { used: "totp" | "recovery" }.
async function checkCode(user, code, ctx) {
  await lockedCheck(user);
  if (!enabledFor(user)) throw new AppError(400, "Two-step sign-in is not set up for this account.");
  if (looksLikeRecovery(code) && !/^\d{6}$/.test(String(code).trim())) {
    const h = hashCode(code);
    const left = (user.mfa_recovery || []).filter((x) => x !== h);
    if (left.length === (user.mfa_recovery || []).length) return failed(user, "bad_recovery", ctx);
    // remove it in one statement so the same code cannot be used twice at the same moment
    const r = await query(`UPDATE users SET mfa_recovery = $2::jsonb WHERE id = $1 AND mfa_recovery @> to_jsonb($3::text) RETURNING id`, [user.id, JSON.stringify(left), h]);
    if (!r.rowCount) return failed(user, "bad_recovery", ctx);
    await audit.log({ actorId: user.id, action: "auth.mfa_recovery_used", metadata: { left: left.length }, ...ctx });
    return { used: "recovery", recovery_left: left.length };
  }
  const step = matchTotp(decrypt(user.mfa_secret_enc), code);
  if (step == null) return failed(user, "bad_code", ctx);
  const r = await query(`UPDATE users SET mfa_last_step = $2 WHERE id = $1 AND (mfa_last_step IS NULL OR mfa_last_step < $2) RETURNING id`, [user.id, step]);
  if (!r.rowCount) return failed(user, "code_reused", ctx);
  return { used: "totp" };
}

// ---------- set-up (a person turning it on, or being made to at sign-in) ----------
async function beginSetup(user) {
  if (enabledFor(user)) throw new AppError(400, "Two-step sign-in is already on. Turn it off first to set up a new phone.");
  const secret = newSecret();
  await query(`UPDATE users SET mfa_secret_enc = $2, mfa_enabled_at = NULL, mfa_last_step = NULL WHERE id = $1`, [user.id, encrypt(secret)]);
  return { secret: spaced(secret), otpauth_uri: otpauthUri(secret, user.email), issuer: ISSUER, account: user.email };
}

// Confirms the first code from the app, turns it on, and returns the recovery codes (shown once).
async function finishSetup(user, code, ctx) {
  await lockedCheck(user);
  const fresh = await userRepo.findById(user.id);
  if (!fresh.mfa_secret_enc || fresh.mfa_enabled_at) throw new AppError(400, "Start the set-up first.");
  const step = matchTotp(decrypt(fresh.mfa_secret_enc), code);
  if (step == null) return failed(fresh, "bad_setup_code", ctx);
  const { codes, hashes } = makeRecoveryCodes();
  await query(`UPDATE users SET mfa_enabled_at = now(), mfa_last_step = $2, mfa_recovery = $3::jsonb WHERE id = $1`, [user.id, step, JSON.stringify(hashes)]);
  await audit.log({ actorId: user.id, action: "auth.mfa_enabled", ...ctx });
  return { recovery_codes: codes };
}

async function disable(user, password, code, ctx) {
  if (requiredFor(user)) throw new AppError(400, "The college requires two-step sign-in for your role, so it cannot be turned off.");
  if (!(await comparePassword(password || "", user.password_hash))) throw new AppError(401, "Your password is not right.");
  await checkCode(user, code, ctx);
  await query(`UPDATE users SET mfa_secret_enc = NULL, mfa_enabled_at = NULL, mfa_recovery = '[]'::jsonb, mfa_last_step = NULL, token_version = token_version + 1 WHERE id = $1`, [user.id]);
  await audit.log({ actorId: user.id, action: "auth.mfa_disabled", ...ctx });
}

async function newRecoveryCodes(user, code, ctx) {
  await checkCode(user, code, ctx);
  const { codes, hashes } = makeRecoveryCodes();
  await query(`UPDATE users SET mfa_recovery = $2::jsonb WHERE id = $1`, [user.id, JSON.stringify(hashes)]);
  await audit.log({ actorId: user.id, action: "auth.mfa_recovery_renewed", ...ctx });
  return { recovery_codes: codes };
}

// An administrator clears someone's two-step sign-in (lost phone). They set it up again at next sign-in.
async function adminReset(actor, targetId, ctx) {
  const target = await userRepo.findById(targetId);
  if (!target) throw new AppError(404, "User not found.");
  await query(`UPDATE users SET mfa_secret_enc = NULL, mfa_enabled_at = NULL, mfa_recovery = '[]'::jsonb, mfa_last_step = NULL, token_version = token_version + 1 WHERE id = $1`, [targetId]);
  await audit.log({ actorId: actor.id, action: "auth.mfa_reset_by_admin", entityType: "user", entityId: targetId, before: { mfa: enabledFor(target) }, after: { mfa: false }, ...ctx });
}

const status = (user) => ({
  enabled: enabledFor(user),
  required: requiredFor(user),
  recovery_left: enabledFor(user) ? (user.mfa_recovery || []).length : 0,
  enabled_at: user.mfa_enabled_at || null,
});

module.exports = {
  newSecret, totpAt, matchTotp, base32Encode, base32Decode, encrypt, decrypt, makeRecoveryCodes, hashCode,
  policy, requiredFor, enabledFor, isStaff, checkCode, beginSetup, finishSetup, disable, newRecoveryCodes, adminReset, status,
};
