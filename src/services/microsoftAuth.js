// ===============================================================
// "Sign in with Microsoft" for staff (Microsoft Entra ID / Microsoft 365), OpenID Connect authorisation-code
// flow with PKCE. Built and tested, and OFF until AFC's Microsoft 365 administrator has registered the app and
// the portal administrator turns it on (Security screen).
//
// Safeguards:
//  - only people who already have an ACTIVE STAFF account can sign in this way. No account is ever created here.
//  - the ID token's signature, issuer, tenant, audience, expiry and nonce are all checked.
//  - the Microsoft account is linked to the portal user by its object id (oid), so a changed email cannot hijack it.
//  - Microsoft already asks for its own MFA, so the portal's second step is not asked again for this method.
// ===============================================================
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const env = require("../config/env");
const AppError = require("../utils/AppError");
const { query } = require("../config/db");
const userRepo = require("../repositories/userRepo");
const audit = require("../repositories/auditRepo");
const settings = require("./settingsService");
const mfa = require("./mfaService");
const auth = require("./authService");
const { STAFF_ROLES } = require("../const");

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const base = () => `https://login.microsoftonline.com/${env.ms.tenantId}`;
const redirectUri = () => env.ms.redirectUri || `${env.frontendUrl}/auth/microsoft/callback`;

// set up in the environment (the three values from AFC's Microsoft 365 administrator)
const configured = () => Boolean(GUID.test(env.ms.tenantId) && env.ms.clientId && env.ms.clientSecret);
// and switched on by the portal administrator
const enabled = () => configured() && !!settings.value("security", {}).microsoft_login;

const b64u = (b) => Buffer.from(b).toString("base64url");

// ---------- step 1: the address to send the person to ----------
function start() {
  if (!enabled()) throw new AppError(404, "Microsoft sign-in is not turned on.");
  const verifier = b64u(crypto.randomBytes(32));
  const nonce = b64u(crypto.randomBytes(16));
  // state is signed, and the PKCE verifier inside it is encrypted, so neither can be read or changed in the address bar
  const state = jwt.sign({ n: nonce, v: mfa.encrypt(verifier) }, env.jwt.secret, { algorithm: "HS256", expiresIn: "10m", audience: "afc-ms", issuer: env.jwt.issuer });
  const challenge = b64u(crypto.createHash("sha256").update(verifier).digest());
  const url = new URL(`${base()}/oauth2/v2.0/authorize`);
  url.search = new URLSearchParams({
    client_id: env.ms.clientId, response_type: "code", redirect_uri: redirectUri(), response_mode: "query",
    scope: "openid profile email", state, nonce, code_challenge: challenge, code_challenge_method: "S256", prompt: "select_account",
  }).toString();
  return { url: url.toString() };
}

// ---------- ID token checks ----------
let jwksCache = { at: 0, keys: [] };
async function signingKey(kid) {
  if (!jwksCache.keys.length || Date.now() - jwksCache.at > 60 * 60 * 1000 || !jwksCache.keys.some((k) => k.kid === kid)) {
    const res = await fetch(`${base()}/discovery/v2.0/keys`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`keys ${res.status}`);
    jwksCache = { at: Date.now(), keys: (await res.json()).keys || [] };
  }
  const jwk = jwksCache.keys.find((k) => k.kid === kid);
  if (!jwk) throw new Error("unknown signing key");
  return crypto.createPublicKey({ key: jwk, format: "jwk" });
}
const resetKeys = () => { jwksCache = { at: 0, keys: [] }; };

async function verifyIdToken(idToken, nonce) {
  const decoded = jwt.decode(idToken, { complete: true });
  if (!decoded || decoded.header.alg !== "RS256") throw new Error("bad token");
  const key = await signingKey(decoded.header.kid);
  const claims = jwt.verify(idToken, key, { algorithms: ["RS256"], audience: env.ms.clientId, issuer: `${base()}/v2.0` });
  if (claims.tid !== env.ms.tenantId) throw new Error("wrong tenant");
  if (claims.nonce !== nonce) throw new Error("bad nonce");
  return claims;
}

// ---------- step 2: back from Microsoft with ?code and ?state ----------
async function complete({ code, state }, ctx) {
  if (!enabled()) throw new AppError(404, "Microsoft sign-in is not turned on.");
  const deny = async (reason, message = "We could not sign you in with Microsoft. Please try again, or sign in with your email and password.") => {
    await audit.log({ action: "auth.microsoft_failed", metadata: { reason }, ...ctx });
    throw new AppError(401, message);
  };

  let st;
  try { st = jwt.verify(state, env.jwt.secret, { algorithms: ["HS256"], audience: "afc-ms", issuer: env.jwt.issuer }); } catch { return deny("bad_state"); }

  let tokens;
  try {
    const res = await fetch(`${base()}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env.ms.clientId, client_secret: env.ms.clientSecret, grant_type: "authorization_code",
        code, redirect_uri: redirectUri(), code_verifier: mfa.decrypt(st.v), scope: "openid profile email",
      }),
      signal: AbortSignal.timeout(15000),
    });
    tokens = await res.json();
    if (!res.ok || !tokens.id_token) return deny(`token_${res.status}`);
  } catch (err) {
    return deny(`token_error:${err.message}`.slice(0, 80));
  }

  let claims;
  try { claims = await verifyIdToken(tokens.id_token, st.n); } catch (err) { return deny(`id_token:${err.message}`.slice(0, 80)); }

  const emailAddress = String(claims.email || claims.preferred_username || claims.upn || "").toLowerCase();
  const oid = String(claims.oid || claims.sub || "");
  if (!oid) return deny("no_oid");

  // by the linked Microsoft account first, otherwise by email address
  let user = (await query("SELECT * FROM users WHERE ms_oid = $1", [oid])).rows[0];
  if (!user && emailAddress) user = await userRepo.findByEmail(emailAddress);
  const NO_ACCOUNT = "Your Microsoft account is fine, but it is not linked to a staff account in this portal. Please ask the administrator to invite you.";
  if (!user || !STAFF_ROLES.includes(user.role)) return deny("no_staff_account", NO_ACCOUNT);
  if (user.status !== "active") return deny("not_active", "This account is disabled. Please contact the college.");
  if (user.ms_oid && user.ms_oid !== oid) return deny("oid_mismatch", NO_ACCOUNT);
  if (user.locked_until && user.locked_until > new Date()) return deny("locked", "This account is temporarily locked. Please try again later.");

  if (!user.ms_oid) {
    await query("UPDATE users SET ms_oid = $2 WHERE id = $1", [user.id, oid]);
    await audit.log({ actorId: user.id, action: "auth.microsoft_linked", metadata: { email: emailAddress }, ...ctx });
  }
  return auth.completeLogin(await userRepo.findById(user.id), ctx, "microsoft");
}

module.exports = { configured, enabled, start, complete, redirectUri, resetKeys };
