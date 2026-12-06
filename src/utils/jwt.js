const jwt = require("jsonwebtoken");
const env = require("../config/env");

const signAccessToken = (user) =>
  jwt.sign({ role: user.role, tv: user.token_version }, env.jwt.secret, {
    algorithm: "HS256",
    subject: String(user.id),
    expiresIn: env.jwt.expiresIn,
    issuer: env.jwt.issuer,
    audience: env.jwt.audience,
  });

const verifyAccessToken = (token) =>
  jwt.verify(token, env.jwt.secret, {
    algorithms: ["HS256"],
    issuer: env.jwt.issuer,
    audience: env.jwt.audience,
  });

// Short-lived tokens for the middle of a sign-in (after the password, before the second step). Their audience is
// different, so they can never be used as an access token.
const PENDING_AUDIENCE = "afc-mfa";
const signPending = (user, purpose, minutes = 10) =>
  jwt.sign({ purpose, tv: user.token_version }, env.jwt.secret, {
    algorithm: "HS256", subject: String(user.id), expiresIn: `${minutes}m`, issuer: env.jwt.issuer, audience: PENDING_AUDIENCE,
  });
const verifyPending = (token, purpose) => {
  const p = jwt.verify(token, env.jwt.secret, { algorithms: ["HS256"], issuer: env.jwt.issuer, audience: PENDING_AUDIENCE });
  if (p.purpose !== purpose) throw new Error("wrong purpose");
  return p;
};

module.exports = { signAccessToken, verifyAccessToken, signPending, verifyPending };
