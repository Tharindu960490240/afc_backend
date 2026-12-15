// In-portal alerts (the bell). Email is still sent as well; this is the "real-time" part for agents and staff.
const { query } = require("../config/db");
const AppError = require("../utils/AppError");

// Never throws: a failed alert must not fail the action that caused it.
async function notify(userId, { title, body, link, kind = "info", entityType, entityId }) {
  if (!userId) return;
  try {
    await query(`INSERT INTO notifications (user_id, kind, title, body, link, entity_type, entity_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [userId, kind, String(title).slice(0, 200), body ? String(body).slice(0, 1000) : null, link || null, entityType || null, entityId ? String(entityId) : null]);
  } catch (e) { console.error("notification failed:", e.message); }
}

const shape = (r) => ({ id: r.id, kind: r.kind, title: r.title, body: r.body, link: r.link, read: !!r.read_at, created_at: r.created_at });

async function list(user, { limit = 20 } = {}) {
  const rows = (await query(`SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2`, [user.id, Math.min(Number(limit) || 20, 50)])).rows;
  const unread = (await query(`SELECT count(*)::int n FROM notifications WHERE user_id = $1 AND read_at IS NULL`, [user.id])).rows[0].n;
  return { items: rows.map(shape), unread };
}
async function markRead(user, id) {
  const r = id === "all"
    ? await query(`UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL`, [user.id])
    : await query(`UPDATE notifications SET read_at = now() WHERE id = $1 AND user_id = $2 AND read_at IS NULL`, [id, user.id]);
  if (id !== "all" && !r.rowCount) {
    const e = (await query(`SELECT 1 FROM notifications WHERE id = $1 AND user_id = $2`, [id, user.id])).rows[0];
    if (!e) throw new AppError(404, "Notification not found.");
  }
  return list(user);
}
module.exports = { notify, list, markRead };
