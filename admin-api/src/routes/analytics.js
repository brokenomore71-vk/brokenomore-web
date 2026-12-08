import { Router } from 'express';
import { supabase } from '../supabase.js';
import { AnalyticsUnavailable } from '../bigquery.js';
import {
  getOverview,
  getHeatmap,
  getFeatures,
  getUnusedFeatures,
  getUserActivity,
} from '../analytics.js';

// /admin/analytics/* — mounted inside adminRouter, so requireAdmin already ran.
// Every endpoint takes ?days= (1–90, default 30) and ?env= (prod | staging, default prod).
export const analyticsRouter = Router();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
    if (err instanceof AnalyticsUnavailable) return res.status(503).json({ error: err.message });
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

// User Activity Explorer. The name/email come from Supabase at request time and are never
// stored in BigQuery. Not cached (personal data). Each view is logged for audit; Step 9
// moves this into a table.
analyticsRouter.get('/users/:userId', (req, res) => {
  const q = parseQuery(req, res);
  if (!q) return;
  const { userId } = req.params;
  if (!UUID.test(userId)) return res.status(400).json({ error: 'userId must be a UUID' });

  console.log(
    JSON.stringify({
      audit: 'analytics_user_view',
      admin_id: req.admin.id,
      viewed_user_id: userId,
      env: q.env,
      at: new Date().toISOString(),
    })
  );

  respond(
    req,
    res,
    'user activity',
    async () => {
      const [activity, profile] = await Promise.all([
        getUserActivity(q.env, q.days, userId),
        supabase
          .from('user_profiles')
          .select('id, full_name, email, avatar_url, created_at')
          .eq('id', userId)
          .maybeSingle(),
      ]);
      if (profile.error) console.error('analytics user profile failed:', profile.error.message);
      // admin-api reads the prod Supabase, so staging users usually have no profile here.
      return { ...activity, profile: profile.data ?? null };
    },
    { cacheable: false }
  );
});
