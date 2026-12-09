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

const FEATURE_FUNNEL_META = [
  { feature: 'bills_subscriptions', display_name: 'Bills & Subscriptions' },
  { feature: 'loan_tracker', display_name: 'Loans' },
  { feature: 'goals', display_name: 'Goals' },
  { feature: 'digital_gold_buy', display_name: 'Buy Digital Gold' },
  { feature: 'digital_gold_sell', display_name: 'Sell Digital Gold' },
  { feature: 'gold_redeem', display_name: 'Redeem Gold' },
  { feature: 'split_bill', display_name: 'Split Bill' },
  { feature: 'transaction_add', display_name: 'Expense & Income Tracking' },
  { feature: 'chatbot', display_name: 'AI Chatbot' },
  { feature: 'stock_analysis', display_name: 'Stock Analysis' },
  { feature: 'gifts', display_name: 'Gifts (Hubble)' },
  { feature: 'credit_cards', display_name: 'Credit Cards' },
  { feature: 'stories', display_name: 'Stories & News' },
  { feature: 'calculators', display_name: 'Calculators' },
];

/**
 * Per-feature funnel steps (entered -> mid-way -> completed) + outcome/error breakdown
 * inferred directly from raw app_events (partition-filtered, cached 10 min by route).
 */
export async function getFeatureFunnels(env, days) {
  const [stepRows, outcomeRows, errorRows] = await Promise.all([
    runQuery(
      `WITH base AS (
         SELECT
           COALESCE(user_id, anonymous_id) AS actor_id,
           event_name,
           feature,
           screen,
           JSON_VALUE(properties, '$.action') AS action,
           JSON_VALUE(properties, '$.outcome') AS outcome,
           JSON_VALUE(properties, '$.entry_point') AS entry_point,
           JSON_VALUE(properties, '$.report_type') AS report_type,
           JSON_VALUE(properties, '$.source_screen') AS source_screen
         FROM ${t(env, 'app_events')}
         WHERE env = @env
           AND DATE(timestamp) >= ${SINCE}
       ),
       steps AS (
         -- Bills & Subscriptions
         SELECT 'bills_subscriptions' AS feature, 1 AS step, 'Opened Bills' AS label, actor_id FROM base WHERE screen = '/bills'
         UNION ALL
         SELECT 'bills_subscriptions', 2, 'Opened Add / Detail', actor_id FROM base WHERE screen IN ('/bills/add', '/bills/detail', '/bills/one_time_detail')
         UNION ALL
         SELECT 'bills_subscriptions', 3, 'Saved / Paid / Edited Bill', actor_id FROM base
           WHERE (event_name = 'action_completed' AND action = 'bill_added')
              OR (feature = 'bills_subscriptions' AND action IN ('added_one_time', 'added_recurring', 'paid', 'edited'))

         -- Loans
         UNION ALL
         SELECT 'loan_tracker', 1, 'Opened Loans', actor_id FROM base WHERE screen = '/loans'
         UNION ALL
         SELECT 'loan_tracker', 2, 'Started Add / Analyze / Calc', actor_id FROM base
           WHERE screen IN ('/loans/analyze', '/loans/calculate', '/loans/amortization')
              OR (feature = 'loan_tracker' AND action = 'add_started')
              OR feature = 'loan_analysis'
         UNION ALL
         SELECT 'loan_tracker', 3, 'Saved Loan / Paid EMI', actor_id FROM base
           WHERE (event_name = 'action_completed' AND action = 'loan_added')
              OR (feature = 'loan_tracker' AND action IN ('emi_paid', 'emi_paid_quick'))

         -- Goals
         UNION ALL
         SELECT 'goals', 1, 'Opened Goals', actor_id FROM base WHERE screen = '/goals'
         UNION ALL
         SELECT 'goals', 2, 'Opened Add / Detail', actor_id FROM base WHERE screen IN ('/goals/add', '/goals/detail')
         UNION ALL
         SELECT 'goals', 3, 'Created / Invested in Goal', actor_id FROM base
           WHERE (event_name = 'action_completed' AND action IN ('goal_created', 'goal_invested'))
              OR (feature = 'goals' AND action = 'quick_contributed')

         -- Buy Digital Gold
         UNION ALL
         SELECT 'digital_gold_buy', 1, 'Opened Gold / Buy', actor_id FROM base WHERE screen IN ('/gold', '/gold/savings', '/gold/buy')
         UNION ALL
         SELECT 'digital_gold_buy', 2, 'Started Payment', actor_id FROM base WHERE feature = 'digital_gold_buy' AND source_screen IS NOT NULL
         UNION ALL
         SELECT 'digital_gold_buy', 3, 'Completed Purchase', actor_id FROM base WHERE event_name = 'action_completed' AND action = 'gold_bought'

         -- Sell Digital Gold
         UNION ALL
         SELECT 'digital_gold_sell', 1, 'Opened Sell Gold', actor_id FROM base WHERE screen IN ('/gold', '/gold/sell')
         UNION ALL
         SELECT 'digital_gold_sell', 2, 'Initiated Sell', actor_id FROM base WHERE feature = 'digital_gold_sell' AND source_screen IS NOT NULL
         UNION ALL
         SELECT 'digital_gold_sell', 3, 'Completed Sale', actor_id FROM base WHERE event_name = 'action_completed' AND action = 'gold_sold'

         -- Redeem Gold
         UNION ALL
         SELECT 'gold_redeem', 1, 'Opened Redeem', actor_id FROM base WHERE screen IN ('/gold/redeem_orders', '/gold/redeem_checkout')
         UNION ALL
         SELECT 'gold_redeem', 2, 'Started Checkout', actor_id FROM base WHERE feature = 'gold_redeem' AND action = 'checkout_started'
         UNION ALL
         SELECT 'gold_redeem', 3, 'Order Confirmed', actor_id FROM base WHERE event_name = 'action_completed' AND action = 'gold_redeem_ordered'

         -- Split Bill
         UNION ALL
         SELECT 'split_bill', 1, 'Opened Split', actor_id FROM base WHERE screen = '/split'
         UNION ALL
         SELECT 'split_bill', 2, 'Custom / Scan / Preview', actor_id FROM base
           WHERE screen IN ('/split/custom', '/split/preview') OR feature IN ('split_bill_scan', 'split_group')
         UNION ALL
         SELECT 'split_bill', 3, 'Created Split', actor_id FROM base WHERE event_name = 'action_completed' AND action = 'split_created'
         UNION ALL
         SELECT 'split_bill', 4, 'Settled Split', actor_id FROM base WHERE event_name = 'action_completed' AND action = 'split_settled'

         -- Expense & Income Tracking
         UNION ALL
         SELECT 'transaction_add', 1, 'Opened Track', actor_id FROM base WHERE screen = '/tab/track'
         UNION ALL
         SELECT 'transaction_add', 2, 'Switched Graph / Calendar', actor_id FROM base WHERE feature = 'track_view_switch'
         UNION ALL
         SELECT 'transaction_add', 3, 'Added Transaction', actor_id FROM base WHERE event_name = 'action_completed' AND action = 'transaction_added'

         -- AI Chatbot
         UNION ALL
         SELECT 'chatbot', 1, 'Opened AI Tab', actor_id FROM base WHERE screen = '/tab/ai'
         UNION ALL
         SELECT 'chatbot', 2, 'Sent First Message', actor_id FROM base WHERE feature = 'chatbot' AND action = 'message_sent'
         UNION ALL
         SELECT 'chatbot', 3, 'Continued Chat / History', actor_id FROM base
           WHERE feature = 'chatbot' AND (entry_point = 'chat' OR action IN ('new_chat', 'history_opened'))

         -- Stock Analysis
         UNION ALL
         SELECT 'stock_analysis', 1, 'Entered Stock Hub', actor_id FROM base WHERE feature = 'stock_analysis' AND entry_point = 'ai_welcome'
         UNION ALL
         SELECT 'stock_analysis', 2, 'Explored Stocks / Watchlist', actor_id FROM base
           WHERE screen IN ('/ai/market_collection', '/ai/stock_detail')
              OR feature = 'stock_watchlist'
              OR (feature = 'stock_analysis' AND entry_point LIKE 'hub_%')
         UNION ALL
         SELECT 'stock_analysis', 3, 'Generated Stock Report', actor_id FROM base
           WHERE feature = 'stock_analysis' AND report_type = 'stock_report'

         -- Gifts (Hubble)
         UNION ALL
         SELECT 'gifts', 1, 'Opened Gifts Tab', actor_id FROM base WHERE screen = '/tab/gifts'
         UNION ALL
         SELECT 'gifts', 2, 'Browsed / Selected Card', actor_id FROM base
           WHERE feature = 'gifts' AND action IN ('loaded', 'offer_viewed', 'click_get_this_card')
         UNION ALL
         SELECT 'gifts', 3, 'Initiated Payment', actor_id FROM base
           WHERE feature = 'gifts' AND action IN ('payment_initiated', 'external_payment_opened', 'payment_upi_intent_triggered')
         UNION ALL
         SELECT 'gifts', 4, 'Purchased Gift', actor_id FROM base WHERE event_name = 'action_completed' AND action = 'gift_purchased'

         -- Credit Cards
         UNION ALL
         SELECT 'credit_cards', 1, 'Opened Categories', actor_id FROM base WHERE screen = '/credit_cards/categories'
         UNION ALL
         SELECT 'credit_cards', 2, 'Viewed / Filtered Cards', actor_id FROM base
           WHERE screen = '/credit_cards' OR (feature = 'credit_cards' AND action = 'filtered')
         UNION ALL
         SELECT 'credit_cards', 3, 'Tapped Apply Now', actor_id FROM base WHERE feature = 'credit_cards' AND action = 'apply_clicked'

         -- Stories & News
         UNION ALL
         SELECT 'stories', 1, 'Opened Stories / News', actor_id FROM base
           WHERE screen IN ('/profile/stories', '/news/reader') OR (feature = 'stories' AND action = 'opened')
         UNION ALL
         SELECT 'stories', 2, 'Completed Story / Read More', actor_id FROM base
           WHERE feature = 'stories' AND action IN ('completed', 'article_opened')
         UNION ALL
         SELECT 'stories', 3, 'Bookmarked / Shared News', actor_id FROM base
           WHERE feature = 'news' AND action IN ('bookmarked', 'shared')

         -- Calculators
         UNION ALL
         SELECT 'calculators', 1, 'Opened Calculators', actor_id FROM base WHERE screen = '/calculators'
         UNION ALL
         SELECT 'calculators', 2, 'Ran Calculator', actor_id FROM base WHERE feature = 'calculators'
       )
       SELECT feature, step, label, COUNT(DISTINCT actor_id) AS users, COUNT(*) AS events
       FROM steps
       GROUP BY feature, step, label
       ORDER BY feature, step`,
      { env, days }
    ),
    runQuery(
      `SELECT
         feature,
         JSON_VALUE(properties, '$.outcome') AS outcome,
         COUNT(*) AS count
       FROM ${t(env, 'app_events')}
       WHERE env = @env
         AND DATE(timestamp) >= ${SINCE}
         AND feature IS NOT NULL
         AND JSON_VALUE(properties, '$.outcome') IS NOT NULL
       GROUP BY feature, outcome`,
      { env, days }
    ),
    runQuery(
      `SELECT
         JSON_VALUE(properties, '$.feature_area') AS area,
         COUNT(*) AS count
       FROM ${t(env, 'app_events')}
       WHERE env = @env
         AND DATE(timestamp) >= ${SINCE}
         AND event_name = 'app_error'
         AND JSON_VALUE(properties, '$.feature_area') IS NOT NULL
       GROUP BY area`,
      { env, days }
    ),
  ]);

  const ERROR_AREA_MAP = {
    bills: 'bills_subscriptions',
    loans: 'loan_tracker',
    goals: 'goals',
    gold: 'digital_gold_buy',
    tracking: 'transaction_add',
    ai: 'chatbot',
    gifts: 'gifts',
    split: 'split_bill',
  };

  const stepsByFeature = new Map();
  for (const r of stepRows) {
    const list = stepsByFeature.get(r.feature) ?? [];
    list.push({ step: r.step, label: r.label, users: r.users, events: r.events });
    stepsByFeature.set(r.feature, list);
  }

  const outcomesByFeature = new Map();
  for (const r of outcomeRows) {
    const list = outcomesByFeature.get(r.feature) ?? [];
    list.push({ outcome: r.outcome, count: r.count });
    outcomesByFeature.set(r.feature, list);
  }

  const errorsByFeature = new Map();
  for (const r of errorRows) {
    const feat = ERROR_AREA_MAP[r.area];
    if (feat) errorsByFeature.set(feat, (errorsByFeature.get(feat) ?? 0) + r.count);
  }

  const features = FEATURE_FUNNEL_META.map((meta) => {
    const steps = (stepsByFeature.get(meta.feature) ?? []).sort((a, b) => a.step - b.step);
    const entered = steps.length ? Math.max(...steps.map((s) => s.users)) : 0;
    const firstUsers = steps[0]?.users ?? 0;
    const baseEntered = firstUsers || entered;
    const lastUsers = steps.length ? steps[steps.length - 1].users : 0;
    const completed = Math.min(baseEntered, lastUsers);
    const completionPct = baseEntered > 0 ? Math.round((completed / baseEntered) * 100) : null;
    const dropoffPct = completionPct !== null ? 100 - completionPct : null;

    let biggestDrop = null;
    for (let i = 1; i < steps.length; i++) {
      const prev = steps[i - 1].users;
      const curr = steps[i].users;
      if (prev > curr) {
        const lost = prev - curr;
        const pct = Math.round((lost / prev) * 100);
        if (!biggestDrop || lost > biggestDrop.lost) {
          biggestDrop = { from: steps[i - 1].label, to: steps[i].label, lost, pct };
        }
      }
    }

    return {
      feature: meta.feature,
      display_name: meta.display_name,
      entered_users: baseEntered,
      completed_users: completed,
      completion_pct: completionPct,
      dropoff_pct: dropoffPct,
      biggest_dropoff: biggestDrop,
      steps,
      outcomes: (outcomesByFeature.get(meta.feature) ?? []).sort((a, b) => b.count - a.count),
      errors: errorsByFeature.get(meta.feature) ?? 0,
    };
  });

  return { env, days, features };
}
