# Application Analytics & Log Pipeline Plan (`AppLogger` → `admin-api` → BigQuery → Admin Dashboard)

This document defines the end-to-end architecture, event contract, ingestion pipeline, BigQuery schema, and dashboard analytics for tracking live application usage across the **Flutter mobile app**, **admin-api**, and **Next.js Admin Dashboard**.

> **Core Principle:** We do **not** read or scrape Flutter console output (`print()`, `debugPrint()`, `logcat`, or OS logs). In Play Store release builds, `kDebugMode` / `assert` code is stripped and Android restricts `READ_LOGS` to system/ADB only. Instead, the Flutter app emits **structured application events** via a dedicated `AppLogger` service.

---

## 1. End-to-End Architecture

```mermaid
flowchart LR
    A["Flutter App<br/>(AppLogger + Local Queue)"] -->|"HTTPS POST /ingest/events<br/>(Batched JSON)"| B["admin-api<br/>(Express on Render)"]
    B -->|"Storage Write API (gRPC)<br/>(2 TiB/mo free)"| C["Google BigQuery<br/>(analytics.app_events)"]
    C -->|"Scheduled Daily Rollups<br/>& Partitioned SQL"| D["admin-api<br/>(/admin/analytics/*)"]
    D -->|"Authenticated JSON<br/>(requireAdmin)"| E["Next.js Admin Dashboard<br/>(/admin)"]
```

### Why This Architecture?
1. **Zero Flutter/System Noise:** Only explicit `AppLogger` calls are recorded. Framework warnings, widget rebuild logs, and third-party SDK chatter never enter the pipeline.
2. **Identical in Dev & Play Store:** `AppLogger` is standard Dart code, so Play Store release builds emit the exact same structured events as development builds (tagged with `env: "prod"` vs `"dev"`).
3. **Security:** GCP/BigQuery credentials live **only** on `admin-api` (server-side), never inside the mobile APK/AAB.
4. **Cost Efficiency:** BigQuery's free tier includes **10 GiB/month storage**, **1 TiB/month query scans**, and **2 TiB/month Storage Write API (gRPC) ingestion**.

---

## 2. Flutter Mobile App (`AppLogger`) Specification

### 2.1 Cleaning Up Existing Logs
Before enabling `AppLogger` in production:
1. **Audit all `print()` and `debugPrint()` calls** across the Flutter codebase.
2. **Delete** temporary/noisy debugging prints.
3. **Replace** meaningful business/user-action logs (e.g., `"user opened budget"`, `"payment failed"`) with `AppLogger.track(...)`.
4. **Keep `AppLogger` separate** from `FlutterError.onError` crash reporting so crash stack traces don't pollute product analytics.

### 2.2 What `AppLogger` Captures Automatically
- **App Usage & Timing (Sessions):** Hook into `WidgetsBindingObserver` (`AppLifecycleState.resumed` → emit `session_start`; `AppLifecycleState.paused` / `detached` → emit `session_end` with `duration_ms`).
- **Screen Navigation:** Attach a `NavigatorObserver` (or `GoRouter` observer) to emit `screen_view` on route changes.
- **Explicit Feature Usage:** Call `AppLogger.track(feature: '...', eventName: 'feature_used', properties: {...})` when a user interacts with a feature.

### 2.3 Offline Queue & Batching Rules
To avoid draining battery/data and losing events when offline:
- **Local Persistence:** Store queued events in a lightweight local store (`sqflite`, `hive`, or a local NDJSON file) until acknowledged by the server.
- **Flush Triggers:**
  - Batch reaches **20 events**, OR
  - **30 seconds** have elapsed since the last flush (while app is foregrounded), OR
  - App moves to background (`AppLifecycleState.paused`).
- **Limits & Retries:**
  - Max **100 events per HTTP request**.
  - Retry failed requests with exponential backoff (e.g., 5s → 15s → 60s).
  - Cap offline queue at **5,000 events** (drop oldest if exceeded to protect device storage).
- **Environment Tagging:** Set `env` using `kReleaseMode ? 'prod' : 'dev'` (or disable sending in debug builds unless explicitly testing analytics).

### 2.4 Privacy & Data Hygiene
- **Never** log passwords, auth tokens, full card/bank numbers, or raw personal messages inside `properties`.
- Use `user_id` (the Supabase user UUID) to identify users; join with user profile details on the backend/dashboard when needed.

---

## 3. Event Contract (Mobile ↔ `admin-api` ↔ BigQuery)

### 3.1 HTTP Ingestion Endpoint
- **Method & Path:** `POST /ingest/events`
- **Headers:**
  - `Content-Type: application/json`
  - `X-App-Key: <INGEST_APP_KEY>` *(shared app ingestion key; optionally also `Authorization: Bearer <supabase_jwt>` when the user is logged in)*

### 3.2 Request Body Schema
```json
{
  "batch_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "events": [
    {
      "event_id": "550e8400-e29b-41d4-a716-446655440000",
      "timestamp": "2026-12-04T10:30:00.123Z",
      "user_id": "a1b2c3d4-0000-0000-0000-000000000001",
      "anonymous_id": "install-f47ac10b-58cc-4372-a567-0e02b2c3d479",
      "session_id": "sess-7c9e6679-7425-40de-944b-e07fc1f90ae7",
      "event_name": "feature_used",
      "feature": "budget_tracker",
      "screen": "/budget/create",
      "platform": "android",
      "app_version": "1.4.2+42",
      "env": "prod",
      "duration_ms": null,
      "properties": {
        "category": "food",
        "method": "manual"
      }
    }
  ]
}
```

### 3.3 Field Definitions
| Field | Type | Required | Description |
| :--- | :--- | :---: | :--- |
| `batch_id` | `string (UUID)` | Yes | Unique ID for the HTTP batch (for tracing/idempotency). |
| `event_id` | `string (UUID)` | Yes | Unique ID per event generated on the client. |
| `timestamp` | `string (ISO-8601 UTC)` | Yes | Exact UTC time the event occurred on the device. |
| `user_id` | `string \| null` | No | Authenticated Supabase user ID (`null` before login). |
| `anonymous_id` | `string` | Yes | Persistent per-install UUID generated on first app launch. |
| `session_id` | `string` | Yes | UUID generated on each `session_start` (foreground). |
| `event_name` | `string` | Yes | Canonical event type (see Section 3.4). |
| `feature` | `string \| null` | No | Canonical `snake_case` feature key (see Section 3.5). |
| `screen` | `string \| null` | No | Route/screen name where the event occurred. |
| `platform` | `string` | Yes | `"android"`, `"ios"`, or `"web"`. |
| `app_version` | `string` | Yes | Semantic version + build number (e.g. `"1.4.2+42"`). |
| `env` | `string` | Yes | `"prod"` (Play Store/App Store) or `"dev"` (local/debug). |
| `duration_ms` | `integer \| null` | No | Duration in ms (used on `session_end` or timed flows). |
| `properties` | `object` | No | Flat key-value metadata (max **4 KB** serialized). |

### 3.4 Canonical `event_name` Values
Keep `event_name` standardized so SQL queries stay simple:
- `session_start` — App opened / brought to foreground.
- `session_end` — App moved to background / closed (include `duration_ms`).
- `screen_view` — User navigated to a screen (`screen` required).
- `feature_used` — User interacted with a specific feature (`feature` required).
- `action_completed` — Key conversion/action succeeded (e.g., purchase, export, goal created).
- `app_error` — Handled application-level error (error code/message only, no sensitive payloads).

### 3.5 Canonical Feature Registry (For Unused-Feature Detection)
To detect **which features are NOT being used at all**, both the mobile app and `admin-api` must share a canonical list of `feature` keys (e.g., stored in a config table or JSON file):
- Example keys: `auth_login`, `budget_tracker`, `expense_entry`, `analytics_charts`, `savings_goals`, `bill_reminders`, `export_report`, `profile_settings`, etc.
- **Rule:** Every `feature_used` event must use one of these exact `snake_case` keys.

### 3.6 Server Responses
- `202 Accepted`: `{ "accepted": 20, "rejected": 0 }` — Client deletes these events from its local queue.
- `400 Bad Request`: Malformed JSON or missing required fields (client should drop/quarantine invalid batch rather than infinite-retry).
- `401 Unauthorized`: Invalid `X-App-Key`.
- `413 Payload Too Large`: Batch exceeds 100 events or 256 KB.
- `429 Too Many Requests` / `5xx`: Client keeps batch in local queue and retries with backoff.

---

## 4. Server Ingestion (`admin-api` → Google BigQuery)

### 4.1 Route & Middleware Design in `admin-api`
- Mount a dedicated router in `admin-api/src/server.js`: `app.use('/ingest', ingestRouter);`
  - **Important:** Keep `/ingest` separate from `/admin` (`requireAdmin`), because `/ingest` is called by mobile app users, not admin dashboard users.
- **Protection on `/ingest/events`:**
  - Verify `X-App-Key` against `process.env.INGEST_APP_KEY`.
  - Enforce body size limit (`express.json({ limit: '256kb' })`).
  - Add per-IP rate limiting to prevent abuse.
  - Validate each event against the Section 3.3 contract; coerce/clamp `timestamp` if clock skew is extreme.

### 4.2 Streaming to BigQuery (Storage Write API)
- Use **`@google-cloud/bigquery-storage`** (gRPC Storage Write API), **not** legacy `tabledata.insertAll`:
  - **2 TiB/month free** ingestion (vs. immediate per-200-MiB billing + 1 KB/row minimum on legacy streaming).
- **Environment Variables (`admin-api/.env` & Render):**
  - `GCP_PROJECT_ID`
  - `BIGQUERY_DATASET=analytics`
  - `BIGQUERY_TABLE=app_events`
  - `GOOGLE_APPLICATION_CREDENTIALS_JSON` (Service Account JSON with *BigQuery Data Editor* + *BigQuery Job User* roles)
  - `INGEST_APP_KEY`

---

## 5. Google BigQuery Schema & Cost Optimization

### 5.1 Table DDL (`analytics.app_events`)
```sql
CREATE SCHEMA IF NOT EXISTS analytics;

CREATE TABLE IF NOT EXISTS analytics.app_events (
  event_id STRING NOT NULL,
  timestamp TIMESTAMP NOT NULL,
  user_id STRING,
  anonymous_id STRING NOT NULL,
  session_id STRING NOT NULL,
  event_name STRING NOT NULL,
  feature STRING,
  screen STRING,
  platform STRING NOT NULL,
  app_version STRING NOT NULL,
  env STRING NOT NULL,
  duration_ms INT64,
  properties JSON
)
PARTITION BY DATE(timestamp)
CLUSTER BY env, feature, user_id, event_name
OPTIONS (
  description = 'Application-level usage events from Flutter and Web clients'
);
```

### 5.2 Cost-Control Rules (Stay Inside Free Tier)
1. **Always filter by `DATE(timestamp)`** in every query so BigQuery only scans the requested date range.
2. **Filter `env = 'prod'`** in all admin dashboard queries.
3. **Never run `SELECT *`**—only select the columns needed for the chart/table.
4. **Daily Summary Rollup (Recommended):** Run a BigQuery Scheduled Query every hour/night to populate small summary tables (`analytics.daily_feature_usage`, `analytics.daily_user_activity`) in **IST (`Asia/Kolkata`)**—matching `admin-api`'s existing IST day boundary convention. The Admin Dashboard reads these tiny summary tables instead of scanning raw events on every page load.
5. **Long-Term Storage & TTL:** Partitions untouched for 90 days automatically drop 50% in storage price. Optionally set `partition_expiration_days = 365` on raw `app_events` while keeping summary tables forever.
6. **Billing Guardrail:** Set `maximumBytesBilled` on BigQuery query calls in `admin-api` and a GCP budget alert (e.g., \$5/month).

---

## 6. Analytics & Admin Dashboard Views

All analytics endpoints live under `admin-api` (`/admin/analytics/*`, protected by `requireAdmin`) and power the Next.js `/admin` dashboard.

### 6.1 Key Questions Answered & Example BigQuery SQL

#### A. Is a user actively using the app? (DAU / WAU / MAU & Active Users)
```sql
SELECT
  DATE(timestamp, 'Asia/Kolkata') AS day_ist,
  COUNT(DISTINCT COALESCE(user_id, anonymous_id)) AS active_users,
  COUNT(DISTINCT session_id) AS total_sessions
FROM `analytics.app_events`
WHERE env = 'prod'
  AND DATE(timestamp) >= DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 30 DAY)
GROUP BY day_ist
ORDER BY day_ist DESC;
```

#### B. When do users use the app? (Hour-of-Day × Day-of-Week Heatmap in IST)
```sql
SELECT
  EXTRACT(DAYOFWEEK FROM DATETIME(timestamp, 'Asia/Kolkata')) AS day_of_week, -- 1=Sun..7=Sat
  EXTRACT(HOUR FROM DATETIME(timestamp, 'Asia/Kolkata')) AS hour_ist,         -- 0..23
  COUNT(DISTINCT session_id) AS sessions,
  COUNT(*) AS events
FROM `analytics.app_events`
WHERE env = 'prod'
  AND event_name = 'session_start'
  AND DATE(timestamp) >= DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 30 DAY)
GROUP BY day_of_week, hour_ist
ORDER BY day_of_week, hour_ist;
```

#### C. Which feature is being used, and by which user?
```sql
-- Top features overall + unique users per feature
SELECT
  feature,
  COUNT(*) AS total_uses,
  COUNT(DISTINCT COALESCE(user_id, anonymous_id)) AS unique_users
FROM `analytics.app_events`
WHERE env = 'prod'
  AND event_name = 'feature_used'
  AND feature IS NOT NULL
  AND DATE(timestamp) >= DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 30 DAY)
GROUP BY feature
ORDER BY total_uses DESC;

-- Per-user feature breakdown (for a selected user_id or top users table)
SELECT
  user_id,
  feature,
  COUNT(*) AS uses,
  MAX(timestamp) AS last_used_at
FROM `analytics.app_events`
WHERE env = 'prod'
  AND user_id IS NOT NULL
  AND event_name = 'feature_used'
  AND DATE(timestamp) >= DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 30 DAY)
GROUP BY user_id, feature
ORDER BY uses DESC;
```

#### D. Which features are NOT being used at all?
Maintain a reference table `analytics.feature_registry (feature STRING, display_name STRING, category STRING)` (or a static array in `admin-api`) and `LEFT JOIN` against usage:
```sql
SELECT
  r.feature,
  r.display_name,
  COALESCE(u.total_uses, 0) AS total_uses,
  COALESCE(u.unique_users, 0) AS unique_users
FROM `analytics.feature_registry` r
LEFT JOIN (
  SELECT
    feature,
    COUNT(*) AS total_uses,
    COUNT(DISTINCT COALESCE(user_id, anonymous_id)) AS unique_users
  FROM `analytics.app_events`
  WHERE env = 'prod'
    AND event_name = 'feature_used'
    AND DATE(timestamp) >= DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 30 DAY)
  GROUP BY feature
) u
  ON r.feature = u.feature
WHERE COALESCE(u.total_uses, 0) = 0
ORDER BY r.display_name;
```

#### E. Average Session Duration
```sql
SELECT
  DATE(timestamp, 'Asia/Kolkata') AS day_ist,
  ROUND(AVG(duration_ms) / 1000, 1) AS avg_session_seconds
FROM `analytics.app_events`
WHERE env = 'prod'
  AND event_name = 'session_end'
  AND duration_ms BETWEEN 1000 AND 7200000 -- filter outliers (1s to 2h)
  AND DATE(timestamp) >= DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 30 DAY)
GROUP BY day_ist
ORDER BY day_ist DESC;
```

### 6.2 Proposed Admin Dashboard Sections (`/admin`)
1. **Engagement Overview:** DAU / WAU / MAU cards, Stickiness (`DAU / MAU`), Average Session Duration.
2. **Peak Usage Heatmap:** 7×24 grid (IST) showing when users are active.
3. **Feature Adoption Leaderboard:** Bar chart + table of most-used features, unique users per feature, and trend vs. previous period.
4. **Unused / Cold Features Panel:** Highlighted list of features from the registry with **0** (or near-zero) usage in the last 7/30 days.
5. **User Activity Explorer:** Search/filter by `user_id` (linked to Supabase `user_profiles`) to see which features that user uses, last active time, and session history.

---

## 7. Phased Rollout Checklist

### Phase 1: Cloud & Backend Setup (`admin-api`)
- [ ] Create GCP project, enable BigQuery API & BigQuery Storage Write API.
- [ ] Create `analytics.app_events` (partitioned & clustered) and `analytics.feature_registry`.
- [ ] Create Service Account with BigQuery permissions and add credentials to `admin-api` `.env` / Render.
- [ ] Implement `POST /ingest/events` in `admin-api` with `X-App-Key` auth, validation, and Storage Write API streaming.

### Phase 2: Flutter Mobile App (`AppLogger`)
- [ ] Audit and clean existing `print()` / `debugPrint()` logs.
- [ ] Implement `AppLogger` with local offline queue, 20-event / 30s batching, and background flush.
- [ ] Wire `WidgetsBindingObserver` (`session_start`/`session_end`) and `NavigatorObserver` (`screen_view`).
- [ ] Instrument key features with `AppLogger.track(feature: ..., eventName: 'feature_used')` using the canonical feature registry.
- [ ] Verify `env: "dev"` events flow end-to-end into BigQuery before shipping a Play Store build.

### Phase 3: Analytics & Dashboard (`admin-api` + Next.js)
- [ ] Add `/admin/analytics/*` endpoints in `admin-api` (with `maximumBytesBilled` guardrails).
- [ ] Set up BigQuery scheduled daily rollup queries for fast dashboard loads.
- [ ] Build the analytics charts, heatmap, unused-features panel, and per-user breakdown in the Next.js `/admin` UI.
