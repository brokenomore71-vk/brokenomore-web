import { DATASETS, runQuery } from './bigquery.js';

// Queries behind /admin/analytics/* (ANALYTICS_LOG_PIPELINE.md, Sections 6.1–6.2).
// They read the small rollup tables only (never raw app_events), which the scheduled
// query rebuilds every 3 hours, so numbers can lag by up to 3 h.
// "Last N days" = today (IST) plus the N-1 days before it.

const DAY_MS = 24 * 60 * 60 * 1000;
const IST_MS = 330 * 60 * 1000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']; // BigQuery DAYOFWEEK 1..7

const SINCE = `DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL @days DAY)`;

/** Fully qualified table name for an env that was already validated by the route. */
const t = (env, table) => `\`${DATASETS[env]}.${table}\``;

/** The last `days` IST dates (YYYY-MM-DD), oldest first. */
function lastIstDays(days) {
  const today = Math.floor((Date.now() + IST_MS) / DAY_MS);
  return Array.from({ length: days }, (_, i) =>
    new Date((today - days + 1 + i) * DAY_MS).toISOString().slice(0, 10)
  );
}

const round = (n, digits = 1) => (n == null || !Number.isFinite(n) ? null : Number(n.toFixed(digits)));

/** DAU series, WAU / MAU, stickiness and session length. */
export async function getOverview(env, days) {
  const [series, [actors]] = await Promise.all([
    runQuery(
      `SELECT FORMAT_DATE('%F', a.day_ist) AS date, a.dau, a.sessions, a.logged_in_users,
              a.anonymous_installs, s.sessions AS timed_sessions, s.avg_session_seconds,
              s.p50_session_seconds, s.p90_session_seconds
       FROM ${t(env, 'daily_active_users')} a
       LEFT JOIN (SELECT * FROM ${t(env, 'daily_sessions')} WHERE env = @env AND day_ist > ${SINCE}) s
         USING (day_ist, env)
       WHERE a.env = @env AND a.day_ist > ${SINCE}
       ORDER BY a.day_ist`,
      { env, days }
    ),
    runQuery(
      `SELECT
         COUNT(DISTINCT IF(day_ist = CURRENT_DATE('Asia/Kolkata'), actor_id, NULL)) AS dau_today,
         COUNT(DISTINCT IF(day_ist > DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 7 DAY), actor_id, NULL)) AS wau,
         COUNT(DISTINCT actor_id) AS mau,
         COUNT(*) / 30 AS avg_dau_30
       FROM ${t(env, 'daily_user_ids')}
       WHERE env = @env AND day_ist > DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 30 DAY)`,
      { env }
    ),
  ]);

  // Days with no activity have no rollup row: fill them with zeros.
  const byDate = new Map(series.map((r) => [r.date, r]));
  const daily = lastIstDays(days).map((date) => {
    const r = byDate.get(date);
    return {
      date,
      dau: r?.dau ?? 0,
      sessions: r?.sessions ?? 0,
      logged_in_users: r?.logged_in_users ?? 0,
      anonymous_installs: r?.anonymous_installs ?? 0,
      avg_session_seconds: round(r?.avg_session_seconds),
      p50_session_seconds: r?.p50_session_seconds ?? null,
      p90_session_seconds: r?.p90_session_seconds ?? null,
    };
  });

  // Session length over the whole range, weighted by each day's timed sessions (1 s – 4 h).
  // The median is the weighted mean of daily medians: an approximation, fine for trends.
  let weight = 0;
  let avgSum = 0;
  let p50Sum = 0;
  for (const r of series) {
    if (!r.timed_sessions || r.avg_session_seconds == null) continue;
    weight += r.timed_sessions;
    avgSum += r.avg_session_seconds * r.timed_sessions;
    p50Sum += (r.p50_session_seconds ?? 0) * r.timed_sessions;
  }

  const mau = actors?.mau ?? 0;
  return {
    env,
    days,
    dau_today: actors?.dau_today ?? 0,
    wau: actors?.wau ?? 0,
    mau,
    avg_dau_30: round(actors?.avg_dau_30 ?? 0),
    stickiness: mau ? round((actors.avg_dau_30 / mau) * 100) : null, // % (avg DAU over 30 days / MAU)
    sessions: daily.reduce((n, d) => n + d.sessions, 0),
    avg_session_seconds: weight ? round(avgSum / weight) : null,
    median_session_seconds_approx: weight ? Math.round(p50Sum / weight) : null,
    daily,
  };
}

/** 7×24 IST grid of sessions and active users, summed over the range. */
export async function getHeatmap(env, days) {
  const rows = await runQuery(
    `SELECT day_of_week, hour_ist, SUM(sessions) AS sessions, SUM(active_users) AS active_users
     FROM ${t(env, 'hourly_activity')}
     WHERE env = @env AND day_ist > ${SINCE}
     GROUP BY day_of_week, hour_ist`,
    { env, days }
  );
  const sessions = WEEKDAYS.map(() => Array(24).fill(0));
  const activeUsers = WEEKDAYS.map(() => Array(24).fill(0));
  for (const r of rows) {
    sessions[r.day_of_week - 1][r.hour_ist] = r.sessions;
    activeUsers[r.day_of_week - 1][r.hour_ist] = r.active_users;
  }
  return { env, days, weekdays: WEEKDAYS, sessions, active_users: activeUsers };
}

/** Feature leaderboard with the previous period of the same length for a trend. */
export async function getFeatures(env, days) {
  const rows = await runQuery(
    `WITH cur AS (
       SELECT feature, SUM(uses) AS uses
       FROM ${t(env, 'daily_feature_usage')}
       WHERE env = @env AND day_ist > ${SINCE}
       GROUP BY feature
     ),
     prev AS (
       SELECT feature, SUM(uses) AS uses
       FROM ${t(env, 'daily_feature_usage')}
       WHERE env = @env
         AND day_ist > DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 2 * @days DAY)
         AND day_ist <= ${SINCE}
       GROUP BY feature
     ),
     users AS (
       SELECT feature, COUNT(DISTINCT user_id) AS unique_users
       FROM ${t(env, 'daily_user_feature_usage')}
       WHERE env = @env AND day_ist > ${SINCE}
       GROUP BY feature
     )
     SELECT feature, r.display_name, r.category,
            IFNULL(cur.uses, 0) AS uses, IFNULL(prev.uses, 0) AS prev_uses,
            IFNULL(users.unique_users, 0) AS unique_users
     FROM cur
     FULL JOIN prev USING (feature)
     LEFT JOIN users USING (feature)
     LEFT JOIN ${t(env, 'feature_registry')} r USING (feature)
     ORDER BY 4 DESC, 1 -- uses, feature
     `,
    { env, days }
  );
  return {
    env,
    days,
    // unique_users = distinct signed-in users over the whole range (anonymous installs excluded).
    features: rows.map((r) => ({
      ...r,
      display_name: r.display_name ?? r.feature,
      change_pct: r.prev_uses ? round(((r.uses - r.prev_uses) / r.prev_uses) * 100) : null,
    })),
  };
}

/** Active registry features used at most `maxUses` times in the range. */
export async function getUnusedFeatures(env, days, maxUses) {
  const rows = await runQuery(
    `SELECT r.feature, r.display_name, r.category, IFNULL(u.uses, 0) AS uses
     FROM ${t(env, 'feature_registry')} r
     LEFT JOIN (
       SELECT feature, SUM(uses) AS uses
       FROM ${t(env, 'daily_feature_usage')}
       WHERE env = @env AND day_ist > ${SINCE}
       GROUP BY feature
     ) u USING (feature)
     WHERE r.is_active AND IFNULL(u.uses, 0) <= @maxUses
     ORDER BY 4, 3, 2 -- uses, category, display_name
     `,
    { env, days, maxUses }
  );
  return { env, days, max_uses: maxUses, features: rows };
}

/** One user's feature usage (events only; the route adds the profile from Supabase). */
export async function getUserActivity(env, days, userId) {
  const params = { env, days, userId };
  const [features, daily] = await Promise.all([
    runQuery(
      `SELECT feature, IFNULL(r.display_name, feature) AS display_name, r.category,
              SUM(u.uses) AS uses, COUNT(*) AS active_days,
              FORMAT_TIMESTAMP('%FT%TZ', MAX(u.last_used_at)) AS last_used_at
       FROM ${t(env, 'daily_user_feature_usage')} u
       LEFT JOIN ${t(env, 'feature_registry')} r USING (feature)
       WHERE u.env = @env AND u.user_id = @userId AND u.day_ist > ${SINCE}
       GROUP BY feature, r.display_name, r.category
       ORDER BY 4 DESC -- uses
       `,
      params
    ),
    runQuery(
      `SELECT FORMAT_DATE('%F', day_ist) AS date, SUM(uses) AS uses
       FROM ${t(env, 'daily_user_feature_usage')}
       WHERE env = @env AND user_id = @userId AND day_ist > ${SINCE}
       GROUP BY day_ist`,
      params
    ),
  ]);
  const byDate = new Map(daily.map((r) => [r.date, r.uses]));
  return {
    env,
    days,
    user_id: userId,
    total_uses: features.reduce((n, f) => n + f.uses, 0),
    features,
    daily: lastIstDays(days).map((date) => ({ date, uses: byDate.get(date) ?? 0 })),
  };
}

/** Signed-in users ranked by feature uses in the range (ids only; the route adds profiles). */
export async function getActiveUsers(env, days, limit) {
  const rows = await runQuery(
    `SELECT user_id, SUM(uses) AS uses, COUNT(DISTINCT day_ist) AS active_days,
            COUNT(DISTINCT feature) AS features,
            FORMAT_TIMESTAMP('%FT%TZ', MAX(last_used_at)) AS last_used_at
     FROM ${t(env, 'daily_user_feature_usage')}
     WHERE env = @env AND day_ist > ${SINCE} AND user_id IS NOT NULL
     GROUP BY user_id
     ORDER BY uses DESC, last_used_at DESC
     LIMIT @limit`,
    { env, days, limit }
  );
  return { env, days, users: rows };
}
