import { Router } from 'express';
import { AnalyticsUnavailable } from '../bigquery.js';
import { AuditUnavailable, deletedById, profilesById, readAudit, UUID, writeAudit } from '../audit.js';
import {
  getOverview,
  getHeatmap,
  getFeatures,
  getUnusedFeatures,
  getFeatureFunnels,
  getUserActivity,
  getActiveUsers,
} from '../analytics.js';

// /admin/analytics/* — mounted inside adminRouter, so requireAdmin already ran.
// Every endpoint takes ?days= (1–90, default 30) and ?env= (prod | staging, default prod).
export const analyticsRouter = Router();

const CACHE_MS = 10 * 60 * 1000; // rollups change every 3 h, so 10 min of caching is safe
const cache = new Map();

function parseQuery(req, res) {
  const env = req.query.env ?? 'prod';
  if (env !== 'prod' && env !== 'staging') {
    res.status(400).json({ error: 'env must be prod or staging' });
    return null;
  }
  const days = req.query.days === undefined ? 30 : Number(req.query.days);
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    res.status(400).json({ error: 'days must be a whole number from 1 to 90' });
    return null;
  }
  return { env, days };
}

/** Sends the result of `load`, cached per URL for aggregate (non-personal) endpoints. */
async function respond(req, res, label, load, { cacheable = true } = {}) {
  try {
    if (cacheable) {
      const hit = cache.get(req.originalUrl);
      if (hit && Date.now() - hit.at < CACHE_MS) return res.json(hit.data);
    }
    const data = await load();
    if (cacheable) {
      if (cache.size > 200) cache.clear();
      cache.set(req.originalUrl, { at: Date.now(), data });
    }
    res.json(data);
  } catch (err) {
    if (err instanceof AnalyticsUnavailable || err instanceof AuditUnavailable) {
      return res.status(503).json({ error: err.message });
    }
    console.error(`analytics ${label} failed:`, err?.message || err);
    res.status(500).json({ error: `Could not load ${label}` });
  }
}

analyticsRouter.get('/overview', (req, res) => {
  const q = parseQuery(req, res);
  if (q) respond(req, res, 'the overview', () => getOverview(q.env, q.days));
});

analyticsRouter.get('/heatmap', (req, res) => {
  const q = parseQuery(req, res);
  if (q) respond(req, res, 'the heatmap', () => getHeatmap(q.env, q.days));
});

analyticsRouter.get('/features', (req, res) => {
  const q = parseQuery(req, res);
  if (q) respond(req, res, 'features', () => getFeatures(q.env, q.days));
});

analyticsRouter.get('/feature-funnels', (req, res) => {
  const q = parseQuery(req, res);
  if (q) respond(req, res, 'feature funnels', () => getFeatureFunnels(q.env, q.days));
});

// ?max_uses= (0–1000, default 0): 0 = never used; higher = also "cold" features.
analyticsRouter.get('/features/unused', (req, res) => {
  const q = parseQuery(req, res);
  if (!q) return;
  const maxUses = req.query.max_uses === undefined ? 0 : Number(req.query.max_uses);
  if (!Number.isInteger(maxUses) || maxUses < 0 || maxUses > 1000) {
    return res.status(400).json({ error: 'max_uses must be a whole number from 0 to 1000' });
  }
  respond(req, res, 'unused features', () => getUnusedFeatures(q.env, q.days, maxUses));
});

/** Whole number from the query string within [min, max], or `fallback` when absent; null when invalid. */
function intParam(value, fallback, min, max) {
  if (value === undefined) return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

// User Activity Explorer. Names and emails come from Supabase at request time and are never stored
// in BigQuery. Not cached (personal data). Every call first writes a row to admin_audit_log; if that
// write fails, no data is returned (fail closed).

// Most active signed-in users in the range. ?limit= (1–100, default 25)
analyticsRouter.get('/users', (req, res) => {
  const q = parseQuery(req, res);
  if (!q) return;
  const limit = intParam(req.query.limit, 25, 1, 100);
  if (limit === null) return res.status(400).json({ error: 'limit must be a whole number from 1 to 100' });

  respond(
    req,
    res,
    'active users',
    async () => {
      await writeAudit(req.admin, 'analytics_user_list', { env: q.env, details: { days: q.days, limit } });
      const result = await getActiveUsers(q.env, q.days, limit);
      const ids = result.users.map((u) => u.user_id);
      const [profiles, deleted] = await Promise.all([profilesById(ids), deletedById(ids)]);
      return {
        ...result,
        users: result.users.map((u) => ({
          ...u,
          profile: profiles.get(u.user_id) ?? null,
          deleted_at: deleted.get(u.user_id) ?? null,
        })),
      };
    },
    { cacheable: false }
  );
});

// One user's feature usage + profile.
analyticsRouter.get('/users/:userId', (req, res) => {
  const q = parseQuery(req, res);
  if (!q) return;
  const { userId } = req.params;
  if (!UUID.test(userId)) return res.status(400).json({ error: 'userId must be a UUID' });

  respond(
    req,
    res,
    'user activity',
    async () => {
      await writeAudit(req.admin, 'analytics_user_view', { targetUserId: userId, env: q.env, details: { days: q.days } });
      const [activity, profiles, deleted] = await Promise.all([
        getUserActivity(q.env, q.days, userId),
        profilesById([userId]),
        deletedById([userId]),
      ]);
      // admin-api reads the prod Supabase, so staging users usually have no profile here.
      return { ...activity, profile: profiles.get(userId) ?? null, deleted_at: deleted.get(userId) ?? null };
    },
    { cacheable: false }
  );
});

// The audit log, newest first. ?limit= (1–100, default 25) & ?before=<id> for the next page.
// Viewed users' names are looked up at request time.
analyticsRouter.get('/audit', async (req, res) => {
  const limit = intParam(req.query.limit, 25, 1, 100);
  const before = intParam(req.query.before, undefined, 1, Number.MAX_SAFE_INTEGER);
  if (limit === null || before === null) {
    return res.status(400).json({ error: 'limit must be 1–100 and before a positive id' });
  }
  try {
    const { rows, next_before } = await readAudit({ limit, before });
    const profiles = await profilesById(rows.map((r) => r.target_user_id));
    res.json({
      entries: rows.map((r) => {
        const p = profiles.get(r.target_user_id);
        return { ...r, target: p ? { full_name: p.full_name, email: p.email } : null };
      }),
      next_before,
    });
  } catch (err) {
    if (err instanceof AuditUnavailable) return res.status(503).json({ error: err.message });
    console.error('audit read failed:', err?.message || err);
    res.status(500).json({ error: 'Could not load the audit log' });
  }
});
