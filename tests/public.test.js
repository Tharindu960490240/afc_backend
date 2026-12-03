// Integration test: the public, read-only list of agents for AFC's website.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { pool } = require("../src/config/db");
const app = require("../src/app");
const { hashPassword } = require("../src/utils/password");

let server, base;
const PW = "Passw0rd@1";
const T = {};
const ids = {};

const call = async (method, p, { token, body, headers } = {}) => {
  const res = await fetch(base + p, {
    method,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(headers || {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => ({})), headers: res.headers };
};
const pub = (qs = "") => call("GET", `/api/public/agents${qs}`);
const add = async (name, country, status, extra = {}) =>
  (await pool.query(
    `INSERT INTO agents (legal_name, trading_names, country, email, phone, marn, website, status) VALUES ($1,$2,$3,$4,'+1 555 0100',$5,'https://example.com',$6) RETURNING id`,
    [name, extra.trading || [], country, `${name.replace(/\W/g, "").toLowerCase()}@agency.test`, extra.marn || null, status],
  )).rows[0].id;

before(async () => {
  await pool.query("TRUNCATE users RESTART IDENTITY CASCADE");
  await pool.query("TRUNCATE agents CASCADE");
  const hash = await hashPassword(PW);
  for (const [n, role] of [["marketing", "marketing_officer"], ["accounts", "accounts"]]) {
    await pool.query("INSERT INTO users (email,password_hash,first_name,last_name,role) VALUES ($1,$2,'T','Test',$3)", [`${n}@afc.test`, hash, role]);
  }
  server = app.listen(0);
  base = `http://localhost:${server.address().port}`;
  for (const n of ["marketing", "accounts"]) T[n] = (await call("POST", "/api/auth/login", { body: { email: `${n}@afc.test`, password: PW } })).body.data.token;
  ids.alpha = await add("Alpha Education", "India", "active", { trading: ["Alpha Study Abroad"], marn: "1234567" });
  ids.beta = await add("Beta Consultants", "Nepal", "active");
  ids.gamma = await add("Gamma Overseas", "India", "active");
  ids.delta = await add("Delta Advisers", "India", "approved");
});
after(async () => { await pool.query("TRUNCATE agents CASCADE"); server.closeAllConnections(); server.close(); await pool.end(); });

const patch = (id, body, who = "marketing") => call("PATCH", `/api/coms/agents/${id}`, { token: T[who], body });

test("nobody is listed until staff switch it on, and only marketing-type staff can", async () => {
  assert.equal((await pub()).body.meta.total, 0);
  assert.equal((await patch(ids.alpha, { listed_on_website: true }, "accounts")).status, 403);
  for (const id of [ids.alpha, ids.beta, ids.gamma, ids.delta]) assert.equal((await patch(id, { listed_on_website: true })).status, 200);
  assert.equal((await pub()).body.meta.total, 3, "the approved (not yet active) agent is never shown");
});

test("only safe fields are returned and contact details stay hidden unless allowed", async () => {
  const r = await pub("?q=alpha");
  assert.equal(r.status, 200);
  const a = r.body.data[0];
  assert.deepEqual(Object.keys(a).sort(), ["city", "country", "id", "marn", "name", "summary", "trading_names", "website"]);
  assert.equal(a.name, "Alpha Education");
  await patch(ids.alpha, { show_contact_on_website: true, website_city: "Mumbai", website_summary: "Study in Australia since 2010" });
  const b = (await pub("?q=alpha")).body.data[0];
  assert.equal(b.email, "alphaeducation@agency.test");
  assert.equal(b.city, "Mumbai");
  assert.equal(b.summary, "Study in Australia since 2010");
  assert.equal(Object.hasOwn((await pub("?q=beta")).body.data[0], "email"), false);
});

test("filters, search, sorting and paging", async () => {
  assert.deepEqual((await pub("?country=india")).body.data.map((x) => x.name), ["Alpha Education", "Gamma Overseas"]);
  assert.equal((await pub("?country=India,Nepal")).body.meta.total, 3);
  assert.equal((await pub("?q=study abroad")).body.meta.total, 1, "trading names are searched");
  assert.equal((await pub("?city=mumbai")).body.meta.total, 1);
  assert.equal((await pub("?marn=1234567")).body.meta.total, 1);
  assert.equal((await pub("?q=%25")).body.meta.total, 0, "search text is not treated as a pattern");
  const p1 = await pub("?limit=2&page=1");
  const p2 = await pub("?limit=2&page=2");
  assert.equal(p1.body.data.length, 2);
  assert.equal(p2.body.data.length, 1);
  assert.deepEqual(p1.body.meta, { page: 1, limit: 2, total: 3, pages: 2 });
  assert.deepEqual((await pub("?sort=country")).body.data.map((x) => x.country), ["India", "India", "Nepal"]);
  assert.equal((await pub("?limit=500")).status, 400);
  assert.equal((await pub("?status=suspended")).status, 400, "unknown filters are refused");
  assert.equal((await pub("?updated_since=2999-01-01")).body.meta.total, 0);
});

test("filter lists and a single agent", async () => {
  const f = (await call("GET", "/api/public/agents/filters")).body.data;
  assert.deepEqual(f.countries, [{ name: "India", count: 2 }, { name: "Nepal", count: 1 }]);
  assert.deepEqual(f.cities, [{ country: "India", name: "Mumbai", count: 1 }]);
  assert.equal((await call("GET", `/api/public/agents/${ids.beta}`)).body.data.name, "Beta Consultants");
  assert.equal((await call("GET", `/api/public/agents/${ids.delta}`)).status, 404, "not active");
  assert.equal((await call("GET", "/api/public/agents/not-an-id")).status, 400);
});

test("any website may read it, nothing else is allowed, and leaving Active removes an agent", async () => {
  const r = await call("GET", "/api/public/agents", { headers: { Origin: "https://afcollege.edu.au" } });
  assert.equal(r.headers.get("access-control-allow-origin"), "https://afcollege.edu.au", "AFC's own website may read it");
  const www = await call("GET", "/api/public/agents", { headers: { Origin: "https://www.afcollege.edu.au" } });
  assert.equal(www.headers.get("access-control-allow-origin"), "https://www.afcollege.edu.au");
  const other = await call("GET", "/api/public/agents", { headers: { Origin: "https://www.example-college.edu.au" } });
  assert.equal(other.headers.get("access-control-allow-origin"), null, "another website's browser is not allowed");
  assert.match(r.headers.get("cache-control"), /public/);
  assert.equal((await call("POST", "/api/public/agents", { body: {} })).status, 404);
  await pool.query("UPDATE agents SET status='suspended' WHERE id=$1", [ids.gamma]);
  assert.equal((await pub()).body.meta.total, 2);
  await pool.query("UPDATE agents SET deleted_at=now() WHERE id=$1", [ids.beta]);
  assert.equal((await pub()).body.meta.total, 1);
});
