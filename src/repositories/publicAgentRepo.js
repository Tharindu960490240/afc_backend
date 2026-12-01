const { query } = require("../config/db");

// Only these columns ever leave through the public API.
const PUBLIC = `a.id, a.legal_name, a.trading_names, a.country, a.website_city AS city, a.website, a.marn,
  a.website_summary AS summary, a.show_contact_on_website AS show_contact, a.email, a.phone`;
const BASE = `FROM agents a WHERE a.deleted_at IS NULL AND a.status = 'active' AND a.listed_on_website`;
const SORTS = { name: "lower(a.legal_name)", country: "lower(a.country), lower(a.legal_name)" };

function filters(f) {
  const where = [];
  const v = [];
  const add = (sql, val) => { v.push(val); where.push(sql.replace(/\?/g, `$${v.length}`)); };
  if (f.country?.length) add("lower(a.country) = ANY(?)", f.country.map((c) => c.toLowerCase()));
  if (f.city) add("lower(a.website_city) = lower(?)", f.city);
  if (f.marn) add("a.marn = ?", f.marn);
  if (f.q) {
    const like = `%${f.q.replace(/[\\%_]/g, "\\$&")}%`;
    add("(a.legal_name ILIKE ? OR array_to_string(a.trading_names,' ') ILIKE ? OR coalesce(a.website_city,'') ILIKE ?)", like);
  }
  if (f.updated_since) add("a.updated_at >= ?", f.updated_since);
  return { clause: where.length ? ` AND ${where.join(" AND ")}` : "", v };
}

async function list(f, { limit, offset, sort }) {
  const { clause, v } = filters(f);
  const total = Number((await query(`SELECT COUNT(*) ${BASE}${clause}`, v)).rows[0].count);
  const rows = (await query(
    `SELECT ${PUBLIC} ${BASE}${clause} ORDER BY ${SORTS[sort] || SORTS.name}, a.id LIMIT $${v.length + 1} OFFSET $${v.length + 2}`,
    [...v, limit, offset],
  )).rows;
  return { rows, total };
}

async function find(id) {
  return (await query(`SELECT ${PUBLIC} ${BASE} AND a.id = $1`, [id])).rows[0] || null;
}

async function facets() {
  const countries = (await query(`SELECT a.country AS name, COUNT(*)::int AS count ${BASE} GROUP BY a.country ORDER BY a.country`)).rows;
  const cities = (await query(`SELECT a.country, a.website_city AS name, COUNT(*)::int AS count ${BASE} AND a.website_city IS NOT NULL GROUP BY a.country, a.website_city ORDER BY a.country, a.website_city`)).rows;
  return { countries, cities };
}

module.exports = { list, find, facets };
