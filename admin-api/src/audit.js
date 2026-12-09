import { supabase } from './supabase.js';

// Admin audit log: Supabase table public.admin_audit_log (sql/001_admin_audit_log.sql).
// Writes fail closed: if the row can't be stored, the caller must not return the data.

export class AuditUnavailable extends Error {}

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Stores one audit row. Throws AuditUnavailable if it can't be written. */
export async function writeAudit(admin, action, { targetUserId = null, env = null, details = {} } = {}) {
  const row = {
    admin_id: admin.id,
    admin_email: admin.email ?? null,
    action,
    target_user_id: targetUserId,
    env,
    details,
  };
  // Also a log line, so Cloud Logging keeps a copy even if the table is ever changed.
  console.log(JSON.stringify({ audit: action, ...row, at: new Date().toISOString() }));

  const { error } = await supabase.from('admin_audit_log').insert(row);
  if (error) {
    console.error('audit write failed:', error.message);
    throw new AuditUnavailable('The audit log could not be written, so this data is not shown. Try again later.');
  }
}

/** Newest audit rows first; `before` is an id cursor for the next page. */
export async function readAudit({ limit, before }) {
  let q = supabase
    .from('admin_audit_log')
    .select('id, at, admin_id, admin_email, action, target_user_id, env, details')
    .order('id', { ascending: false })
    .limit(limit + 1);
  if (before) q = q.lt('id', before);
  const { data, error } = await q;
  if (error) throw new AuditUnavailable(`The audit log could not be read (${error.message}).`);
  const more = data.length > limit;
  const rows = more ? data.slice(0, limit) : data;
  return { rows, next_before: more ? rows[rows.length - 1].id : null };
}

/** Name, email and avatar for a set of user ids, read from Supabase at request time (never stored). */
export async function profilesById(ids) {
  // Only well-formed UUIDs: one bad id would make Postgres reject the whole lookup.
  const unique = [...new Set(ids.filter((id) => UUID.test(id ?? '')))];
  if (!unique.length) return new Map();
  const { data, error } = await supabase
    .from('user_profiles')
    .select('id, full_name, email, avatar_url, created_at')
    .in('id', unique);
  if (error) {
    console.error('profiles lookup failed:', error.message);
    return new Map();
  }
  return new Map(data.map((p) => [p.id, p]));
}

/** Deletion timestamps for a set of user ids from analytics_deletion_queue (empty if table not yet created). */
export async function deletedById(ids) {
  const unique = [...new Set(ids.filter((id) => UUID.test(id ?? '')))];
  if (!unique.length) return new Map();
  const { data, error } = await supabase
    .from('analytics_deletion_queue')
    .select('user_id, deleted_at')
    .in('user_id', unique);
  if (error) return new Map();
  return new Map(data.map((r) => [r.user_id, r.deleted_at]));
}
