# Application Analytics & Log Pipeline Plan (`AppLogger` → Ingest Service → BigQuery → Admin Dashboard)

> **Copy note:** the master copy of this file lives in the app repo (`broke_no_more`, branch `staging_phase2_2.0.3`). This copy in `brokenomore-web` was synced on 2026-12-08 after Step 10 part 1 staging setup (A–H, J). Relative links (`analytics/…`, `lib/…`, `analytics_ingest/…`) point into the app repo; `admin-api/…` paths are in this repo. Edit the master and copy it here, not the other way round.

This document defines the end-to-end architecture, event contract, ingestion pipeline, BigQuery schema, and dashboard analytics for tracking live application usage across the **Flutter mobile app**, a dedicated **analytics ingest service on GCP**, **admin-api**, and the **Next.js Admin Dashboard**.

> **Core Principle:** We do **not** read or scrape Flutter console output (`print()`, `debugPrint()`, `logcat`, or OS logs). In Play Store release builds, `kDebugMode` / `assert` code is stripped and Android restricts `READ_LOGS` to system/ADB only. Instead, the Flutter app emits **structured application events** via a dedicated `AppLogger` service.

> **Data Principle:** BigQuery stores **events only**. No names, phone numbers, emails, PAN, addresses, bank/card details, IP addresses, or any other profile fields are ever written to BigQuery. The only identifiers stored are the Supabase `user_id` (UUID) and a per-install `anonymous_id`. Profile details are joined **at read time** in `admin-api` for the admin UI and are never persisted in the analytics dataset.

---

## ▶ Implementation Progress (read this first when resuming)

This section is the living status of the rollout. **Update it at the end of every completed step.**

### ⏩ RESUME HERE (status 2026-12-08)
- **Steps 1–7 complete, committed, and pushed on `staging_phase2_2.0.3`** (latest `da625699`; staging deployed). `05_create_rollups_staging.sql` and `06_rollup_3day_staging.sql` are run and scheduled (`analytics_staging_rollup_3h`, `asia-south1`).
- **Step 8 done 2026-12-08:** admin-api on Cloud Run (`https://admin-api-448142641323.asia-south1.run.app`, runs as `admin-api-analytics`, no key; org policy blocks SA keys). Render deleted. Vercel build now uses the Cloud Run URL (verified in the live JS). Auto-deploy: Cloud Build trigger `admin-api-main` (global) on push to `brokenomore-web` `main` touching `admin-api/**`. Committed + pushed: `brokenomore-web` `67f6662`, this repo `937e54c3`. First auto-deploy confirmed (checklist O). **Next: Step 9** (admin dashboard analytics UI + User Activity Explorer audit table).
- **Step 9 deployed 2026-12-08** (`brokenomore-web` `49e300c`: `/admin/analytics` page, Explorer, audit log; this repo `9adfb8aa`). `admin_audit_log` created in **prod** Supabase (checklist A; staging Supabase doesn't need it: admin-api only talks to prod). Live checks C–I **all passed** (reported 2026-12-08). **Step 9 done.**
- **Step 10 part 1 code written 2026-12-08 (not committed):** account-deletion purge = migration `120_analytics_deletion_queue.sql` (trigger on `auth.users` delete → `analytics_deletion_queue`) + daily Cloud Run Job `analytics-purge-staging` (`analytics_purge/`), pushed `abd70b1f`. Staging setup A–H + J done 2026-12-08 (job deployed, dry run OK, daily 04:30 IST schedule enabled). Checklist I started 2026-12-08: throwaway account deleted, queued in `analytics_deletion_queue`, and BigQuery confirmed **318** rows in `analytics_staging.app_events`. **Next:** ≥ 2 h `dry-run` + `deploy.sh logs` check after the first scheduled run (`2026-12-09 04:30 IST`), ≥ 48 h purge verification (`run` / `logs` + count = 0), then part 2 (Privacy Policy in `app/privacy`), then part 3 (Play Data Safety / iOS privacy answers).
- **How testing works:** the user runs the module's steps on a staging build (`flutter run --dart-define-from-file=env/staging.json`), presses Home to flush, runs the module's BigQuery query (location asia-south1) and pastes the result. Check the expected rows from the module's Events table, one session, `has_user = true`, and no personal data. Then tick the module in the test plan and give the next module's steps and query (T6 filter is in the test plan table).
- **Open points:**
  1. T2: auto-pay showed `autopay_on`/`autopay_off` twice within 2 s. Ask the user whether they toggled 4 times; if not, check for a double fire in `bill_detail.dart` `_toggleAutoPay`.
  2. T8 Gifts: Hubble event names and volume confirmed 2026-12-07 (see test plan). Only `payment_success` (→ `gift_purchased`) is unconfirmed: needs a real purchase.
  3. ~~Step 7 rollups: `action_completed` rows have `feature = NULL`. Map action → feature in the rollup SQL.~~ ✅ Done in `06_rollup_3day_staging.sql` (`resolved_feature`).
  4. A successful transaction delete is not tracked (no registry feature fits; needs a registry change + ingest redeploy).
- **No ingest redeploy is needed for Step 6:** every feature, property and action used already exists in registry v1 (checked 2026-12-07).
- Working style the user wants: one module at a time, stop and report after each, trace the **current** flow on this branch before instrumenting (skip disabled or unreachable pages), keep replies concise.

### Working rules
- All work happens on branch **`staging_phase2_2.0.3`** (a push there redeploys the **staging** backend; a push to `devang` redeploys **prod**). The backend build only packages `chatbot_backend/`, so `analytics/` and `analytics_ingest/` never change the backend image.
- **One step at a time.** Each step is reviewed (and ideally committed) before the next starts.
- **No local `gcloud`.** GCP work is done in **Cloud Shell** (scripts in the repo) or the **GCP Console** (click-paths listed in the step). SQL is pasted into **BigQuery → Query editor**.
- A **notifications task runs in parallel on the same branch** with periodic pulls. Before each step: check `git status` / `git log`. Edits stay additive (one-line `AppLogger` calls, route names); no reformatting of surrounding code. Files the notifications work touches (e.g. `dashboard.dart`, notification widgets/services) are instrumented **last**.

### Decisions log
| Date | Decision |
| :-- | :-- |
| 2026-12-05 | Ingest is a **separate Cloud Run service `analytics-ingest`**, written in **Node.js** (matches the Node admin website / `admin-api`; Node's BigQuery Storage Write client has a JSON writer, Python needs protobuf schemas). Feature routes in the main backend stay untouched. |
| 2026-12-05 | **Staging ingest is called on its Cloud Run `run.app` URL directly** (no Kong staging route: avoids redeploying the prod gateway). Protected by JWT + app key + a low `max-instances`. Prod goes through `api.brokenomore.in/ingest`. |
| 2026-12-05 | **Rollups run every 3 hours** (≈ 0.5 TB/month scanned, inside the 1 TiB free tier). Dashboard can lag by up to 3 h. |
| 2026-12-05 | **BigQuery has never been set up** in the GCP project → Step 2 starts from zero (APIs, budget, datasets). |
| 2026-12-05 | Code lives in this repo: `analytics/` (registry, SQL) and `analytics_ingest/` (service + Cloud Shell deploy script). |
| 2026-12-08 | **Analytics UI lives on its own page `/admin/analytics` ("Advanced analytics")**, not on `/admin/dashboard` (user's call after part 1 was first put on the dashboard). All admin pages now share one sidebar (`components/admin/AdminSidebar.tsx`). |
| 2026-12-08 | **Audit log = Supabase table `public.admin_audit_log` in the prod project** admin-api already uses (service role; RLS on, no policies, append-only trigger). Not BigQuery: admin-api only has read access there, and the log is admin data, not app events. **Fail closed:** if the audit row can't be written, the Explorer returns no data (`503`). Listing the most active users is audited too, and loads only on click. |
| 2026-12-08 | **Account-deletion purge = DB trigger + queue + daily Cloud Run Job.** A trigger on `auth.users` DELETE writes the id to `public.analytics_deletion_queue` (catches in-app `delete_user_account()` and manual deletions after a `/delete-account` email; `delete_user_account()` unchanged). Job `analytics-purge-<env>` (own SA `analytics-purge`: `bigquery.jobUser` + `dataEditor` on its dataset only; Supabase key in Secret Manager) runs daily 04:30 IST. Not in admin-api (read-only, browser-facing) nor analytics-ingest (public ingress, no Supabase key). |
| 2026-12-08 | **Purge waits 48 h after deletion**: rows still in the BigQuery streaming buffer can't be deleted by DML, and the rollups rebuild the last 3 days. Signed-out rows from the user's installs (`user_id IS NULL`, same `anonymous_id`) are deleted too, so pre-login activity can't be linked back. |
| 2026-12-08 | **`admin-api` moves from Render to Cloud Run** (`admin-api`, `asia-south1`, runs as `admin-api-analytics`). Reason: org policy `iam.disableServiceAccountKeyCreation` blocks SA keys; on Cloud Run BigQuery uses the runtime identity, so no key exists. Supabase service-role key → Secret Manager. Also removes Render free-plan cold starts. |

### Steps
| # | Step | Where | Status |
| :-- | :-- | :-- | :-- |
| 1 | Contract: `analytics/feature_registry.json`, route naming convention (Section 2.5), this progress section | Repo | ✅ Done 2026-12-05 |
| 2 | BigQuery setup from zero (staging): APIs, budget alert, `analytics_staging` dataset, tables, `analytics-ingest` service account, test row | Console + SQL | ✅ Done 2026-12-05 |
| 3 | `analytics-ingest` service (Node.js) + Cloud Shell deploy script, deployed to staging | Repo + Cloud Shell | ✅ Done 2026-12-05 |
| 4 | Flutter `AppLogger` core (Hive queue, 30-min sessions, flush/retry, JWT, env). Started from the splash screen, no feature calls yet | App | ✅ Done 2026-12-05 |
| 5 | `AnalyticsNavigatorObserver` in `main.dart`; optional `name` on `slideFromRight` / `noTransitionRoute`; tab-switch screen views | App | ✅ Done 2026-12-05 |
| 6 | Instrument feature modules **one per sub-step** (route names + `track()` calls + that module's `print()` cleanup). Verify Razorpay / Digio round-trip = one session | App | ✅ Done 2026-12-07 — all modules (6a–6i) & device tests (T1–T11) passed; ready to commit |
| 7 | Rollup tables + scheduled queries (every 3 h, dedupe, IST, 3-day rebuild) | SQL + Console | ✅ Done 2026-12-08 (`analytics_staging`, 3-h schedule active) |
| 8 | `admin-api` read-only SA + `/admin/analytics/*` endpoints (admin-api → Cloud Run) | Other repo + Cloud Shell | ✅ Done 2026-12-08 (Cloud Run live, 5 endpoints 200 on staging, Render deleted, auto-deploy on push to `main`) |
| 9 | Admin dashboard sections + User Activity Explorer audit log | Other repo | ✅ Done 2026-12-08 (`/admin/analytics`, audit table in prod Supabase, live checks C–I passed) |
| 10 | Privacy: account-deletion purge job, Privacy Policy, Play Data Safety / iOS privacy | Supabase + Cloud Shell + website + stores | 🟡 Part 1 (purge job) written 2026-12-08, awaiting staging setup; parts 2–3 next |
| 11 | Prod cutover: `analytics` dataset, prod `analytics-ingest`, Kong `/ingest/*` route, alerts | Console + Cloud Shell | ⬜ |

### Step 1 — what was done (2026-12-05)
- Added [`analytics/feature_registry.json`](analytics/feature_registry.json): **40 features**, `property_rules` (type/enum/max length for every allowed property key), canonical `actions` for `action_completed`, and per-event property allowlists. Schema described in Section 3.5.
- Added the route naming convention and the planned screen-name list (Section 2.5).
- Findings from the codebase survey that shape later steps:
  - **No route in the app has a name today** (76 `MaterialPageRoute` / `PageRouteBuilder` uses across 49 files, zero `RouteSettings`). Most pushes go through `slideFromRight()` / `noTransitionRoute()` in [`lib/utils/app_routes.dart`](lib/utils/app_routes.dart) (67 call sites) → Step 5 adds an optional `name` parameter there, so naming a screen is a one-argument change.
  - **Bottom tabs (Home / Track / AI / Gifts / Settings) are not routes** — `DashboardPage` switches them with `_currentIndex`. The navigator observer can't see them, so tab switches emit `screen_view` explicitly (Step 5). `dashboard.dart` is also touched by the notifications work → done carefully.
  - App env comes from `AppEnv.name` (`--dart-define-from-file=env/<name>.json`, values `staging` / `prod`; empty = local debug → `dev`).
  - ~1,024 `print(` calls in 69 files under `lib/` (cleanup happens per module in Step 6).

### Step 2 — BigQuery setup (staging)
Files written 2026-12-05 (all in [`analytics/`](analytics/)):

| File | What it does |
| :-- | :-- |
| `sql/01_create_staging.sql` | Creates dataset `analytics_staging` (asia-south1), `app_events` (partitioned by day, clustered, date filter required, **90-day** expiry on staging) and `feature_registry`. Re-runnable. |
| `sql/02_seed_feature_registry_staging.sql` | **Generated** — upserts the 40 registry features. Don't edit by hand. |
| `tools/generate_registry_sql.js` | Regenerates file 02 after any registry change: `node analytics/tools/generate_registry_sql.js analytics_staging > analytics/sql/02_seed_feature_registry_staging.sql` |
| `sql/03_grant_ingest_sa_staging.sql` | Gives the `analytics-ingest` service account write access to `analytics_staging` **only**. Replace `YOUR_PROJECT_ID` first. |
| `sql/04_smoke_test_staging.sql` | Inserts a fake event, reads it back, deletes it; counts registry rows. |

**Console checklist** — do in this order (open the SQL files in VS Code, copy, paste into BigQuery):
- [x] **A. Enable APIs** — Console → *APIs & Services* → *Library* → search and **Enable** each: `BigQuery API`, `BigQuery Storage API`, `BigQuery Data Transfer API`.
- [x] **B. Budget alert** — Console → *Billing* → *Budgets & alerts* → *Create budget* → name `bigquery-monthly` → *Services*: select only **BigQuery** → amount **₹500** → thresholds 50 / 90 / 100 % → email to billing admins → *Finish*. (A budget only alerts; it does not stop spending.)
- [x] **C. Daily query cap (hard stop, recommended)** — Console → *IAM & Admin* → *Quotas & System Limits* → filter `Query usage per day` (service: BigQuery API) → tick it → *Edit quota* → **50 GiB** (in whatever unit the form shows) → *Submit*. Queries beyond this fail for the rest of the day instead of billing.
- [x] **D. Create dataset + tables** — Console → *BigQuery* → *+ (Compose new query)* → paste `01_create_staging.sql` → **More → Query settings → Location: `asia-south1` (Mumbai) → Save** (the editor defaults to US and the query fails otherwise) → *Run*. Expect 3 statements to succeed; `analytics_staging` appears in the Explorer panel with 2 tables.
- [x] **E. Seed the registry** — new query tab → paste `02_seed_feature_registry_staging.sql` → *Run*. Expect "40 rows inserted".
- [x] **F. Create the service account** — Console → *IAM & Admin* → *Service Accounts* → *+ Create service account* → name **`analytics-ingest`** → *Create and continue* → **skip** "Grant this service account access to project" → *Done*. **Do not create a key.**
- [x] **G. Grant dataset access** — paste `03_grant_ingest_sa_staging.sql`, replace `YOUR_PROJECT_ID` with the ID from the top-bar project picker → *Run*.
- [x] **H. Smoke test** — paste `04_smoke_test_staging.sql` → *Run*. Check each result: SELECT returns 1 `smoke_test` row, DELETE removes 1 row, registry count = 40.

**Result (2026-12-05):** A–H all completed as expected in GCP project **`brokenomore-504006`** (display name *BrokeNoMore*). Budget `bigquery-monthly` created as *Alerts only* (spend-cap enforcement deliberately not used — it would pause ingest; the 50 GiB/day query quota is the hard stop). Smoke test: insert/select/delete 1 row OK, registry = 40 features.

- Service account: `analytics-ingest@brokenomore-504006.iam.gserviceaccount.com` — `roles/bigquery.dataEditor` on `analytics_staging` only, no key.
- Gotcha: BigQuery's query editor defaults to the **US** location — set *Query settings → Location: asia-south1* before running dataset-creating SQL.

### Step 3 — `analytics-ingest` service (staging)
Code written 2026-12-05 in [`analytics_ingest/`](analytics_ingest/) (Node 22, Express 5, `jose`, `@google-cloud/bigquery-storage`):

| File | What it does |
| :-- | :-- |
| `src/server.js` | Entry point; opens the BigQuery connection at startup; clean shutdown on SIGTERM. |
| `src/app.js` | `GET /health`, `POST /ingest/events`: app-key check → JWT → validation → BigQuery → `202`. Status codes per Section 3.6. Structured logs (never properties/JWTs/IPs). |
| `src/validate.js` | All event rules: UUIDs, canonical `event_name`, registered `feature`, screen format, env allowed for this deployment, 2 KB `properties` cap, per-event/feature allowlist + `property_rules`, canonical `action`s, clock-skew clamp, in-batch duplicate drop. `user_id` only from the JWT. String properties reject spaces, `@` and 6+ digit runs (blocks free text, emails, phone/account numbers). |
| `src/auth.js` | Supabase JWT check, same as the backend: ES256/RS256 via the project JWKS (cached), audience `authenticated`, issuer `<SUPABASE_URL>/auth/v1`; HS256 only if `SUPABASE_JWT_SECRET` is set. |
| `src/bigquery.js` | One shared Storage Write API connection (default stream); reconnects and retries once if the connection died while the instance was idle. |
| `src/config.js`, `src/registry.js` | Env vars; loads the registry (copied into the image by `deploy.sh`). |
| `test/ingest.test.js` | 11 tests (validation, JWT against a local fake JWKS, HTTP status codes). Run: `cd analytics_ingest && npm install && npm test`. |
| `Dockerfile`, `deploy.sh` | Image + Cloud Shell script: `preflight` / `deploy` / `test`. `TARGET=prod` switches to the prod service later (Step 11). |

**Staging service settings** (`analytics-ingest-staging`): runs as `analytics-ingest@brokenomore-504006.iam.gserviceaccount.com` (no key), ingress `all` + unauthenticated invoke (app calls the `run.app` URL directly), min 0 / **max 2** instances, 80 concurrent requests, 512 MiB. Env: `BIGQUERY_DATASET=analytics_staging`, `SUPABASE_URL=` staging project, `ALLOWED_ENVS=staging,dev`, `INGEST_APP_KEYS=bnm-app-v1`.

**Cloud Shell checklist:**
- A. Upload — Cloud Shell → ⋮ → *Upload* → the zip containing `analytics/` + `analytics_ingest/` → `unzip -o analytics_ingest_deploy.zip`.
- B. Preflight — `bash analytics_ingest/deploy.sh preflight`.
- [x] **A. / B.** Uploaded; preflight passed (SA found, table found, dataset access `WRITER` = Data Editor).
- [x] **C. Deploy** — `bash analytics_ingest/deploy.sh deploy` → deployed 2026-12-05. **Staging URL: `https://analytics-ingest-staging-37eezdvt4q-el.a.run.app`** (ingest endpoint: `/ingest/events`).
- [x] **D. Test** — `bash analytics_ingest/deploy.sh test` → health OK (registry v1), `202 {"accepted":1,"rejected":1}`, wrong key `403` (2026-12-05).
- [x] **E. Verify in BigQuery** — run the SELECT the test step prints → 1 row, `properties = {"method":"qr"}` (the `email` key was stripped).

**Result (2026-12-05):** end-to-end write confirmed — 1 row in `analytics_staging.app_events` with `properties = {"method":"qr"}` (email stripped). Test rows are tagged `app_version = '0.0.0+deploytest'`; exclude them in staging reports.

**To redeploy after code or registry changes:** rebuild the zip (both folders, without `node_modules`), upload, `unzip -o`, `bash analytics_ingest/deploy.sh deploy`. Pushing the branch does **not** deploy this service.

### Step 4 — `AppLogger` core (Flutter)
Code written 2026-12-05:

| File | What it does |
| :-- | :-- |
| [`lib/services/analytics/app_logger.dart`](lib/services/analytics/app_logger.dart) | The logger. API: `AppLogger.featureUsed(feature, props)`, `AppLogger.actionCompleted(action, props)`, `AppLogger.screenView(name)`, `AppLogger.error(code, featureArea:)`, `AppLogger.track(...)`. Fire-and-forget, never throws. |
| [`lib/services/analytics/analytics_registry.g.dart`](lib/services/analytics/analytics_registry.g.dart) | **Generated** constants: `AnalyticsEvent.*`, `AnalyticsFeature.*`, `AnalyticsAction.*`. Regenerate after any registry change: `node analytics/tools/generate_dart_constants.js` (and file 02 SQL, see Step 2). |
| [`analytics/tools/generate_dart_constants.js`](analytics/tools/generate_dart_constants.js) | The generator. |
| [`lib/config/app_env.dart`](lib/config/app_env.dart) | New: `analyticsIngestUrl`, `analyticsAppKey`, `analyticsDebugSend` (from `--dart-define-from-file`). |
| `env/staging.json` | New keys: `ANALYTICS_INGEST_URL` (staging run.app URL + `/ingest/events`), `ANALYTICS_APP_KEY=bnm-app-v1`, `ANALYTICS_DEBUG_SEND=true`. **`env/prod.json` deliberately has no analytics keys → analytics is OFF in prod builds until Step 11.** |
| [`lib/pages/splash_page/splash_screen.dart`](lib/pages/splash_page/splash_screen.dart) | One line: `unawaited(AppLogger.start())` right after `TransactionOutbox.instance.start()` (Hive + Supabase are ready there). `main.dart` is **not** changed in this step. |
| [`test/services/app_logger_test.dart`](test/services/app_logger_test.dart) | 9 tests: pre-start buffering + contract fields, 30-min sessions (payment round-trip = one session), 400/503/413/401 handling, Retry-After, per-user token attribution, 100-event batches, 5,000 cap. Run: `flutter test test/services/app_logger_test.dart`. |

**Behaviour decisions made while implementing:**
- **On/off:** on only if `ANALYTICS_INGEST_URL` and `ANALYTICS_APP_KEY` are set; debug builds additionally need `ANALYTICS_DEBUG_SEND=true`. `env` = `AppEnv.name` (`staging`/`prod`), or `dev` when no env file is passed.
- **Storage:** Hive boxes `analytics_queue` (events, keys sort chronologically) and `analytics_meta` (`anonymous_id`, `session_id`, `last_activity_at`).
- **Sessions:** a new session (`session_start`, `launch_type` cold/warm) when there is none or the last event is > 30 min old — checked on start, on resume **and** before every event (so 30 min idle inside the app also rolls the session). `session_end` is sent on `paused` (best-effort).
- **Per-user attribution:** each queued event remembers (locally only) which Supabase user was signed in. A batch only ever contains one user's events and only gets **that** user's token; events of a user who has since signed out are sent anonymously. Prevents user B's token being attached to user A's events.
- **Events before `start()`** (up to 200) are buffered in memory and recorded once storage is open.
- Properties: non-primitive values are dropped client-side; everything else is enforced by the server allowlist.

**Device check (to do):**
- [x] `flutter run --dart-define-from-file=env/staging.json` → debug console shows `📊 AppLogger: on → https://analytics-ingest-staging-…/ingest/events (env=staging, …)`.
- [x] Open the app, background it (home button) for a few seconds, reopen.
- [x] BigQuery (location asia-south1):
  ```sql
  SELECT event_name, session_id, user_id IS NOT NULL AS logged_in, properties, timestamp
  FROM analytics_staging.app_events
  WHERE DATE(timestamp) = CURRENT_DATE() AND app_version != '0.0.0+deploytest'
  ORDER BY timestamp DESC LIMIT 20;
  ```
  Expect `session_start` (`launch_type` cold), `session_end`, all with the **same** `session_id` after reopening, and `logged_in = true` if signed in.

**Result (2026-12-05):** device run on staging → `session_start` (cold) + `session_end` with the same `session_id`; reopening did **not** start a new session (30-min rule works). `session_start` arrived anonymous (`user_id` NULL) and `session_end` attributed — expected when the Supabase user isn't available yet at the moment `session_start` is recorded; both rows share the same `anonymous_id`/`session_id`, so reports still join them.

### Step 5 — automatic screen tracking
Code written 2026-12-05:

| File | Change |
| :-- | :-- |
| [`lib/services/analytics/analytics_navigator_observer.dart`](lib/services/analytics/analytics_navigator_observer.dart) | New. `screen_view` on push / replace of a **named** page, and for the page revealed by popping a page. Ignores unnamed routes, MaterialApp's `/` home, and dialogs / bottom sheets (closing one does not re-log the page below). Only reads `route.settings.name` — never builds routes. |
| [`lib/services/analytics/analytics_screens.dart`](lib/services/analytics/analytics_screens.dart) | New. `AnalyticsScreen.*` constants for every planned name in Section 2.5 (hand-maintained; exported by `app_logger.dart`). |
| [`lib/utils/app_routes.dart`](lib/utils/app_routes.dart) | `slideFromRight(page, {name})` and `noTransitionRoute(page, {name})` — optional, so all 67 existing calls are unchanged. Naming a screen in Step 6 = `slideFromRight(Page(), name: AnalyticsScreen.goldBuy)`. |
| [`lib/main.dart`](lib/main.dart) | One shared `_analyticsObserver` added to `navigatorObservers` (next to `appRouteObserver`, `_DismissKeyboardObserver`). |
| [`lib/pages/dashboard_page/dashboard.dart`](lib/pages/dashboard_page/dashboard.dart) | `_logTabView(index)` — `screen_view` `/tab/home` · `/tab/track` · `/tab/ai` · `/tab/gifts` · `/tab/settings` when the dashboard opens and on every tab switch (all switches go through `_navigateToTab`). Additive lines only (notifications work also edits this file). |
| [`test/services/analytics_navigator_observer_test.dart`](test/services/analytics_navigator_observer_test.dart) | 4 widget tests: push/pop, unnamed ignored, dialogs/sheets ignored, pushReplacement. |

Known limitation (accepted): coming **back** from a pushed page to the dashboard does not re-log the current tab (the dashboard route itself is unnamed). Tab views therefore count "opened the tab", not "returned to it".

**Device check (to do):**
- [x] `flutter run --dart-define-from-file=env/staging.json`, switch through all 5 tabs, open any feature page and come back.
- [ ] BigQuery:
  ```sql
  SELECT screen, COUNT(*) AS views
  FROM analytics_staging.app_events
  WHERE DATE(timestamp) = CURRENT_DATE() AND event_name = 'screen_view'
  GROUP BY screen ORDER BY views DESC;
  ```
  Expect only `/tab/*` rows (feature pages get names in Step 6).

**Result (2026-12-05):** all 5 tabs logged (`/tab/home` 3, `/tab/track` 2, `/tab/gifts` 2, `/tab/ai` 2, `/tab/settings` 1); no unnamed feature pages leaked in.

### Step 6 — feature instrumentation, one module at a time
Each sub-step: name the module's screens (at every place they are opened), add `featureUsed` / `actionCompleted` / `error` calls at the key moments, clean up that module's `print()`s.

**Order changed on 2026-12-07:** the code for **all** modules is done first, one module at a time, stopping after each module for the user's go-ahead. The device checks for 6b onward run **together at the end** (each module's checklist below is kept for that final pass). Goals is currently hidden behind "coming soon" in prod.

| Sub-step | Module | Status |
| :-- | :-- | :-- |
| 6a | Gold (buy, sell, redeem/delivery, PAN for SafeGold, price, receipts, FAQ) | ✅ Done 2026-12-05 |
| 6b | Goals | ✅ Code done 2026-12-07 — device check at the end |
| 6c | Bills & subscriptions | ✅ Code done 2026-12-07 — device check at the end |
| 6d | Loans | ✅ Code done 2026-12-07 — device check at the end |
| 6e | AI chatbot / stocks / mutual funds | ✅ Done 2026-12-07 (T4 ✅) |
| 6f | Auth, onboarding, KYC (Digio) | ✅ Code done 2026-12-07 — device check at the end |
| 6g | Savings (metal jars) (unreachable, see below) · Tracking · Content · Gifts | ✅ Code done 2026-12-07 — device check at the end |
| 6h | Profile & settings (overlaps notifications work) | ✅ Code done 2026-12-07 — device check at the end |
| 6i | Split (moved to last, on hold, then resumed 2026-12-07) | ✅ Done 2026-12-07 (T11 ✅) |

> Sub-step letters were re-ordered on 2026-12-07 (Split moved from 6b to 6i). The 6a section below keeps its letter.

#### Step 6 test plan (6b–6h), run 2026-12-07 onward
Test one module at a time. When a module passes, tick it here. Commit once all pass.

**Setup (once):**
1. Use a **staging** build: `flutter run --dart-define-from-file=env/staging.json` (or a staging APK/IPA). The debug console should show `📊 AppLogger: on → https://analytics-ingest-staging-…`.
2. BigQuery → *Query settings* → **Location: asia-south1** before running any query.
3. Events are sent every **30 s**, after **20 events**, or when the app goes to the **background**. After each module, press **Home** (send the app to the background) for a second, then run the query.
4. If nothing arrives: check the console for `📊 AppLogger` lines (400 = bad batch, 401 = token, 403 = app key), and Cloud Run → `analytics-ingest-staging` → *Logs* for `rejected` counts.

**Shared check query** (newest first; run after each module, `<filter>` is given per module):
```sql
SELECT FORMAT_TIMESTAMP('%H:%M:%S', timestamp, 'Asia/Kolkata') AS t_ist, SUBSTR(session_id, 1, 8) AS session,
       event_name, COALESCE(screen, feature) AS what, TO_JSON_STRING(properties) AS props
FROM analytics_staging.app_events
WHERE DATE(timestamp) = CURRENT_DATE()
  AND timestamp > TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 20 MINUTE)
  AND (<filter>)
ORDER BY timestamp DESC;
```
**Pass rule for every module:** each step below produces its listed row(s), the session id stays the same unless the app sat idle 30+ min, and `props` never contains a name, email, phone, PAN, UPI ID, stock/card/bank name or exact amount.

| ✔ | Module | `<filter>` |
| :-- | :-- | :-- |
| [x] | T1 Goals (2026-12-07: all rows OK in one session; gold-for-goal not tested, gold not live in prod) | `screen LIKE '/goals%' OR feature = 'goals' OR JSON_VALUE(properties,'$.action') IN ('goal_created','goal_invested','gold_bought') OR JSON_VALUE(properties,'$.feature_area') = 'goals'` |
| [x] | T2 Bills (2026-12-07: all actions/screens OK, one session, has_user; one-time 'Mark paid' not shown for an already-paid bill → no `paid` there, expected) | `screen LIKE '/bills%' OR feature = 'bills_subscriptions' OR JSON_VALUE(properties,'$.action') = 'bill_added' OR JSON_VALUE(properties,'$.feature_area') = 'bills'` |
| [x] | T3 Loans (2026-12-07: all screens/actions/tabs OK, one session, has_user; `loan_added` amount_bucket only; `deleted` confirmed on a re-run) | `screen LIKE '/loans%' OR feature IN ('loan_tracker','loan_analysis') OR JSON_VALUE(properties,'$.action') = 'loan_added' OR JSON_VALUE(properties,'$.feature_area') = 'loans'` |
| [x] | T4 AI / stocks (2026-12-07: `/tab/ai`, `chatbot` (`message_sent` `welcome`, `new_chat`, `history_opened`), `stock_analysis` (`ai_welcome`, `hub_analysis`, `hub_watchlist`, `analysis_form` + `report_type=stock_report`), `/ai/market_collection`, `/ai/stock_detail`, `stock_watchlist` (`added`, `removed`) ✅, all in one session `cb0f88fc`, `has_user=true`, no stock names/symbols) | `screen LIKE '/ai/%' OR screen = '/tab/ai' OR feature IN ('chatbot','stock_analysis','stock_watchlist') OR JSON_VALUE(properties,'$.feature_area') = 'ai'` |
| [x] | T5 Auth / onboarding / KYC (2026-12-07: login ✅; signup → UPI ✅; KYC fee + Digio → `verified`/`kyc_verified` ✅ in ONE session (Digio round-trip OK); avatar (`/profile/avatar`) → questionnaire skip → `/auth/ready` → `signup_completed` ✅. App lock `/auth/app_lock` + `biometric_unlock` ✅ on re-run. Not run: fee-cancel; Google single-row re-check skipped by user; Google `success` logged twice 6 s apart → fixed: `_googleSignInRunning` guard in `login_page.dart` `_handleGoogleSignIn` (re-check one Google login = one row). Session `04f32344` at 15:25:57 = a different install (`3a790009`, another Android device), not a bug) | `screen LIKE '/auth/%' OR screen LIKE '/kyc/%' OR screen = '/profile/avatar' OR feature IN ('login','signup','onboarding_questionnaire','app_lock','kyc_pan') OR event_name IN ('session_start','session_end') OR JSON_VALUE(properties,'$.action') IN ('signup_completed','kyc_verified') OR JSON_VALUE(properties,'$.feature_area') IN ('auth','kyc')` |
| [x] | T6 Tracking (2026-12-07: Track-tab add (`transaction_added` + `transaction_add`, amount_bucket, category) ✅, period + calendar switches ✅. Home add income (`category=income`, `source_screen=/tab/home`) ✅. **Not run:** voice/quick-add, notification quick actions. **Finding:** `/tab/home` `screen_view` often logged twice within 0–2 s (both devices) — Dashboard `initState` `_logTabView` runs per Dashboard instance, so a re-created Dashboard double-counts; fix later or dedupe in rollups) | `feature IN ('transaction_add','track_view_switch','voice_command') OR screen IN ('/tab/track','/tab/home') OR JSON_VALUE(properties,'$.action') IN ('transaction_added','quick_contributed','emi_paid_quick') OR JSON_VALUE(properties,'$.feature_area') = 'tracking'` |
| [x] | T7 Content (2026-12-07: stories opened/article_opened/completed → `/feature_slides` → `feature_tour` completed ✅, calculators ✅, credit card screens + filter + apply ✅. **Bug found & fixed:** card categories like "Lifestyle & Dining" became `lifestyle_&_dining`, which the ingest `TOKEN` regex rejects, so `category` was silently dropped. New `AppLogger.slug()` (non-alphanumerics → `_`, max 40) now used at all 14 category/tab call sites (credit cards, bills, track, quick-add, loan tabs). Re-check ✅: `filtered` `shopping`, `apply_clicked` `cashback_food_delivery_online_grocery_ec` (long card category, cut at 40 — fine). Not run: news bookmark/unbookmark/share) | `screen IN ('/news/reader','/profile/stories','/feature_slides','/calculators','/credit_cards','/credit_cards/categories') OR feature IN ('news','stories','feature_tour','calculators','credit_cards')` |
| [x] | T8 Gifts (2026-12-07: `loaded` success ✅, `external_payment_opened` ✅. Hubble events seen (≈20 per visit, no payload, no brand names → **keep forwarding all**, no allowlist needed): `login`, `offer_viewed`, `visit_home`, `visit_search`, `search_suggestion_query`, `search_suggestion_clicked`, `visit_brand_l_` (digits → `_`), `click_get_this_card`, `select_payment_mode`, `payment_initiated`, `payment_upi_intent_triggered`, `click_payment_cancel`. **Still unconfirmed:** `payment_success` → `gift_purchased` (needs a real purchase; staging Hubble is prod). `orders_opened` not run) | `screen = '/tab/gifts' OR feature = 'gifts' OR JSON_VALUE(properties,'$.action') = 'gift_purchased' OR JSON_VALUE(properties,'$.feature_area') = 'gifts'` |
| [x] | T9 Profile & notifications (2026-12-07: `/profile/account`, `/profile/personal_details` + `personal_details_saved`, `/profile/avatar` + `companion_changed` (×3 in 1 s = 3 Save taps; the screen stays open after saving), `/profile/help` + `faq_opened` + `email_support`, `home_widget` `gallery_opened`, `notifications` `opened` `notification_type=income_credit`, `logged_out` ✅, one session. Not run: change password, biometric off/on, profile picture change, account deletion) | `screen LIKE '/profile/%' OR screen = '/tab/settings' OR feature IN ('profile_settings','app_lock','help_support','home_widget','notifications','voice_command') OR JSON_VALUE(properties,'$.action') = 'account_deleted' OR JSON_VALUE(properties,'$.feature_area') = 'profile'` |
| [x] | T10 Gold order detail (2026-12-07: skipped by user, already seen working in an earlier run) | `screen LIKE '/gold/%'` |
| [x] | T11 Split (2026-12-07: `/split`, equal `split_bill` (`manual`, `participants_bucket=2`) + `split_created`, `split_settle` (`qr`, `success`) + `split_settled`, `split_bill_scan` (`success`), Dutch `split_bill` (`dutch`, `source_screen=/split/custom`) + `split_created`, `split_group` (`created`, `participants_bucket=2`), `/split/history_all`, `friends` (`added`) ✅, all in one session `cb0f88fc`, `has_user=true`. Not seen/not run: `/split/custom` & `/split/preview` `screen_view`, `/split/find_friends` & `invite_friends`) | `screen LIKE '/split%' OR feature IN ('split_bill','split_bill_scan','split_group','split_settle','friends','invite_friends') OR JSON_VALUE(properties,'$.action') IN ('split_created','split_settled')` |

**Finding from T1, for Step 7 (rollups):** `action_completed` rows carry `feature = NULL` (the app sends only `properties.action`). The feature leaderboard / unused-features rollups must therefore map each action to its feature, e.g. `goal_created`/`goal_invested` → `goals`, `bill_added` → `bills_subscriptions`, `loan_added` → `loan_tracker`, `transaction_added` → `transaction_add`, `gold_bought` → `digital_gold_buy`, `gold_sold` → `digital_gold_sell`, `gold_redeem_ordered` → `gold_redeem`, `kyc_verified` → `kyc_pan`, `signup_completed` → `signup`, `gift_purchased` → `gifts`, `account_deleted` → `profile_settings`. This needs no app change, and it also covers data already collected. `screen_view` rows are grouped by screen path instead.

Detailed steps: each module's **Device check (final pass)** list below (6b Goals … 6h Profile); the expected rows are that module's **Events** table.

#### 6a — Gold (2026-12-05)
**Screens named** (18 call sites — the name is set where a page is *opened*, so some edits are in other modules' files):

| Screen | Opened from |
| :-- | :-- |
| `/gold/savings` | `dashboard.dart` (Gold feature tile) |
| `/gold` | `gold_savings_page.dart` |
| `/gold/buy` | `goal_detail.dart`, `select_goal_for_gold_sheet.dart`, `savings_page.dart` |
| `/gold/sell` | `goal_detail.dart`, `select_goal_for_gold_sheet.dart`, `savings_page.dart` |
| `/gold/buy_success`, `/gold/sell_success` | `buy_gold_page.dart`, `sell_gold_page.dart` |
| `/gold/pan_verification` | `gold_pan_verification_page.dart` (`ensureGoldPanForBuy`) |
| `/gold/price`, `/gold/receipts`, `/gold/faq` | `set_goals_sections.dart` (+ FAQ in `gold_savings_page.dart`) |
| `/gold/receipt_detail` | `receipts_history_page.dart` |
| `/gold/redeem_orders` | `gold_savings_page.dart`, `gold_buy_and_sell_cards.dart` |
| `/gold/redeem_checkout` | `gold_product_detail_sheet.dart` |
| `/gold/redeem_tracking` | `redeem_checkout_page.dart`, `redeem_orders_sections.dart` |

Not named: `GoldGoalPage` / `DigitalGoldPage` (no navigation to them found — `GoldGoalPage` also has its own Razorpay buy flow, left uninstrumented while unreachable), bottom sheets (order summary, select goal, product detail).

**Two buy/sell flows exist:** `GoldPage` (`/gold`, opened from Gold savings — its own buy & sell cards) and `BuyGoldPage` / `SellGoldPage` (`/gold/buy`, `/gold/sell`, opened from goals and the savings page). Both are instrumented identically; `source_screen` (`/gold` vs `/gold/buy` / `/gold/sell`) on the start event tells them apart. The first device check showed `GoldPage` had been missed — fixed the same day.

**Events:**

| Moment | Event |
| :-- | :-- |
| Buy: payment sheet about to open | `feature_used` `digital_gold_buy` · `amount_bucket`, `source_screen` |
| Buy: Razorpay cancelled / failed | `feature_used` `digital_gold_buy` · `outcome` = `cancelled` / `failure` |
| Buy: SafeGold confirms (COMPLETED) | `action_completed` **`gold_bought`** · `amount_bucket`, `provider=razorpay` |
| Buy: ended FAILED / REFUND_* or still pending | `feature_used` `digital_gold_buy` · `outcome` = `failure` / `pending` |
| Buy: initiate / verify error | `app_error` `GOLD_BUY_INITIATE_FAILED` / `GOLD_BUY_VERIFY_FAILED` |
| Sell: started | `feature_used` `digital_gold_sell` · `amount_bucket`, `source_screen` |
| Sell: COMPLETED | `action_completed` **`gold_sold`** · `amount_bucket` |
| Sell: not completed / error | `feature_used` … `outcome` · `app_error` `GOLD_SELL_FAILED` |
| Redeem: checkout started | `feature_used` `gold_redeem` · `action=checkout_started` |
| Redeem: delivery-charge payment cancelled / failed | `feature_used` `gold_redeem` · `outcome` |
| Redeem: confirmed by SafeGold | `action_completed` **`gold_redeem_ordered`** |
| Redeem: pending / not confirmed / errors | `feature_used` … `outcome` · `app_error` `GOLD_REDEEM_INITIATE_FAILED` / `GOLD_REDEEM_CONFIRM_FAILED` |
| PAN shared with SafeGold | `feature_used` `kyc_pan` · `provider=safegold`, `outcome` |

New helper: `AppLogger.amountBucket(rupees)` → `<500` · `500-2k` · `2k-10k` · `10k-50k` · `50k+` (exact amounts are never sent).

**`print()` cleanup:** nothing to do — the only `print()`s in the Gold area (`sell_gold_page.dart`, `gold_goal_status_service.dart`) are already inside `if (kDebugMode)`.

**Checks:** analyzer — no new issues in the changed files (58 pre-existing before and after); `flutter test test/services/` — 19 passed.

**Device check (to do)** — staging uses the Razorpay **test** key, so test payments cost nothing:
- [x] Open Gold from the dashboard → price → receipts → FAQ; start a buy and **cancel** the Razorpay sheet; then complete a **test** buy (leaves the app for the payment UI and returns).
- [x] BigQuery:
  ```sql
  SELECT timestamp, session_id, event_name, COALESCE(screen, feature) AS what, properties
  FROM analytics_staging.app_events
  WHERE DATE(timestamp) = CURRENT_DATE()
    AND (screen LIKE '/gold%' OR feature IN ('digital_gold_buy','digital_gold_sell','gold_redeem','kyc_pan')
         OR event_name IN ('action_completed','session_start','session_end'))
  ORDER BY timestamp;
  ```
  Expect the `/gold/...` screens, `digital_gold_buy` with `outcome=cancelled`, then `gold_bought`, and — **the Section 8 check** — **no new `session_start`** between leaving for Razorpay and coming back (same `session_id` throughout).

**Result (2026-12-05):** test buy on the Gold page (staging, Razorpay test key): `screen_view` → `session_end` (app left for the Razorpay checkout) → `feature_used` → `action_completed` (11:39:33) → `screen_view`, **all in session `930d4ba5`** — the payment round-trip stays one session ✅ (Section 8 check). The whole day's testing (10:42 onward, no gap > 30 min) correctly stayed one session.

**Handy query for checking recent events** (newest first, key properties pulled out):
```sql
SELECT FORMAT_TIMESTAMP('%H:%M:%S', timestamp) AS t, SUBSTR(session_id, 1, 8) AS session, event_name,
       COALESCE(screen, feature) AS what,
       JSON_VALUE(properties, '$.action') AS action, JSON_VALUE(properties, '$.outcome') AS outcome,
       JSON_VALUE(properties, '$.source_screen') AS source, JSON_VALUE(properties, '$.amount_bucket') AS amount
FROM analytics_staging.app_events
WHERE DATE(timestamp) = CURRENT_DATE() AND timestamp > TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL 30 MINUTE)
ORDER BY timestamp DESC;
```

#### 6b — Goals (2026-12-07)
**Screens named** (8 call sites):

| Screen | Opened from |
| :-- | :-- |
| `/goals` | `dashboard.dart` ×3 (Goals feature tile, goal notification tap, notification handler), `dashboard_notifications_and_balance_modals.dart` ×2, `goals_multi_widget.dart` (home-screen goals card) |
| `/goals/create` | `set_goals_sections.dart` (Create Goal quick action), `select_goal_for_gold_sheet.dart` (create new goal from the gold sheet) |
| `/goals/detail` | `set_goals_screen.dart` (tap a goal card) |

Not named: `InvestInGoalPage`, `InvestmentBillPage`, `InvestmentSuccessPage` (`/goals/invest*`). Nothing opens `InvestInGoalPage` or `InvestmentSuccessPage`, and `InvestmentBillPage` is only opened from `InvestInGoalPage`, so all three are unreachable. Money goes into a goal through the gold buy flow (`/gold/buy` with a goal). Also not named: the unused create-goal bottom sheet in `set_goals_screen.dart`, marked `// ignore: unused_element`.

**Events:**

| Moment | Event |
| :-- | :-- |
| Goal saved (`CreateGoalScreen`) | `action_completed` **`goal_created`** · `amount_bucket` (target amount) |
| Goal save failed / threw | `app_error` `GOAL_CREATE_FAILED` (`feature_area=goals`) |
| Gold bought **for a goal** (SafeGold COMPLETED, `BuyGoldPage` with a goal id) | `action_completed` **`goal_invested`** · `amount_bucket`, `provider=razorpay`, sent **in addition to** `gold_bought` |
| Delete tapped while gold is still in the goal | `feature_used` `goals` · `action=delete_blocked` |
| Goal deleted | `feature_used` `goals` · `action=deleted` |
| Delete failed | `app_error` `GOAL_DELETE_FAILED` |
| Monthly reminder toggled | `feature_used` `goals` · `action` = `reminder_on` / `reminder_off` |

Goals created from the AI chat (`editable_goal_bubble.dart`) are handled with the chatbot module.

**`print()` cleanup:** the 23 `print()`s in `lib/services/supabase/supabase_goals_api.dart` now use `debugPrint`. The Goals pages themselves had none.

**Checks:** analyzer on the changed files: 84 → 61 issues (the 23 `avoid_print` notices are gone), nothing new. `flutter test test/services/`: 27 passed.

**Device check (final pass):**
- [ ] Dashboard → Goals → open a goal → toggle the reminder → back → Create Goal → save one → open it → delete it. Optionally buy gold for a goal (Razorpay test key).
- [ ] BigQuery:
  ```sql
  SELECT FORMAT_TIMESTAMP('%H:%M:%S', timestamp) AS t, event_name, COALESCE(screen, feature) AS what,
         JSON_VALUE(properties, '$.action') AS action, JSON_VALUE(properties, '$.amount_bucket') AS amount,
         JSON_VALUE(properties, '$.error_code') AS error
  FROM analytics_staging.app_events
  WHERE DATE(timestamp) = CURRENT_DATE()
    AND (screen LIKE '/goals%' OR feature = 'goals' OR event_name IN ('action_completed', 'app_error'))
  ORDER BY timestamp DESC;
  ```
  Expect `/goals`, `/goals/detail`, `/goals/create`, `goals` with `reminder_on`/`reminder_off` and `deleted`, `goal_created`, and `goal_invested` next to `gold_bought` if you bought gold for a goal.

#### 6c — Bills & subscriptions (2026-12-07)
**Screens named** (8 call sites):

| Screen | Opened from |
| :-- | :-- |
| `/bills` | `dashboard.dart` ×4 (feature tile, bill notification tap ×2, home-screen widget launch target `bills`) |
| `/bills/add` | `bills_subs_main.dart` (add button) |
| `/bills/detail` | `bills_subs_sections.dart` (tap a recurring bill), `duplicate_bill_dialog.dart` ("open existing" on a duplicate) |
| `/bills/one_time_detail` | `bills_subs_sections.dart` (tap a one-time bill) |

Not named: `/bills/settings`. `BillsSettingPage` (the Gmail scan page) is never opened because its link in `bills_subs_main.dart` is commented out, and the Gmail scan is not being built. Editing and resuming use `AddSubscriptionPage` inside a **bottom sheet** on the detail page, so they don't count as a screen.

**Events** (feature `bills_subscriptions`; `category` = the bill's category in lowercase, spaces → `_`, e.g. `house_bills`):

| Moment | Event |
| :-- | :-- |
| New bill/subscription saved (`add_sub.dart`) | `action_completed` **`bill_added`** · `amount_bucket`, plus `feature_used` · `action` = `added_one_time` / `added_recurring`, `category` |
| Edited or resumed (edit sheet) | `feature_used` · `action` = `edited` / `resumed`, `category` |
| Edit sheet switched status to Paid | `feature_used` · `action=paid` |
| Inline edit on the detail page saved | `feature_used` · `action=edited` |
| "Pay" on the detail page / "Mark paid" on a one-time bill | `feature_used` · `action=paid`, `category` |
| Paused | `feature_used` · `action=paused` |
| Auto-pay toggled | `feature_used` · `action` = `autopay_on` / `autopay_off` |
| Deleted (detail / one-time detail) | `feature_used` · `action=deleted`, `category` · failure → `app_error` `BILL_DELETE_FAILED` |
| Bulk delete / bulk mark (selection mode) | `feature_used` · `action` = `bulk_deleted` / `bulk_marked_<status>` |
| Duplicate recurring bill blocked | `feature_used` · `action=duplicate_blocked` |
| Save failed (other errors) | `app_error` `BILL_SAVE_FAILED` (`feature_area=bills`) |

Not tracked: auto-pay processing on the dashboard (the app does this by itself, not the user). Bills added from the AI chat (`editable_bill_bubble.dart`) are covered in the chatbot module.

**`print()` cleanup:** one unguarded `print()` in `bill_detail.dart` changed to `debugPrint`. The rest of the module already wraps its prints in `if (kDebugMode)`.

**Checks:** analyzer on the changed files: 73 → 72, nothing new.

**Device check (final pass):**
- [ ] Bills → add a recurring and a one-time bill → open each → pay, pause, resume (edit sheet), toggle auto-pay, delete; long-press two bills → bulk mark / delete; add a duplicate recurring name.
- [ ] BigQuery:
  ```sql
  SELECT FORMAT_TIMESTAMP('%H:%M:%S', timestamp) AS t, event_name, COALESCE(screen, feature) AS what,
         JSON_VALUE(properties, '$.action') AS action, JSON_VALUE(properties, '$.category') AS category,
         JSON_VALUE(properties, '$.amount_bucket') AS amount, JSON_VALUE(properties, '$.error_code') AS error
  FROM analytics_staging.app_events
  WHERE DATE(timestamp) = CURRENT_DATE()
    AND (screen LIKE '/bills%' OR feature = 'bills_subscriptions' OR event_name IN ('action_completed', 'app_error'))
  ORDER BY timestamp DESC;
  ```

#### 6d — Loans (2026-12-07)
**Screens named** (7 call sites):

| Screen | Opened from |
| :-- | :-- |
| `/loans` | `dashboard.dart` ×2 (feature tile, notification tap) |
| `/loans/analyze` | `loan_dashboard_and_add_widgets.dart` (the inline add-loan form → "Analyze") |
| `/loans/calculate` | `loan_dashboard_and_add_widgets.dart` ×2 (a loan card's calculate / detail button) |
| `/loans/amortization` | `analyze_loan.dart`, `loan_calculation.dart` |

Not named: `AddLoanPage` (`add_loan.dart`) and `LoanSettingsPage` (`/loans/add`, `/loans/settings`), because nothing in the app opens them. Adding a loan happens in a form inside `LoanMainPage`; opening that form is tracked as an event. The "Total Summary" portfolio analysis is also a view inside `LoanMainPage`, not a separate route.

**Events:**

| Moment | Event |
| :-- | :-- |
| Add-loan form opened | `feature_used` `loan_tracker` · `action=add_started` |
| Loan saved (`analyze_loan.dart`) | `action_completed` **`loan_added`** · `amount_bucket` (principal) |
| Save failed | `app_error` `LOAN_ADD_FAILED` (`feature_area=loans`) |
| EMI marked paid (`loan_calculation.dart`) | `feature_used` `loan_tracker` · `action=emi_paid` · failure → `app_error` `LOAN_EMI_PAY_FAILED` |
| Loan deleted (main list or calculation page) | `feature_used` `loan_tracker` · `action=deleted` · failure → `app_error` `LOAN_DELETE_FAILED` |
| "Total Summary" opened | `feature_used` `loan_analysis` · `tab=overview` |
| Analysis tab switched | `feature_used` `loan_analysis` · `tab` = `overview` / `loans_list` / `payment_schedule` / `transactions` / `insights` |

Loans added from the AI chat (`editable_loan_bubble.dart`) are covered in the chatbot module.

**`print()` cleanup:** the 4 `print()`s in `lib/services/loan_service.dart` and the 19 in `lib/services/supabase/supabase_loans_api.dart` now use `debugPrint`. The Loans pages had none.

**Checks:** analyzer on the changed files: 66 → 62, nothing new.

**Device check (final pass):**
- [x] (2026-12-07) Loans → add a loan (form → Analyze → save) → open it (calculate) → amortization → mark EMI paid → delete; Total Summary → switch through every tab.
- [x] BigQuery:
  ```sql
  SELECT FORMAT_TIMESTAMP('%H:%M:%S', timestamp) AS t, event_name, COALESCE(screen, feature) AS what,
         JSON_VALUE(properties, '$.action') AS action, JSON_VALUE(properties, '$.tab') AS tab,
         JSON_VALUE(properties, '$.amount_bucket') AS amount, JSON_VALUE(properties, '$.error_code') AS error
  FROM analytics_staging.app_events
  WHERE DATE(timestamp) = CURRENT_DATE()
    AND (screen LIKE '/loans%' OR feature IN ('loan_tracker', 'loan_analysis') OR event_name IN ('action_completed', 'app_error'))
  ORDER BY timestamp DESC;
  ```

#### 6e — AI chatbot / stocks (2026-12-07)
**Scope:** the AI tab in general. Goal / bill / loan creation from the chat is **disabled** in the app, so the `editable_*_bubble.dart` cards are not instrumented. **Mutual funds are disabled** on the AI page (the MF hub and report code is commented out), so `mutual_fund_analysis` stays unused for now.

The AI tab is one widget that swaps views (`welcome` / `chat` / `stockForm` / `loading` / `stockReport`) inside `/tab/ai`. These are not routes, so they show up as events, not screens.

**Screens named** (3 call sites; new constant `AnalyticsScreen.aiStockDetail`):

| Screen | Opened from |
| :-- | :-- |
| `/ai/market_collection` | `stock_hub_view.dart` (a collection card in Explore) |
| `/ai/stock_detail` | `stock_hub_view.dart` (a stock in Explore / search / watchlist), `market_collection_page.dart` (a stock inside a collection) |

**Events:**

| Moment | Event |
| :-- | :-- |
| Chat message sent | `feature_used` `chatbot` · `action=message_sent`, `entry_point` = `welcome` (first message) / `chat` |
| Chat send failed | `app_error` `CHAT_SEND_FAILED` (`feature_area=ai`) |
| New chat | `feature_used` `chatbot` · `action=new_chat` |
| Chat history drawer opened | `feature_used` `chatbot` · `action=history_opened` |
| Stock analysis opened from the AI welcome screen | `feature_used` `stock_analysis` · `entry_point=ai_welcome` (`terms_declined` if the stock terms sheet was not accepted) |
| Stock hub tab switched | `feature_used` `stock_analysis` · `entry_point` = `hub_explore` / `hub_portfolio` / `hub_analysis` |
| Stock report generated | `feature_used` `stock_analysis` · `entry_point=analysis_form`, `report_type=stock_report` |
| Analysis failed (backend and fallback) | `app_error` `STOCK_ANALYSIS_FAILED` |
| Watchlist add/remove (anywhere; logged in `StockWatchlistService.toggle`) | `feature_used` `stock_watchlist` · `action` = `added` / `removed` |

The stock **name/symbol is never sent**, only the fact that an analysis ran. Broker linking (Groww / Upstox / Zerodha web views) belongs to the Profile module (6h).

**`print()` cleanup:** `lib/services/chatbot_service.dart` (33) and `lib/services/stock_analysis_service.dart` (9) now use `debugPrint`.

**Checks:** analyzer on the changed files: 378 → 336 (the 42 `avoid_print` notices are gone), nothing new. `flutter test test/services/`: 27 passed.

**Device check (final pass):**
- [x] AI tab → send a message → new chat → open history; open stock analysis (accept terms) → switch Explore / Portfolio / Analysis → open a collection → open a stock → add/remove from watchlist → run an analysis. (2026-12-07: verified in session `cb0f88fc`, `has_user=true`.)
- [ ] BigQuery:
  ```sql
  SELECT FORMAT_TIMESTAMP('%H:%M:%S', timestamp) AS t, event_name, COALESCE(screen, feature) AS what,
         JSON_VALUE(properties, '$.action') AS action, JSON_VALUE(properties, '$.entry_point') AS entry_point,
         JSON_VALUE(properties, '$.report_type') AS report, JSON_VALUE(properties, '$.error_code') AS error
  FROM analytics_staging.app_events
  WHERE DATE(timestamp) = CURRENT_DATE()
    AND (screen LIKE '/ai/%' OR screen = '/tab/ai' OR feature IN ('chatbot', 'stock_analysis', 'stock_watchlist') OR event_name = 'app_error')
  ORDER BY timestamp DESC;
  ```

#### 6f — Auth, onboarding, KYC (2026-12-07)
**Screens — exception to the route-naming rule.** The auth pages are opened from about 40 places, many with a page chosen at runtime (splash `_destinationScreen`, `nextStep` / `nextPage` variables, `pushAndRemoveUntil`, `fadeToStep`). So each auth/KYC page logs **its own** `screen_view` once in `initState`, and its routes stay unnamed (no double logging). Trade-off: coming *back* to one of these pages does not log it again.

| Screen | Page |
| :-- | :-- |
| `/auth/login` | `LoginPage` |
| `/auth/signup` | `SignUpPage` |
| `/auth/verify_email` | `VerifyEmailPage` |
| `/auth/enter_phone` | `EnterPhonePage` |
| `/auth/verify_phone` | `VerifyPhonePage` |
| `/auth/enter_otp` | `EnterOtpPage` (password reset / phone re-verify) |
| `/auth/reset_password` | `ResetPasswordPage` |
| `/auth/upi` | `EnterUpiPage` |
| `/auth/profile_picture` | `ChooseProfilePicturePage` |
| `/auth/onboarding` | `OnboardingQuestionnairePage` |
| `/auth/ready` | questionnaire's final "dashboard ready" step (screen 10, a view not a route) |
| `/auth/app_lock` | `AppLockPage` |
| `/kyc/pan` | `KycPanPage` (onboarding and from Account / Gold) |
| `/kyc/digilocker` | `DigilockerWebView` (Digio journey) |

Not named: `AuthDetails` (nothing opens it), `AppHomeDecider` (routing only, no UI).

**Events:**

| Moment | Event |
| :-- | :-- |
| Email login | `feature_used` `login` · `method=email`, `outcome` = `success` / `failure` (an unconfirmed email goes to the email step instead) |
| Google login | `feature_used` `login` · `method=google`, `outcome` = `success` / `failure` / `cancelled` |
| Account created (email or Google password step) | `feature_used` `signup` · `method`, `step=account_created`, `outcome` |
| Email OTP | `feature_used` `signup` · `step=email_verified`, `outcome` |
| Phone OTP sent / verified | `feature_used` `signup` · `method=phone`, `step` = `otp_sent` / `phone_verified`, `outcome` |
| Phone re-verify (`EnterOtpPage`) | `feature_used` `signup` · `step=phone_reverified`, `outcome` |
| UPI ID saved | `feature_used` `signup` · `method=upi`, `step=upi_saved`, `outcome` |
| Questionnaire next / skip | `feature_used` `onboarding_questionnaire` · `step=screen_<n>`, `action` = `next` / `skipped` |
| Onboarding finished (opens the dashboard) | `action_completed` **`signup_completed`** |
| Onboarding answers failed to save | `app_error` `ONBOARDING_SAVE_FAILED` |
| App lock unlock | `feature_used` `app_lock` · `action` = `biometric_unlock` / `password_unlock`, `outcome` (the silent auto biometric prompt is only logged when it succeeds) |
| KYC fee payment started / paid / pending / cancelled / failed | `feature_used` `kyc_pan` · `provider=razorpay`, `step` = `fee_payment_started` / `fee_payment`, `outcome` |
| Digio journey opened | `feature_used` `kyc_pan` · `provider=digio`, `step=journey_started`, `outcome=pending` |
| Journey closed early / not completed / in review | `feature_used` `kyc_pan` · `step` = `journey` (`cancelled` / `failure`) or `in_review` (`pending`), plus `app_error` `KYC_<code>` (e.g. `KYC_PAN_ALREADY_LINKED`, `KYC_PAN_NOT_FOUND`) on failure |
| Verified | `feature_used` `kyc_pan` · `step=verified`, `outcome=success`, plus `action_completed` **`kyc_verified`** · `provider=digio` |
| Start / complete call failed | `app_error` `KYC_START_FAILED` / `KYC_COMPLETE_FAILED` |
| KYC skipped | `feature_used` `kyc_pan` · `step=skipped` |

No email, phone, PAN, name, DOB or UPI ID is ever sent, only steps and outcomes.

**Final device pass: the Digio round-trip check (Section 8).** KYC leaves the app for the Digio web view / DigiLocker and returns. Confirm that no new `session_start` appears between `journey_started` and `verified`.

**`print()` cleanup:** `lib/services/lock_service.dart` (53), `lib/services/auth_service.dart` (6) and one in `verify_email_page.dart` now use `debugPrint`. `backend_auth_service.dart` was already guarded.

**Checks:** analyzer on the changed files: 73 → 14, nothing new.

**Device check (final pass):**
- [ ] Log out → log in with email (wrong password once), Google (cancel once); sign up a new email account → email OTP → phone → OTP → UPI → KYC (pay ₹1 / cancel once, Digio journey) → avatar → questionnaire (skip or finish) → dashboard; background and reopen with app lock on.
- [ ] BigQuery:
  ```sql
  SELECT FORMAT_TIMESTAMP('%H:%M:%S', timestamp) AS t, SUBSTR(session_id, 1, 8) AS session, event_name,
         COALESCE(screen, feature) AS what, JSON_VALUE(properties, '$.method') AS method,
         JSON_VALUE(properties, '$.step') AS step, JSON_VALUE(properties, '$.action') AS action,
         JSON_VALUE(properties, '$.outcome') AS outcome, JSON_VALUE(properties, '$.error_code') AS error
  FROM analytics_staging.app_events
  WHERE DATE(timestamp) = CURRENT_DATE()
    AND (screen LIKE '/auth/%' OR screen LIKE '/kyc/%'
         OR feature IN ('login', 'signup', 'onboarding_questionnaire', 'app_lock', 'kyc_pan')
         OR event_name IN ('action_completed', 'app_error', 'session_start', 'session_end'))
  ORDER BY timestamp DESC;
  ```

#### 6g (part 1) — Savings / metal jars (2026-12-07)
**Current flow check:** the gold/silver jar module in `lib/pages/savings_page/` is **not reachable** on `staging_phase2_2.0.3`:
- `SavingsPage` is only referenced by the `DigitalGoldPage` typedef (nothing opens it), `lib/main_savings_preview.dart` (a dev-only preview entry point) and an **unused** import in `dashboard.dart`.
- Nothing opens `MetalDetailsPage`, so `PaymentPage`, `WithdrawPage` and `TransactionHistoryPage` (only opened from it) are unreachable too.

→ No `metal_savings` events and no `/savings/*` screens for now. Instrument them if the jars come back.

**The one reachable page:** `TransactionDetailsPage` is opened from the Gold **redeem orders** list (a buy/sell order row) → named **`/gold/order_detail`** (new constant `AnalyticsScreen.goldOrderDetail`) in `redeem_orders_sections.dart`. It's covered by the Gold device check: open Gold → redeem orders → tap an order.

#### 6g (part 2) — Tracking (2026-12-07)
**Current flow check:** the ways to add a transaction that are reachable are the Track tab's add button (`track_graph_and_calendar_views.dart` → `_showAddTransactionBottomSheet`), the dashboard "add income" modal (balance card + notification panel), `QuickAddModal` (opened by voice shortcuts / `quickAddFromUrl` and the iOS back-tap guide), and native voice commands (`VoiceCommandService`, Siri / Android shortcuts). From dashboard notifications: quick goal contribution and quick loan EMI pay. The dashboard's simulated **auto-pay** runs without the user, so it is not tracked. All of these are modals, sheets or views inside tabs, so there are no new screens (`/tab/track` and `/tab/home` already exist).

**Events:**

| Moment | Event |
| :-- | :-- |
| Track tab: transaction added | `action_completed` **`transaction_added`** · `method=manual`, `amount_bucket`, plus `feature_used` `transaction_add` · `method=manual`, `category` (lowercase, spaces → `_`), `source_screen=/tab/track` |
| Dashboard: income added | same pair, `category=income`, `source_screen=/tab/home` |
| Quick-add modal: saved | same pair, `source_screen=quick_add_modal` |
| Add failed (Track tab) | `app_error` `TRANSACTION_ADD_FAILED` (`feature_area=tracking`) |
| Delete failed (Track tab) | `app_error` `TRANSACTION_DELETE_FAILED` |
| Graph period switched | `feature_used` `track_view_switch` · `tab` = `weekly` / `monthly` / `yearly` |
| Calendar toggled | `feature_used` `track_view_switch` · `tab` = `calendar` / `graph` |
| Voice / shortcut command (any native method call) | `feature_used` `voice_command` · `entry_point` = `addExpense` / `addIncome` / `addTransaction` / `quickAdd` / `quickAddFromUrl` / `quick_add_modal` (URL that only opens the modal), `outcome`; a save also sends `action_completed` `transaction_added` · `method=voice` |
| Notification: quick goal contribution | `feature_used` `goals` · `action=quick_contributed`, `source_screen=/tab/home` |
| Notification: quick loan EMI pay | `feature_used` `loan_tracker` · `action=emi_paid_quick` |

**Not tracked:** a *successful* transaction delete. No registry feature fits, and adding one means regenerating the SQL/Dart constants and redeploying `analytics-ingest`. Add it with the next registry change if wanted.

**`print()` cleanup:** `lib/services/supabase/supabase_transactions_api.dart` (51) now uses `debugPrint`. The Track pages, quick-add modal and voice service had none.

**Checks:** analyzer issue list identical before/after on the changed files (nothing new).

**Device check (final pass):**
- [ ] Track tab → add an expense → switch Weekly / Monthly / Yearly → toggle calendar on/off → delete a transaction; Home → add income; trigger a voice shortcut / quick-add (Siri, Android shortcut or back tap); tap a goal / loan notification → quick contribute / pay.
- [ ] BigQuery:
  ```sql
  SELECT FORMAT_TIMESTAMP('%H:%M:%S', timestamp) AS t, event_name, COALESCE(screen, feature) AS what,
         JSON_VALUE(properties, '$.method') AS method, JSON_VALUE(properties, '$.category') AS category,
         JSON_VALUE(properties, '$.tab') AS tab, JSON_VALUE(properties, '$.entry_point') AS entry_point,
         JSON_VALUE(properties, '$.action') AS action, JSON_VALUE(properties, '$.outcome') AS outcome
  FROM analytics_staging.app_events
  WHERE DATE(timestamp) = CURRENT_DATE()
    AND (feature IN ('transaction_add', 'track_view_switch', 'voice_command', 'goals', 'loan_tracker')
         OR event_name IN ('action_completed', 'app_error'))
  ORDER BY timestamp DESC;
  ```

#### 6g (part 3) — Content (2026-12-07)
**Current flow check:**
- **Not reachable:** `NewsPage` (only an unused import in `dashboard.dart`), `CreditCardFullDetailsPage` and the `CreditCardDetailsSheet.show` helper (nothing calls them). Skipped.
- **Reachable:** news reader (from the dashboard's hottest-news cards and from a story), the story viewer (dashboard news-story ring) → **feature slides** when the stories finish, calculators (dashboard "Calculator" tile; each calculator is a view inside the page, not a route), credit card categories (dashboard promo banner) → credit cards list.

**Screens named** (8 call sites):

| Screen | Opened from |
| :-- | :-- |
| `/news/reader` | `dashboard.dart` (`_openArticle`), `story_viewer_page.dart` ("read more" on a story) |
| `/profile/stories` | `dashboard.dart` (story ring → `StoryViewerPage`; the name comes from the planned list, where the page file lives under `profile_page/`) |
| `/feature_slides` | `story_viewer_page.dart` (after the last story) |
| `/calculators` | `dashboard.dart` (Calculator tile) |
| `/credit_cards/categories` | `dashboard_promo_banner.dart` |
| `/credit_cards` | `credit_card_categories_page.dart` ×2 (card stack, "Show all") |

**Events:**

| Moment | Event |
| :-- | :-- |
| Story viewer opened / all stories watched / article opened from a story | `feature_used` `stories` · `action` = `opened` / `completed` / `article_opened` |
| Feature slides watched to the end | `feature_used` `feature_tour` · `tour=feature_slides`, `action=completed` |
| News article bookmarked / unbookmarked / shared | `feature_used` `news` · `action` = `bookmarked` / `unbookmarked` / `shared` |
| Calculator opened | `feature_used` `calculators` · `calculator` = `emi` / `lumpsum` / `swp` / `fd` / `sip` / `ppf` / … (the calculator's id) |
| Credit cards filter chosen | `feature_used` `credit_cards` · `action=filtered`, `category` |
| "Apply Now" tapped (opens the partner link) | `feature_used` `credit_cards` · `action=apply_clicked`, `category` (the card's category, never the card or bank name) |

**`print()` cleanup:** `feature_slides_page.dart` (14) and `lib/services/news_service.dart` (2) now use `debugPrint`.

**Checks:** analyzer on the changed files: 83 → 67, nothing new.

**Device check (final pass):**
- [ ] Home → open a hottest-news card → bookmark + share; tap the story ring → watch all stories (→ feature slides to the end), open "read more" on one; Calculator tile → open 2 calculators; promo banner → credit card categories → Show all → filter → Apply Now.
- [ ] BigQuery:
  ```sql
  SELECT FORMAT_TIMESTAMP('%H:%M:%S', timestamp) AS t, event_name, COALESCE(screen, feature) AS what,
         JSON_VALUE(properties, '$.action') AS action, JSON_VALUE(properties, '$.category') AS category,
         JSON_VALUE(properties, '$.calculator') AS calculator, JSON_VALUE(properties, '$.tour') AS tour
  FROM analytics_staging.app_events
  WHERE DATE(timestamp) = CURRENT_DATE()
    AND (screen IN ('/news/reader', '/profile/stories', '/feature_slides', '/calculators', '/credit_cards', '/credit_cards/categories')
         OR feature IN ('news', 'stories', 'feature_tour', 'calculators', 'credit_cards'))
  ORDER BY timestamp DESC;
  ```

#### 6g (part 4) — Gifts / Hubble (2026-12-07)
**Current flow check:** `HubbleGiftsPage` is the dashboard's Gifts tab (index 3), so `/tab/gifts` already covers the screen. The store itself is Hubble's web SDK inside a WebView, so we can't see taps inside it. The app only receives what Hubble posts on its JavaScript channels: `app_ready` / `close` / `error` actions, `openOrdersHistory`, and Hubble's own **analytics events** (until now only printed to the debug log). External payment links (UPI apps) open outside the WebView. Purchases complete inside Hubble and are confirmed by the backend `/webhooks/hubble`, not in the app.

**Events:**

| Moment | Event |
| :-- | :-- |
| Store finished loading (`app_ready`) | `feature_used` `gifts` · `action=loaded`, `outcome=success` |
| Orders history opened | `feature_used` `gifts` · `action=orders_opened` |
| External payment app opened | `feature_used` `gifts` · `action=external_payment_opened` |
| **Any Hubble analytics event** | `feature_used` `gifts` · `action` = the Hubble event name, lowercased and cut to 40 chars, with anything that isn't a letter or `_` replaced by `_` (the event's payload is **never** sent) |
| Hubble `payment_success` | the above with `outcome=success`, plus `action_completed` **`gift_purchased`** |
| Load / SDK problems | `app_error` `GIFTS_SDK_URL_FAILED` (SSO URL fetch), `GIFTS_LOAD_TIMEOUT` (12 s), `GIFTS_WEB_ERROR`, `GIFTS_HTTP_ERROR`, `GIFTS_SDK_ERROR` (Hubble `error` action) |

**Open point for the final device pass:** the Hubble analytics event names aren't documented in the repo; only `payment_success` is mentioned (`Readme_Files/HUBBLE_PAYMENT_ANDROID_IMPLEMENTATION_PLAN.md`). Check in BigQuery what Hubble actually sends: (1) whether a purchase arrives as `payment_success` (else map the real name to `gift_purchased`); (2) the volume. If Hubble sends many view-level events, forward only a short allowlist.

**`print()` cleanup:** `lib/services/hubble_service.dart` (14) now uses `debugPrint`. The gifts pages had none.

**Checks:** analyzer on the gifts files: 14 → 0.

**Device check (final pass):**
- [ ] Gifts tab → wait for the store → browse a brand → open orders history → start a purchase (test payment if Hubble's staging allows) → back to Home.
- [ ] BigQuery:
  ```sql
  SELECT JSON_VALUE(properties, '$.action') AS action, COUNT(*) AS n, MIN(FORMAT_TIMESTAMP('%H:%M:%S', timestamp)) AS first_seen
  FROM analytics_staging.app_events
  WHERE DATE(timestamp) = CURRENT_DATE() AND feature = 'gifts'
  GROUP BY action ORDER BY n DESC;
  ```

#### 6h — Profile & settings (2026-12-07)
**Current flow check (Settings tab = `ProfilePage`):** reachable are Account → (Personal details, Change password, KYC, Biometric toggle, Account deletion), Choose your companion, Change profile picture, Customer support, Add widget (gallery sheet), iOS back tap guide, Logout ("Investments" only shows a coming-soon toast).
- **Not reachable / disabled, skipped:** `BankAccountsPage` → `LinkBankAccountPage`, `InvestmentsPage`, `NetWorthPage` (nothing opens them); the `_ReferButton` → `ReferAndInvitePage` (the button is never built, and the page class doesn't exist); **broker linking** (Groww / Upstox / Zerodha web views) only opens from `UpstoxOrderHelper.showBuyStockFlow`, which sits behind `AppConstants.brokersEnabled = false` or is commented out → `broker_link` and `/broker/*` stay unused until brokers are switched on.
- **Notifications** (the parallel notifications work touches these files, so the edits are additive single calls): taps in the dashboard notification panel and its "see all" sheet, and local push-notification taps.

**Screens named** (9 call sites):

| Screen | Opened from |
| :-- | :-- |
| `/profile/account`, `/profile/avatar`, `/profile/help`, `/profile/ios_back_tap_guide` | `profile_page.dart` |
| `/profile/personal_details`, `/profile/change_password`, `/profile/account_deletion` | `account_page.dart` |
| `/profile/avatar` (onboarding companion step) | `kyc_pan_page.dart`, `onboarding_questionnaire.dart` |

KYC (`/kyc/pan`) and Change profile picture (`/auth/profile_picture`) already log themselves (6f).

**Events:**

| Moment | Event |
| :-- | :-- |
| Personal details saved / failed | `feature_used` `profile_settings` · `action=personal_details_saved` · `app_error` `PROFILE_SAVE_FAILED` |
| Password changed | `feature_used` `profile_settings` · `action=password_changed` |
| Profile picture changed (from Settings) | `feature_used` `profile_settings` · `action=profile_picture_changed` |
| Companion changed (from Settings, not onboarding) | `feature_used` `profile_settings` · `action=companion_changed` |
| Logout | `feature_used` `profile_settings` · `action=logged_out` (recorded right before sign-out) |
| Biometric lock on / off | `feature_used` `app_lock` · `action` = `biometric_enabled` / `biometric_disabled`, `outcome` |
| Account deleted / failed | `action_completed` **`account_deleted`** · `app_error` `ACCOUNT_DELETE_FAILED` |
| Support email tapped / FAQ answer opened | `feature_used` `help_support` · `action` = `email_support` / `faq_opened` |
| Widget gallery opened | `feature_used` `home_widget` · `action=gallery_opened` |
| Back-tap guide: open iOS settings / test quick add | `feature_used` `voice_command` · `entry_point` = `back_tap_open_settings` / `back_tap_test` |
| In-app notification tapped (panel or sheet) | `feature_used` `notifications` · `action=opened`, `notification_type` (the notification's `type`, e.g. `bill_paid`, `goal`, `loan`) |
| Local push notification tapped | `feature_used` `notifications` · `action=push_tapped` |

**`print()` cleanup:** `choose_avatar_screen.dart` (9) now uses `debugPrint`. `push_notification_service.dart` was left alone to avoid conflicts with the notifications work (only the one tracking line was added).

**Checks:** analyzer on the changed files: 127 → 117, nothing new. `flutter test test/services/`: 27 passed.

**Device check (final pass):**
- [ ] Settings → Account → edit personal details → change password → biometric on/off; Choose companion → pick one; Change profile picture; Customer support → open an FAQ → email; Add widget; iOS back tap guide (iOS); tap a notification in the dashboard panel; Logout. Separately, on a test account: delete the account.
- [ ] BigQuery:
  ```sql
  SELECT FORMAT_TIMESTAMP('%H:%M:%S', timestamp) AS t, event_name, COALESCE(screen, feature) AS what,
         JSON_VALUE(properties, '$.action') AS action, JSON_VALUE(properties, '$.notification_type') AS notif,
         JSON_VALUE(properties, '$.entry_point') AS entry_point, JSON_VALUE(properties, '$.outcome') AS outcome
  FROM analytics_staging.app_events
  WHERE DATE(timestamp) = CURRENT_DATE()
    AND (screen LIKE '/profile/%' OR feature IN ('profile_settings', 'app_lock', 'help_support', 'home_widget', 'notifications', 'voice_command')
         OR event_name IN ('action_completed', 'app_error'))
  ORDER BY timestamp DESC;
  ```


#### 6i — Split (2026-12-07)
**Current flow check:** Split opens from the dashboard "Split Share" tile (`SplitMainPage`). Friend selection, find-friends (inline), group creation, the equal-split preview sheets and edit sheets are views or bottom sheets inside it, not routes.
- **Not reachable, skipped:** `AllGroupsPage` (and `EditGroupPage`, only opened from it), `AllSplitsPage`, `SelectGroup`, `GlobalDutchHistoryPage`, `UpiIdPromptBottomSheet`: nothing opens them.

**Screens named** (20 call sites):

| Screen | Opened from |
| :-- | :-- |
| `/split` | `dashboard.dart` (Split Share tile) |
| `/split/custom` (Dutch / itemised split) | `split_main_page.dart` ×3, `group_detail_page.dart`, `shared_list_screen.dart` ×2, `dutch_history_page.dart` |
| `/split/preview` (equal split detail) | `split_main_page.dart` |
| `/split/history_all` | `split_main_page.dart` (history icon) |
| `/split/history` | `group_bill_preview.dart` ×2 |
| `/split/dutch_history` | `custom_flow.dart` ×2 |
| `/split/find_friends` | `split_main_page.dart`, `create_group_bottom_sheet.dart` (full-screen "add friends") |
| `/split/shared_list` | `shared_splits_bottom_sheet.dart` ×2 (a friend's shared splits / groups) |
| `/split/group_detail` | `shared_list_screen.dart` |

**Events:**

| Moment | Event |
| :-- | :-- |
| Equal split created (`select_friends.dart`) | `feature_used` `split_bill` · `method=manual`, `participants_bucket`, `source_screen=/split` + `action_completed` **`split_created`** · `method=manual` |
| Dutch (itemised) split created (`custom_flow.dart`) | same pair with `method=dutch`, `source_screen=/split/custom` |
| Bill scanned (OCR, pre-started or manual) | `feature_used` `split_bill_scan` · `outcome` = `success` / `failure` |
| Group created / deleted / member added / removed (`SplitService`) | `feature_used` `split_group` · `action` = `created` (+ `participants_bucket`) / `deleted` / `member_added` / `member_removed` |
| Pay via UPI QR (`SplitService.paySplitWithUpiQr`, marks the share paid) | `feature_used` `split_settle` · `method=qr`, `outcome` + `action_completed` **`split_settled`** · `method=qr` on success |
| UTR submitted by payer | `feature_used` `split_settle` · `method=upi`, `outcome=pending` / `failure` |
| UPI payment approved by receiver | `feature_used` `split_settle` · `method=upi`, `outcome=success` + `split_settled` · `method=upi` |
| "Pay now" amount marked paid (direct payment) | `feature_used` `split_settle` · `method=cash`, `outcome` + `split_settled` · `method=cash` |
| Friend added / unfriended | `feature_used` `friends` · `action` = `added` / `removed` |
| Contact invited | `feature_used` `invite_friends` · `channel` = `whatsapp` / `sms` (`InviteMessageService.send` now returns the channel), `source_screen=/split/find_friends` |

Registry note: there is no `equal` method value, so equal splits use `manual`. A successful **split delete** is not tracked (no `action` property on `split_bill`); add with the next registry change if wanted. Split titles, names, phone numbers, amounts and UPI IDs are never sent.

**New helper:** `AppLogger.participantsBucket(n)` → `2` / `3-5` / `6-10` / `11+`.

**`print()` cleanup:** `split_service.dart` (192), `friend_service.dart` (13) and every split page/widget now use `debugPrint`.

**Checks:** analyzer on the changed files 870 → 611, no errors.

**Device check (T11):**
- [x] Split Share → create an equal split with friends → open it (preview) → pay via UPI QR or "Pay now" (mark paid); scan a bill → Dutch split; create a group; history icon; find friends → add a friend / invite a contact. (2026-12-07: core split, settle, scan, Dutch split, group create, history, and friend add verified in session `cb0f88fc`.)

### Step 7 — Rollup tables + scheduled queries (staging)
Files written 2026-12-08 (in [`analytics/sql/`](analytics/sql/)):

| File | What it does |
| :-- | :-- |
| [`sql/05_create_rollups_staging.sql`](analytics/sql/05_create_rollups_staging.sql) | Creates the 6 partitioned/clustered rollup tables in `analytics_staging` (`daily_active_users`, `daily_feature_usage`, `daily_user_feature_usage`, `daily_sessions`, `hourly_activity`, `daily_user_ids`). Safe to re-run. |
| [`sql/06_rollup_3day_staging.sql`](analytics/sql/06_rollup_3day_staging.sql) | Scans `app_events` once into a `TEMP TABLE` (deduped on `event_id`, IST day, `0.0.0+deploytest` excluded, `action_completed` actions mapped to features), then atomically rebuilds the last 3 IST days across all 6 rollup tables inside a transaction. |

**Console checklist:**
- [x] **A. Create rollup tables** — BigQuery → *+ (Compose new query)* → **More → Query settings → Location: `asia-south1` → Save** → paste `05_create_rollups_staging.sql` → *Run*. Expect 6 tables under `analytics_staging`.
- [x] **B. Backfill & test once manually** — new query tab (`asia-south1`) → paste `06_rollup_3day_staging.sql` → *Run*.
- [x] **C. Schedule every 3 hours** — in that same query tab, click **Schedule** → *Create scheduled query* → Name `analytics_staging_rollup_3h`, Repeats: **Custom → Every 3 hours**, Location: **`asia-south1`** → *Save*. (BigQuery may prompt you to enable the **BigQuery Data Transfer** / scheduled query permissions the first time.)
- [x] **D. Verify rollups** — run:
  ```sql
  SELECT day_ist, env, dau, sessions, logged_in_users
  FROM analytics_staging.daily_active_users
  ORDER BY day_ist DESC;

  SELECT feature, SUM(uses) AS uses, SUM(unique_users) AS unique_users
  FROM analytics_staging.daily_feature_usage
  GROUP BY feature
  ORDER BY uses DESC
  LIMIT 15;
  ```

**Result (2026-12-08):** `daily_active_users` populated (`2026-12-07`: 12 DAU / 8 sessions; `2026-12-05`: 2 DAU / 1 session, `staging`); `daily_feature_usage` top features populated (`bills_subscriptions` 20, `gifts` 20, `stock_analysis` 15, `chatbot` 12, etc.). Scheduled query `analytics_staging_rollup_3h` active in `asia-south1`.

### Step 8 — `admin-api` analytics endpoints (staging data)
Code written 2026-12-08 in the website repo `brokenomore-web/admin-api` (Express 5, `@google-cloud/bigquery` v8). **Moved from Render to Cloud Run** the same day (see Decisions log):

| File | What it does |
| :-- | :-- |
| `src/bigquery.js` | BigQuery client using the Cloud Run runtime identity (ADC); `GCP_SA_KEY` (raw/base64 JSON) only if a key is ever allowed. Location `asia-south1`, **1 GB `maximumBytesBilled` per query**, 30 s timeout. `env` → dataset map (`prod` → `analytics`, `staging` → `analytics_staging`); only these names reach SQL text, everything else is a query parameter. No credentials → analytics endpoints answer `503`, the rest of admin-api is unaffected. Missing dataset (prod before Step 11) → `503`. |
| `src/analytics.js` | The 5 queries, rollup tables only. Zero-fills days with no rows. |
| `src/routes/analytics.js` | `/admin/analytics/*`, mounted inside `adminRouter` (so `requireAdmin` applies). Validates `env` (prod/staging, default prod), `days` (1–90, default 30), `max_uses`, UUID. 10-min in-memory cache for aggregate endpoints. |
| `scripts/check-analytics.js` | Runs every query once with your own Google login (via `deploy.sh check`). |
| `Dockerfile`, `.dockerignore`, `.gcloudignore`, `deploy.sh` | Cloud Shell script: `preflight` / `secret` / `check` / `deploy` / `test`. `.env` is never uploaded. |
| `.env.example`, `README.md`, `lib/admin/client.ts` | Cloud Run setup documented; `render.yaml` deleted; Render wording removed from the admin client. |

Endpoint details (beyond Section 6.1):
- `overview`: `dau_today`, `wau` (7 d), `mau` (30 d) from `daily_user_ids`; `stickiness` = avg DAU over 30 d / MAU (%); `avg_session_seconds` weighted by timed sessions; `median_session_seconds_approx` = weighted mean of daily p50s; `daily[]` series.
- `features`: `uses`, `prev_uses` (previous period of the same length), `change_pct`, `unique_users` = distinct **signed-in** users over the range (from `daily_user_feature_usage`).
- `features/unused?max_uses=N`: active registry features with ≤ N uses (default 0).
- `users/:userId`: per-feature `uses`, `active_days`, `last_used_at`, `daily[]`, plus `profile` (name/email) from **prod** Supabase at request time; staging users usually get `profile: null`. Not cached. Each view writes a JSON `audit: analytics_user_view` log line (admin id, viewed user id, env, time); Step 9 moves this into a table.

**Cloud Run service settings** (`admin-api`): runs as `admin-api-analytics@brokenomore-504006.iam.gserviceaccount.com` (no key), ingress `all` + unauthenticated invoke (the browser calls it; every `/admin` route checks the Supabase admin token), min 0 / **max 2** instances, 512 MiB. Env: `SUPABASE_URL` = **prod** project, `SUPABASE_SERVICE_ROLE_KEY` from Secret Manager `admin-api-supabase-service-role-key`, `ALLOWED_ORIGINS=https://brokenomore.in,https://www.brokenomore.in`, `GCP_PROJECT_ID`, `BIGQUERY_LOCATION=asia-south1`.

**Checklist:**
- [x] **A. Service account** — `admin-api-analytics` created with **BigQuery Job User** (2026-12-08).
- [x] **B. Dataset read access** (done 2026-12-08) — BigQuery (Location `asia-south1`) → run [`analytics/sql/07_grant_admin_api_sa_staging.sql`](analytics/sql/07_grant_admin_api_sa_staging.sql).
- ~~C. Key~~ — blocked by org policy `iam.disableServiceAccountKeyCreation` (kept enforced; not needed on Cloud Run).
- [x] **C. Upload** (2026-12-08) — zip the `brokenomore-web/admin-api` folder **without `node_modules` and `.env`** → Cloud Shell → ⋮ → *Upload* → `unzip -o admin-api.zip` (the folder must be `admin-api/`).
- [x] **D. Preflight** (2026-12-08: SA ok, `roles/bigquery.jobUser`, `READER` on `analytics_staging`; prod `analytics` not yet, expected) — `bash admin-api/deploy.sh preflight` (expect `roles/bigquery.jobUser`, `READER` on `analytics_staging`).
- [x] **E. Secret** (2026-12-08: version 1 of `admin-api-supabase-service-role-key`, SA has accessor) — `bash admin-api/deploy.sh secret` → paste the **prod** Supabase `service_role` key (hidden input).
- [x] **F. Check queries** (2026-12-08: all 5 queries ran on staging, `OK`) — `bash admin-api/deploy.sh check` → runs all 5 queries as you against staging; expect `OK`.
- [x] **G. Deploy** (2026-12-08: revision `admin-api-00001-kl7`; URL **`https://admin-api-448142641323.asia-south1.run.app`**, alias `https://admin-api-37eezdvt4q-el.a.run.app`) — `bash admin-api/deploy.sh deploy` → note the URL.
- [x] **H. Test** (2026-12-08: health ok, both 401s, CORS allowed for brokenomore.in only) — `bash admin-api/deploy.sh test` → health OK, two `401`s, CORS allowed only for brokenomore.in.
- [x] **I. Switch the website** (2026-12-08: Vercel switched, `/admin` loads via Cloud Run) — Vercel → project → *Settings → Environment Variables* → `NEXT_PUBLIC_ADMIN_API_URL` = the Cloud Run URL → *Redeploy*. Sign in at `/admin`; existing pages must still load. Then commit `brokenomore-web` changes.
- [x] **J. Live analytics test** (2026-12-08: all 5 endpoints `200` from the admin's browser session on `env=staging`; overview `wau 12, mau 12`)
- [x] **K. Retire Render** (2026-12-08: the Render service was **deleted**, not suspended; `render.yaml` removed from `brokenomore-web`)

**Auto-deploy on push to `main`** (added 2026-12-08, asked by the user): [`admin-api/cloudbuild.yaml`](../brokenomore-web/admin-api/cloudbuild.yaml) builds **only** `admin-api/`, pushes `asia-south1-docker.pkg.dev/brokenomore-504006/cloud-run-source-deploy/admin-api:<sha>` and runs `gcloud run deploy admin-api --image=…`, which changes the image only (SA, env, secret, scaling stay). Trigger runs as a dedicated SA `admin-api-deployer` (`run.developer`, `artifactregistry.writer`, `logging.logWriter`, `iam.serviceAccountUser` on `admin-api-analytics` only). Not made from the Cloud Run "continuous deployment" button: that builds from the repo root, which holds the website's `package.json`.
- [x] **L. Upload** (2026-12-08; Cloud Shell renames repeat uploads to `admin-api_(N).zip`: unzip the newest) the new zip to Cloud Shell (`unzip -o admin-api.zip`; `deploy.sh` has a new step).
- [x] **M. CI permissions** (2026-12-08: `admin-api-deployer` created, 4 roles granted) — `bash admin-api/deploy.sh ci-setup` → expect 4 "granted" lines.
- [x] **N. Trigger** (2026-12-08: `admin-api-main` created, global) — Console → *Cloud Build* → *Triggers* → *Create trigger*, region **`global`** (same as the existing backend triggers and their GitHub connection; the build still deploys to the `asia-south1` service):
  - Name `admin-api-main`; Event **Push to a branch**.
  - Source: repository **`brokenomore-web`** (if it isn't listed: *Connect repository* → GitHub → authorise → pick `brokenomore-web`, in the same way the backend repo is connected); Branch `^main$`.
  - *Show included and ignored file filters* → Included files: `admin-api/**`.
  - Configuration: **Cloud Build configuration file** → location *Repository* → `admin-api/cloudbuild.yaml`.
  - Service account: `admin-api-deployer@brokenomore-504006.iam.gserviceaccount.com` → *Create*.
- [x] **O. First run** (2026-12-08: trigger build green, revision `admin-api-00002` serving, `/admin` loads) — commit + push `brokenomore-web` to `main` (it changes `admin-api/**`, so the trigger fires) → Cloud Build → *History* shows the build green → Cloud Run → `admin-api` → *Revisions* shows `admin-api-00002-…` → `bash admin-api/deploy.sh test` passes again.

### Step 9 — Admin dashboard analytics UI (website repo)
Done in two parts: **part 1** = analytics cards and charts (Section 6.3 items 1–4); **part 2** = User Activity Explorer + audit table (item 5). Both live on **`/admin/analytics`** ("Advanced analytics" in the sidebar). Part 1 was first pushed onto `/admin/dashboard` (`brokenomore-web` `b2dfa59`), then moved off it the same day.

**Page layout** (`brokenomore-web`):

| File | What it does |
| :-- | :-- |
| `app/admin/analytics/page.tsx` | Admin guard (same as the dashboard), shared sidebar, one control row for the whole page: **Staging / Production** (default **staging**, sent as `env=`; the API itself defaults to prod), **7 / 30 / 90 days** (`days=`), Refresh. Renders the two sections below. |
| `app/admin/analytics/usage.tsx` | Part 1, "App usage" section. |
| `app/admin/analytics/explorer.tsx` | Part 2, "User Activity Explorer" + "Access log". |
| `app/admin/analytics/shared.tsx` | Card, toggle, formatters shared by both. |
| `components/admin/AdminSidebar.tsx` | One sidebar for `/admin/dashboard`, `/admin/analytics` and `/admin/content/*` (Dashboard, **Advanced analytics**, then App content). `AdminShell.tsx` and the dashboard page now use it instead of their own copies. |
| `app/admin/dashboard/page.tsx` | Back to sign-ups only (the App usage section was removed). |

#### Part 1 — cards and charts
No admin-api change: it calls the 4 aggregate endpoints from Step 8 in parallel. Each card shows its own error; if all four fail with the same message (e.g. prod dataset missing until Step 11 → `503`) one banner with *Try again* replaces the cards. `401`/`403` signs the admin out.
- **Engagement cards:** Active today (`dau_today`, users + guest installs), Weekly active (`wau`, fixed 7 d), Monthly active (`mau`, fixed 30 d), Stickiness (`stickiness` %), Avg session (`avg_session_seconds`, with median ≈ `median_session_seconds_approx`).
- **Daily active users:** area chart of `daily[].dau` (zero-filled days included); tooltip adds signed-in users and sessions; subtitle gives total sessions and the peak day.
- **When people use the app:** 7×24 IST heatmap of `sessions` (Mon–Sun rows), one hue in 5 steps; hover shows sessions and active users for that hour. Scrolls sideways inside its card on phones.
- **Top features:** top 5 by `uses` (*Show all* expands), distinct signed-in `unique_users`, `change_pct` vs the previous period (*new* when the previous period had none).
- **Unused features:** active registry features with 0 uses; **≤ 5** switches to cold features (`max_uses=5`).

Numbers lag by up to 3 h (rollup schedule) plus 10 min (admin-api cache).

#### Part 2 — User Activity Explorer + audit table

| File | What it does |
| :-- | :-- |
| `admin-api/sql/001_admin_audit_log.sql` (new) | Creates `public.admin_audit_log` (`id`, `at`, `admin_id`, `admin_email`, `action`, `target_user_id`, `env`, `details` jsonb) + indexes. RLS on with no policies, grants revoked from `anon`/`authenticated`, trigger refuses UPDATE/DELETE. Safe to re-run. |
| `admin-api/src/audit.js` (new) | `writeAudit` (insert; also a JSON log line; throws → `503`), `readAudit` (newest first, `before` id cursor), `profilesById` (names/emails from `user_profiles` at request time; UUIDs only). |
| `admin-api/src/analytics.js` | `getActiveUsers`: signed-in users ranked by uses in the range (`daily_user_feature_usage`; ids only). |
| `admin-api/src/routes/analytics.js` | `GET /users?limit=25` (new, audited `analytics_user_list`), `GET /users/:userId` (now audited `analytics_user_view` **before** any data is read; replaces the Step 8 log line), `GET /audit?limit=25&before=` (new). None cached. |
| `admin-api/scripts/check-analytics.js`, `README.md` | Check runs the new query; endpoints + audit table documented. |

UI (`explorer.tsx`):
- **Find a user:** search production accounts by name/email (existing `/admin/users?search=`), or paste a user id (needed for staging users: admin-api reads the **prod** Supabase, so staging ids have no name). *Show most active users* loads the top 25 for the period, **only on click** (each load is audited).
- **User detail:** name/email/joined date (or "No production account"), copyable id, feature uses, features used, active days, last active, daily uses bar chart, per-feature table (uses, active days, last used). Changing env/period reloads it (and audits again).
- **Access log:** when (IST), admin email, action (*Viewed user* / *Listed active users*), user (name looked up at read time, else short id), env + days. 25 per page, *Load older entries*. Refreshes after every audited call.

**Checklist:**
- [x] **A. Audit table** (do this **before** B) — Supabase → **prod** project (the one in admin-api's `SUPABASE_URL`) → *SQL Editor* → paste `brokenomore-web/admin-api/sql/001_admin_audit_log.sql` → *Run*. Expect *Success, no rows*; *Table Editor* shows `admin_audit_log` (empty, RLS enabled).
- [x] **B. Deploy** — commit + push `brokenomore-web` `main`. It touches `admin-api/**`, so Cloud Build `admin-api-main` runs (revision `admin-api-00003-…`) **and** Vercel deploys the website.
- [x] **C. Sidebar** — `/admin/dashboard` shows sign-ups only; sidebar has *Advanced analytics* under *Dashboard*, highlighted on its page; content pages show the same sidebar.
- [x] **D. App usage** (Staging, 30 days) — cards match Step 8 J (`wau 12`, `mau 12` then); DAU points on 2026-12-05 and 2026-12-07; heatmap filled; Top features led by *Bills & subscriptions* / *Gifts*. 7/30/90 and Zero/≤ 5 reload; Refresh works.
- [x] **E. Production** — one red banner (prod dataset not created until Step 11); Explorer search still works (it reads Supabase), user detail shows "No feature use".
- [x] **F. Most active users** — *Show most active users* (Staging) lists the test accounts (ids, "No production account"); the access log gains a *Listed active users* row.
- [x] **G. User detail** — open one → stats, daily bars and feature table match its BigQuery rows; access log gains *Viewed user* with that id.
- [x] **H. Fail closed** (optional; skipped, the table already existed) — the audit table is the only gate: if A was skipped, opening a user shows "The audit log could not be written…" and no data.
- [x] **I. Append-only** (optional) — SQL Editor: `delete from public.admin_audit_log where id = 1;` → error `admin_audit_log is append-only`.


### Step 10 — Privacy
Three parts, one at a time: **part 1** = account-deletion purge job; **part 2** = Privacy Policy (`brokenomore-web/app/privacy`); **part 3** = Play Console Data Safety + App Store privacy answers.

#### Part 1 — account-deletion purge job (code written 2026-12-08)
**Current deletion flow (traced 2026-12-08):** the app calls `SupabaseProfileApi.deleteAccount()` → RPC `delete_user_account(p_user_id)` (migration 106, `SECURITY DEFINER`): deletes or hands off the user's Supabase rows, then `DELETE FROM auth.users`. The website's `/delete-account` page is an email request; staff then delete the user in Supabase. Neither touched BigQuery.

| File (this repo) | What it does |
| :-- | :-- |
| `database_migrations/120_analytics_deletion_queue.sql` (+ `_rollback`) | Table `public.analytics_deletion_queue` (`user_id` PK, `deleted_at`, `purged_at`, `attempts`, `last_error`, `result`; RLS on, service_role only) and an `AFTER DELETE` trigger on `auth.users` that queues the id (skips the deleted-user sentinel). If the insert failed, the account deletion would fail too (no silent gaps). |
| `analytics_purge/src/sql.js` | Pure SQL: one BigQuery transaction per batch (`@ids`): `app_events` rows with those `user_id`s + signed-out rows (`user_id IS NULL`) from the same `anonymous_id`s; `daily_user_feature_usage`; `daily_user_ids` (user id or those anonymous ids). Aggregates kept. Dataset name allowlisted (`analytics` / `analytics_staging`). Plus a read-only count version for dry runs. |
| `analytics_purge/src/main.js` | Cloud Run Job: reads up to 200 queue rows with `purged_at IS NULL` and `deleted_at` older than `PURGE_DELAY_HOURS` (48, min 2) via Supabase REST (service_role), runs the transaction (10 GB billing cap), stores `purged_at` + `result` (`job_id`, deleted rows per table). On error: `attempts + 1`, `last_error`, exit 1 (Cloud Run retries once; next day's run retries again). `DRY_RUN=1` only counts. |
| `analytics_purge/test/sql.test.js` | 4 unit tests (`npm test`): dataset allowlist, 3 deletes in one transaction, aggregates untouched, dry run read-only. |
| `analytics_purge/deploy.sh`, `Dockerfile` | Cloud Shell: `setup` / `secret` / `preflight` / `deploy` / `dry-run` / `run` / `schedule` / `logs`. `TARGET=prod` for Step 11. |
| `analytics/sql/08_grant_purge_sa_staging.sql` | `roles/bigquery.dataEditor` on `analytics_staging` for `analytics-purge@…`. |

Not covered: users deleted **before** migration 120 runs (no record of their ids). Staging test accounts only; T9 didn't delete an account.

**Checklist (staging):**
- [x] **A. Migration** (2026-12-08: staging; table confirmed by the dry run) — **staging** Supabase (`iienpmspigqoweqymfku`) → *SQL Editor* → run `database_migrations/120_analytics_deletion_queue.sql`. Expect success; *Table Editor* shows `analytics_deletion_queue` (empty). (Prod Supabase: at Step 11, with the prod job.)
- [x] **B. Code in Cloud Shell** (2026-12-08: zip upload) — upload a zip of this repo's `analytics/` + `analytics_purge/` folders **without `node_modules`** (or `git pull`), so `analytics_purge/` is next to `analytics/`.
- [x] **C. Service account** (2026-12-08) — `bash analytics_purge/deploy.sh setup` → expect `granted roles/bigquery.jobUser`.
- [x] **D. Dataset access** (2026-12-08: preflight shows WRITER) — BigQuery (Location `asia-south1`) → run `analytics/sql/08_grant_purge_sa_staging.sql`.
- [x] **E. Secret** (2026-12-08: `analytics-purge-staging-supabase-key`) — `bash analytics_purge/deploy.sh secret` → paste the **staging** Supabase `service_role` key (hidden).
- [x] **F. Preflight** (2026-12-08: all present) — `bash analytics_purge/deploy.sh preflight` → jobUser, dataset access, secret present.
- [x] **G. Deploy** (2026-12-08: job `analytics-purge-staging`) — `bash analytics_purge/deploy.sh deploy` (first run creates an Artifact Registry repo if asked: answer Y).
- [x] **H. Dry run, empty queue** (2026-12-08: execution `analytics-purge-staging-mgqqg`, `nothing to purge`) — `bash analytics_purge/deploy.sh dry-run` → log `nothing to purge` (proves Supabase + BigQuery access).
- [ ] **I. Real deletion test (in progress 2026-12-08)** — staging build: throwaway account signed up, used features, flushed, and deleted:
  - [x] Supabase staging SQL: `select * from analytics_deletion_queue;` → 1 row, `purged_at` null (2026-12-08).
  - [x] BigQuery: `SELECT COUNT(*) FROM analytics_staging.app_events WHERE DATE(timestamp) >= DATE_SUB(CURRENT_DATE(), INTERVAL 7 DAY) AND user_id = '<id>';` → **318** rows confirmed (2026-12-08).
  - [ ] After ≥ 2 h: `deploy.sh dry-run` → counts for `app_events` (and rollup tables after the next 3-h rollup).
  - [ ] After ≥ 48 h: `deploy.sh run` (or wait for the schedule) → log `purged` with counts; queue row has `purged_at` + `result`; the BigQuery count above = 0, also in `daily_user_feature_usage` / `daily_user_ids`.
- [x] **J. Schedule** (2026-12-08: `analytics-purge-staging-daily` ENABLED, `30 4 * * *` Asia/Kolkata, first run 2026-12-09 04:30 IST; confirm it in `deploy.sh logs` after that) — `bash analytics_purge/deploy.sh schedule` → `Scheduled analytics-purge-staging-daily: daily 04:30 IST`. Next day: `deploy.sh logs` shows a run.

---

## 0. Revision Summary (What Changed From v1)

| # | Area | v1 | v2 (this document) |
| :-- | :--- | :--- | :--- |
| 1 | Ingest host | `POST /ingest/events` on `admin-api` (Render) | Dedicated **`analytics-ingest` Cloud Run service** behind the existing gateway (`api.brokenomore.in/ingest`). `admin-api` becomes **read-only** for analytics. |
| 2 | Identity | Client-supplied `user_id` + `X-App-Key` | `user_id` is **derived server-side from the verified Supabase JWT**. Client `user_id` is ignored. `X-App-Key` is treated as a non-secret client identifier only. |
| 3 | Sessions | New session on every `resumed`; `duration_ms` from `session_end` | **30-minute inactivity timeout** (survives Razorpay / UPI / DigiLocker / Digio hops). Session duration **computed server-side** from first/last event. `session_end` is best-effort only. |
| 4 | Duplicates | `batch_id` "for idempotency", not used | Storage Write API default stream is at-least-once → **all rollups dedupe on `event_id`**. |
| 5 | Late events | Partition by device `timestamp` only | Added server-set **`received_at`**; rollups **re-process the last 3 days** every run. |
| 6 | Privacy | "Never log X" rule only | Server-side **per-event `properties` allowlist**, **no IP/user-agent storage**, **account-deletion purge job**, Privacy Policy + Play Data Safety disclosure (DPDP Act 2023). |
| 7 | Size limits | 100 events × 4 KB props > 256 KB body cap | `properties` capped at **2 KB**; 100 events fit inside 256 KB. |
| 8 | Environments | `prod` / `dev` | `prod` / `staging` / `dev`. |
| 9 | Dashboard queries | Raw-table queries, UTC filter + IST grouping mismatch | Dashboard reads **rollup tables only**; all date filters are IST-consistent. |
| 10 | Log cleanup | Audit all prints before shipping (blocker) | ~1,040 `print(` calls in `lib/` → cleanup is **incremental**, not a blocker. |
| 11 | Flutter reuse | `sqflite`/`hive`/NDJSON, generic NavigatorObserver | Use existing **Hive** dependency for the queue; add a dedicated `AnalyticsNavigatorObserver` alongside the existing observers in `main.dart`. |
| 12 | Cost | "Stay inside free tier" | Explicit **volume estimate**; storage will exceed the free tier at scale but cost stays at cents/month. |

---

## 1. End-to-End Architecture

```mermaid
flowchart LR
    A["Flutter App<br/>(AppLogger + Hive Queue)"] -->|"HTTPS POST /ingest/events<br/>(Batched JSON + Supabase JWT)"| G["GCP HTTPS LB → NGINX → Kong<br/>(api.brokenomore.in)"]
    G -->|"/ingest/*"| B["analytics-ingest<br/>(Cloud Run, Node.js)"]
    B -->|"Storage Write API (gRPC)<br/>default stream"| C["Google BigQuery<br/>(analytics.app_events)"]
    C -->|"Scheduled Rollups<br/>(dedupe + IST)"| R["BigQuery Rollup Tables<br/>(analytics.daily_*)"]
    R -->|"Read-only queries<br/>(maximumBytesBilled)"| D["admin-api<br/>(/admin/analytics/*)"]
    S["Supabase<br/>(user_profiles)"] -.->|"Read-time join<br/>(admin UI only)"| D
    D -->|"Authenticated JSON<br/>(requireAdmin)"| E["Next.js Admin Dashboard<br/>(/admin)"]
```

### Why This Architecture?
1. **Zero Flutter/System Noise:** Only explicit `AppLogger` calls are recorded. Framework warnings, widget rebuild logs, and third-party SDK chatter never enter the pipeline.
2. **Identical in Dev & Play Store:** `AppLogger` is standard Dart code, so release builds emit the same structured events as debug builds (tagged by `env`).
3. **Scales With the App, Not the Admin Panel:** Ingest is public, high-volume mobile traffic. At the 100k-concurrent load target with a 30s flush, that is on the order of **~3,000 req/s** at peak. It runs on autoscaling Cloud Run behind the existing gateway (rate limiting, TLS, WAF) instead of on the low-traffic `admin-api` on Render.
4. **No Long-Lived Keys:** `analytics-ingest` runs as a Cloud Run service account with BigQuery roles — **no service-account JSON key** is created or stored anywhere. `admin-api` gets a separate **read-only** service account.
5. **Trustworthy User Attribution:** `user_id` comes from the verified JWT, so per-user views in the admin dashboard cannot be spoofed by a modified APK.

---

## 2. Flutter Mobile App (`AppLogger`) Specification

### 2.1 Existing Logs (Incremental Cleanup — Not a Blocker)
There are roughly **1,040 `print(` calls** under `lib/`. Cleaning all of them before shipping `AppLogger` would stall the rollout, so:
1. Ship `AppLogger` first.
2. Clean up prints **module by module** as each feature area is instrumented (delete noise, convert meaningful business events to `AppLogger.track(...)`).
3. Wrap remaining debug prints in `if (kDebugMode)` or replace with `debugPrint` so they cost nothing in release.
4. Keep `AppLogger` **separate** from `FlutterError.onError` crash reporting so crash stack traces don't pollute product analytics. Handled, user-visible errors may still be emitted as `app_error` with a code only.

### 2.2 What `AppLogger` Captures Automatically

#### Sessions (30-Minute Inactivity Rule)
Payments (Razorpay, UPI apps) and KYC (DigiLocker / Digio) take the user **out of the app and back**. Starting a new session on every `resumed` would split one real session into several. Rules:
- Persist `session_id` and `last_activity_at` in Hive.
- On `AppLifecycleState.resumed` (and on cold start):
  - If `now - last_activity_at > 30 min` **or** no session exists → generate a new `session_id` and emit `session_start`.
  - Otherwise → **continue the existing session** (no new `session_start`).
- Update `last_activity_at` on every tracked event.
- On `AppLifecycleState.paused` → emit `session_end` (best-effort) and flush the queue.
- **Do not rely on `session_end` or `detached`.** The OS can kill the app before it is sent, and `detached` rarely fires on Android. Session duration is **computed server-side** as `MAX(timestamp) - MIN(timestamp)` per `session_id` (see Section 5.3).

#### Screen Navigation
- Add a new `AnalyticsNavigatorObserver` to `navigatorObservers` in `lib/main.dart` (alongside `appRouteObserver` and `_DismissKeyboardObserver`). Do **not** extend `RouteVisibilityObserver`; it invokes route builders to inspect widget types, which is too heavy for analytics.
- Emit `screen_view` on `didPush`, `didPop` (for the newly visible route), and `didReplace`, using `route.settings.name`.
- **Naming convention required:** many routes are anonymous `MaterialPageRoute`s. Every instrumented screen must pass `RouteSettings(name: '/feature/screen')`. Routes without a name do **not** emit `screen_view` (the server rejects `screen_view` without `screen`).

#### Explicit Feature Usage
```dart
AppLogger.track(
  eventName: 'feature_used',
  feature: 'split_bill',           // must exist in the feature registry
  properties: {'method': 'qr'},    // must pass the per-event allowlist
);
```

### 2.3 Offline Queue & Batching Rules
- **Local Persistence:** Use **Hive** (already a dependency: `hive`, `hive_flutter`) with a dedicated box, e.g. `analytics_queue`. No new storage dependency.
- **Flush Triggers:**
  - Batch reaches **20 events**, OR
  - **30 seconds** since the last flush (while foregrounded), OR
  - App moves to background (`AppLifecycleState.paused`).
- **Limits & Retries:**
  - Max **100 events per HTTP request**, max **256 KB** body.
  - Retry on `429` / `5xx` / network failure with exponential backoff + jitter (5s → 15s → 60s → 5 min cap). Honour `Retry-After` if present.
  - Cap the offline queue at **5,000 events** (drop oldest).
  - Remove events from the queue **only** after a `202` that acknowledges them.
- **Auth:** Attach the current Supabase access token as `Authorization: Bearer <jwt>` when logged in. If the token is expired, refresh via the Supabase client before flushing; never block the UI on analytics.
- **Environment Tagging:** `env` is set from the build flavor / app env config: `prod`, `staging`, or `dev`. Debug builds do **not** send events unless an explicit `ANALYTICS_DEBUG_SEND=true` flag is set.
- **Never block or crash:** every `AppLogger` call is fire-and-forget and wrapped in `try/catch`.
- **Ingest URL per env:** `prod` → `https://api.brokenomore.in/ingest/events`; `staging` → the `analytics-ingest-staging` Cloud Run `run.app` URL (no gateway on staging). Supplied via `env/<name>.json` like `BACKEND_URL`.

### 2.4 Privacy & Data Hygiene (Client Side)
- **Never** put names, phone numbers, emails, PAN, Aadhaar, addresses, auth tokens, OTPs, full card/bank/UPI IDs, amounts tied to identity documents, chat/message content, or SMS content in `properties`.
- `user_id` is **not** placed in the event body; the server derives it from the JWT.
- On logout: clear the in-memory user context; the next session is attributed via `anonymous_id` until the next login.

### 2.5 Route Naming Convention
**Format:** `/<area>/<screen>` — lowercase, `snake_case` segments, no IDs or user data in the name (never `/goals/detail/<goal_id>`). The area's landing page is just `/<area>`.

**How names are attached:** `slideFromRight(page, name: '/gold/buy')`, `noTransitionRoute(page, name: ...)` or `MaterialPageRoute(settings: const RouteSettings(name: '/gold/buy'), ...)`. Names live as constants in a generated/central Dart file (Step 4/5), never as string literals scattered across pages.

**What is a screen:**
- Full pages pushed on the navigator → named route → `screen_view` automatically.
- Bottom tabs → `/tab/home`, `/tab/track`, `/tab/ai`, `/tab/gifts`, `/tab/settings`, emitted explicitly on tab switch.
- Bottom sheets, dialogs, modals → **not** screens. If the interaction matters, emit `feature_used` instead.
- WebViews (brokers, DigiLocker) → named like pages (`/broker/groww`, `/kyc/digilocker`).

**Planned screen names** (finalized module by module in Step 6; the file → name mapping is decided then):

| Area | Screens |
| :-- | :-- |
| Tabs | `/tab/home`, `/tab/track`, `/tab/ai`, `/tab/gifts`, `/tab/settings` |
| Splash | `/splash`, `/splash/core_pack`, `/splash/no_internet` |
| Auth | `/auth/login`, `/auth/signup`, `/auth/enter_phone`, `/auth/enter_otp`, `/auth/verify_phone`, `/auth/verify_email`, `/auth/reset_password`, `/auth/details`, `/auth/profile_picture`, `/auth/upi`, `/auth/onboarding`, `/auth/ready`, `/auth/app_lock` |
| KYC | `/kyc/pan`, `/kyc/digilocker` |
| Split | `/split`, `/split/groups`, `/split/all`, `/split/custom`, `/split/preview`, `/split/group_preview`, `/split/group_detail`, `/split/group_edit`, `/split/history`, `/split/history_all`, `/split/dutch_history`, `/split/dutch_history_all`, `/split/find_friends`, `/split/select_friends`, `/split/select_group`, `/split/shared_list` |
| Bills | `/bills`, `/bills/add`, `/bills/detail`, `/bills/one_time_detail`, `/bills/settings` |
| Loans | `/loans`, `/loans/add`, `/loans/analyze`, `/loans/calculate`, `/loans/amortization`, `/loans/settings` |
| Goals | `/goals`, `/goals/create`, `/goals/detail`, `/goals/invest`, `/goals/investment_bill`, `/goals/investment_success` |
| Gold | `/gold`, `/gold/digital`, `/gold/goal`, `/gold/savings`, `/gold/price`, `/gold/buy`, `/gold/buy_success`, `/gold/sell`, `/gold/sell_success`, `/gold/pan_verification`, `/gold/receipts`, `/gold/receipt_detail`, `/gold/redeem_checkout`, `/gold/redeem_orders`, `/gold/redeem_tracking`, `/gold/faq` |
| Savings | `/savings`, `/savings/metal_details`, `/savings/payment`, `/savings/withdraw`, `/savings/transactions`, `/savings/transaction_detail` |
| AI | `/ai/market_collection`, `/ai/stock_detail` (chat itself is `/tab/ai`) |
| Content | `/calculators`, `/credit_cards`, `/credit_cards/categories`, `/credit_cards/detail`, `/news`, `/news/reader`, `/feature_slides` |
| Profile | `/profile/account`, `/profile/personal_details`, `/profile/change_password`, `/profile/avatar`, `/profile/bank_accounts`, `/profile/link_bank`, `/profile/investments`, `/profile/net_worth`, `/profile/help`, `/profile/account_deletion`, `/profile/ios_back_tap_guide`, `/profile/stories` |
| Brokers | `/broker/groww`, `/broker/upstox`, `/broker/zerodha` |

---

## 3. Event Contract (Mobile ↔ `analytics-ingest` ↔ BigQuery)

### 3.1 HTTP Ingestion Endpoint
- **URL:** `POST https://api.brokenomore.in/ingest/events` (routed by Kong to `analytics-ingest`)
- **Headers:**
  - `Content-Type: application/json`
  - `X-App-Key: <INGEST_APP_KEY>` — identifies the client build. **Not a secret** (it is extractable from the APK); used for coarse filtering and rotation per app version only.
  - `Authorization: Bearer <supabase_jwt>` — **required for logged-in users**. Optional for pre-login events.

### 3.2 Request Body Schema
```json
{
  "batch_id": "9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d",
  "events": [
    {
      "event_id": "550e8400-e29b-41d4-a716-446655440000",
      "timestamp": "2026-12-04T10:30:00.123Z",
      "anonymous_id": "f47ac10b-58cc-4372-a567-0e02b2c3d479",
      "session_id": "7c9e6679-7425-40de-944b-e07fc1f90ae7",
      "event_name": "feature_used",
      "feature": "split_bill",
      "screen": "/split/create",
      "platform": "android",
      "app_version": "2.0.3+45",
      "env": "prod",
      "duration_ms": null,
      "properties": {
        "method": "qr"
      }
    }
  ]
}
```

### 3.3 Field Definitions
| Field | Type | Required | Set By | Description |
| :--- | :--- | :---: | :---: | :--- |
| `batch_id` | `string (UUID)` | Yes | Client | Unique ID for the HTTP batch (tracing/logging only). |
| `event_id` | `string (UUID)` | Yes | Client | Unique per event; **dedupe key** in BigQuery. |
| `timestamp` | `string (ISO-8601 UTC)` | Yes | Client | Device time the event occurred. |
| `anonymous_id` | `string (UUID)` | Yes | Client | Per-install UUID generated on first launch, stored in Hive. |
| `session_id` | `string (UUID)` | Yes | Client | Session UUID per the 30-min inactivity rule. |
| `event_name` | `string` | Yes | Client | Canonical event type (Section 3.4). |
| `feature` | `string \| null` | Conditional | Client | Registry key; required for `feature_used`. |
| `screen` | `string \| null` | Conditional | Client | Route name; required for `screen_view`. |
| `platform` | `string` | Yes | Client | `android`, `ios`, or `web`. |
| `app_version` | `string` | Yes | Client | Version + build number (e.g. `2.0.3+45`). |
| `env` | `string` | Yes | Client | `prod`, `staging`, or `dev`. |
| `duration_ms` | `integer \| null` | No | Client | Timed flows only (e.g. KYC duration). Not used for session length. |
| `properties` | `object` | No | Client | Flat key-value map, **max 2 KB** serialized, allowlisted keys only. |
| `user_id` | `string \| null` | — | **Server** | From verified JWT `sub`. Any client-sent `user_id` is discarded. |
| `received_at` | `timestamp` | — | **Server** | Server receive time. |

**Size math:** 100 events × (~2 KB `properties` + ~0.4 KB base fields) ≈ 240 KB, which fits in the 256 KB body limit.

### 3.4 Canonical `event_name` Values
- `session_start` — New session started (per the 30-min rule).
- `session_end` — App backgrounded (best-effort; not used for duration).
- `screen_view` — User navigated to a named screen (`screen` required).
- `feature_used` — User interacted with a registered feature (`feature` required).
- `action_completed` — Key conversion succeeded (e.g., gold purchase, split settled, KYC verified, goal created).
- `app_error` — Handled application error (`properties.error_code` only; no messages containing user data).

### 3.5 Canonical Feature Registry & Property Allowlist
A single source of truth, versioned in the repo at **[`analytics/feature_registry.json`](analytics/feature_registry.json)** (created in Step 1), consumed by:
- the Flutter app (generated Dart constants, so typos fail at compile time),
- `analytics-ingest` (validation + property allowlist),
- BigQuery `analytics.feature_registry` (for unused-feature detection).

```json
{
  "features": [
    { "feature": "split_bill", "display_name": "Split Bill", "category": "payments",
      "allowed_properties": ["method", "participants_bucket"] },
    { "feature": "digital_gold_buy", "display_name": "Buy Digital Gold", "category": "investments",
      "allowed_properties": ["source_screen"] },
    { "feature": "chatbot", "display_name": "AI Chatbot", "category": "assistant",
      "allowed_properties": ["entry_point"] }
  ],
  "event_properties": {
    "app_error": ["error_code"],
    "action_completed": ["action"]
  }
}
```
The real file extends this example with:
- `version` / `updated_on` — bump `version` on every change.
- `is_active` on each feature — set to `false` to retire a feature; never delete entries.
- `property_rules` — every allowed property key has a rule (`enum` with `values`, `string` with `max_length`, `bool`, or `int` with `min`/`max`). Values failing their rule are stripped server-side.
- `actions` — the canonical values for `properties.action` on `action_completed` (e.g. `gold_bought`, `split_settled`, `kyc_verified`).

- **Rule:** every `feature_used` event must use a registered `feature` key.
- **Rule:** any `properties` key not on the allowlist for that event/feature is **stripped server-side** (and counted in a `rejected_properties` metric). Numeric values that could identify a user (exact amounts, counts of contacts) should be **bucketed** (e.g. `participants_bucket: "3-5"`).

### 3.6 Server Responses
- `202 Accepted`: `{ "accepted": 20, "rejected": 0 }` — client deletes the batch from its queue.
- `400 Bad Request`: Malformed JSON / invalid batch — client **drops** the batch (no infinite retry).
- `401 Unauthorized`: Invalid/expired JWT — client refreshes the token once and retries; if still 401, sends the batch without `Authorization` (events become anonymous).
- `413 Payload Too Large`: > 100 events or > 256 KB — client splits the batch.
- `403 Forbidden`: unknown `X-App-Key` (build rotated out) — client **drops** the batch.
- `429 Too Many Requests` / `5xx`: keep in queue, retry with backoff (`503` carries `Retry-After`).

Individual invalid events inside an otherwise valid batch are dropped and counted in `rejected`; the batch still returns `202`.

---

## 4. Server Ingestion (`analytics-ingest` on Cloud Run → BigQuery)

### 4.1 Service & Routing
- **New Cloud Run service:** `analytics-ingest` (Node.js / Express), same region as the existing backend.
- **Ingress:** `internal-and-cloud-load-balancing` (same pattern as the backend since 2026-11-13). Public access only via the gateway.
- **Gateway:** add a Kong route `/ingest/*` → `analytics-ingest`, with Kong rate limiting (per JWT `sub` when present, per IP otherwise).
- **Autoscaling:** set `min-instances` ≥ 1 for prod to avoid cold-start retries; set `max-instances` sized to the load target; concurrency ~80–250 (the handler is I/O-bound).
- **Separate from `admin-api`:** `admin-api` no longer handles ingest. It only reads from BigQuery (Section 6).

### 4.2 Request Handling
1. `express.json({ limit: '256kb' })`.
2. Check `X-App-Key` against the allowed key list (reject unknown builds; supports rotation).
3. If `Authorization` is present → verify the Supabase JWT (JWKS / project JWT secret) → `user_id = sub`. If absent → `user_id = null`.
4. Validate each event against Section 3.3; enforce the feature registry; strip non-allowlisted `properties`.
5. **Clock skew:** if `timestamp` is > 24h in the future or > 7 days in the past relative to `received_at`, clamp `timestamp` to `received_at` and set `properties.clock_adjusted = true`.
6. Set `received_at = now()`.
7. **Do not store** request IP, `User-Agent`, or headers. IP is used **only in memory** for rate limiting.
8. Append rows to BigQuery; respond `202` only after the append succeeds.

### 4.3 Streaming to BigQuery (Storage Write API)
- Use **`@google-cloud/bigquery-storage`** (`managedwriter` JSON writer) on the **default stream**, not legacy `tabledata.insertAll`.
- Create **one long-lived writer/connection per instance** and reuse it; do not open a gRPC connection per request.
- The default stream is **at-least-once**: client retries and server retries can produce duplicate rows. This is accepted at write time and handled by dedupe in every rollup (Section 5.3).
- **Networking:** if `analytics-ingest` uses Direct VPC egress with all traffic routed through the VPC, enable **Private Google Access** on the subnet so BigQuery traffic does **not** consume Cloud NAT ports.

### 4.4 Identity & Configuration
- **Runtime service account** `analytics-ingest@<project>.iam.gserviceaccount.com` with:
  - `roles/bigquery.dataEditor` on the `analytics` dataset only (not project-wide).
- **No JSON key file.** Cloud Run provides credentials automatically.
- **Environment variables / Secret Manager:**
  - `GCP_PROJECT_ID`
  - `BIGQUERY_DATASET=analytics`
  - `BIGQUERY_TABLE=app_events`
  - `INGEST_APP_KEYS` (comma-separated allowed keys)
  - `SUPABASE_JWT_SECRET` or `SUPABASE_JWKS_URL` (Secret Manager)
- **Staging:** a separate `analytics-ingest-staging` service writing to a separate dataset (`analytics_staging`), mirroring the staging backend. Staging has **no gateway**: the app calls its `run.app` URL directly, so this service uses ingress `all`, a low `max-instances`, and relies on the app-key + JWT checks (decision 2026-12-05).
- **Deploys:** no local `gcloud`; deployed from **Cloud Shell** with a script in `analytics_ingest/`.

### 4.5 Observability
- Log per batch: `batch_id`, accepted/rejected counts, latency. **Never log event `properties` or JWTs.**
- Cloud Monitoring alerts: 5xx rate, append latency, rejected-event ratio spikes (indicates a bad app release).

---

## 5. Google BigQuery Schema, Rollups & Cost

### 5.1 Raw Table DDL (`analytics.app_events`)
```sql
CREATE SCHEMA IF NOT EXISTS analytics
OPTIONS (location = 'asia-south1');

CREATE TABLE IF NOT EXISTS analytics.app_events (
  event_id      STRING    NOT NULL,
  timestamp     TIMESTAMP NOT NULL,   -- device time (UTC, clamped if skewed)
  received_at   TIMESTAMP NOT NULL,   -- server time
  user_id       STRING,               -- from verified JWT; NULL if anonymous
  anonymous_id  STRING    NOT NULL,
  session_id    STRING    NOT NULL,
  event_name    STRING    NOT NULL,
  feature       STRING,
  screen        STRING,
  platform      STRING    NOT NULL,
  app_version   STRING    NOT NULL,
  env           STRING    NOT NULL,
  duration_ms   INT64,
  properties    JSON
)
PARTITION BY DATE(timestamp)
CLUSTER BY env, event_name, feature
OPTIONS (
  description = 'Application usage events (events only, no profile/PII fields)',
  partition_expiration_days = 395,
  require_partition_filter = TRUE
);
```
- `require_partition_filter = TRUE` makes BigQuery reject any query that forgets a date filter.
- `partition_expiration_days = 395` keeps ~13 months of raw events; rollups are kept indefinitely.

### 5.2 Feature Registry Table
```sql
CREATE TABLE IF NOT EXISTS analytics.feature_registry (
  feature       STRING NOT NULL,
  display_name  STRING NOT NULL,
  category      STRING,
  is_active     BOOL   NOT NULL,   -- FALSE for retired features
  added_on      DATE
);
```
Loaded from `analytics/feature_registry.json` via the generated MERGE in `analytics/sql/02_seed_feature_registry_<env>.sql` (`analytics/tools/generate_registry_sql.js`). Re-run it whenever the registry changes.

### 5.3 Rollup Tables (Dedupe + IST + Late Events)
Scheduled Queries run **every 3 hours** (decision 2026-12-05, see Section 5.5) and rebuild the **last 3 IST days** each run (`MERGE` or delete-and-insert by `day_ist`), so late events from offline queues are captured.

**Common deduped source (used by every rollup):**
```sql
WITH deduped AS (
  SELECT *
  FROM `analytics.app_events`
  WHERE DATE(timestamp) >= DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 4 DAY) -- partition pruning (UTC, 1-day buffer)
    AND DATE(timestamp, 'Asia/Kolkata') >= DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 3 DAY)
  QUALIFY ROW_NUMBER() OVER (PARTITION BY event_id ORDER BY received_at) = 1
)
```

| Rollup Table | Grain | Columns |
| :--- | :--- | :--- |
| `analytics.daily_active_users` | `day_ist, env` | `dau`, `sessions`, `logged_in_users`, `anonymous_installs` |
| `analytics.daily_feature_usage` | `day_ist, env, feature` | `uses`, `unique_users` |
| `analytics.daily_user_feature_usage` | `day_ist, env, user_id, feature` | `uses`, `last_used_at` |
| `analytics.daily_sessions` | `day_ist, env` | `sessions`, `avg_session_seconds`, `p50_session_seconds`, `p90_session_seconds` |
| `analytics.hourly_activity` | `day_ist, env, day_of_week, hour_ist` | `sessions`, `active_users` |
| `analytics.daily_user_ids` | `day_ist, env, actor_id` | (one row per active actor per day; used for WAU/MAU distinct counts) |

**Server-side session duration (`daily_sessions`):**
```sql
, sessions AS (
  SELECT
    env,
    session_id,
    DATE(MIN(timestamp), 'Asia/Kolkata') AS day_ist,
    TIMESTAMP_DIFF(MAX(timestamp), MIN(timestamp), SECOND) AS session_seconds
  FROM deduped
  GROUP BY env, session_id
)
SELECT
  day_ist, env,
  COUNT(*) AS sessions,
  ROUND(AVG(session_seconds), 1) AS avg_session_seconds,
  APPROX_QUANTILES(session_seconds, 100)[OFFSET(50)] AS p50_session_seconds,
  APPROX_QUANTILES(session_seconds, 100)[OFFSET(90)] AS p90_session_seconds
FROM sessions
WHERE session_seconds BETWEEN 1 AND 14400   -- 1s to 4h
GROUP BY day_ist, env;
```

### 5.4 Cost Controls
1. **Dashboard reads rollup tables only.** Raw `app_events` is queried only by scheduled rollups and the account-deletion job.
2. `require_partition_filter = TRUE` on the raw table.
3. **Never `SELECT *`** in application queries.
4. `maximumBytesBilled` on every `admin-api` BigQuery call (e.g. 1 GB).
5. GCP **budget alert** on the BigQuery SKU (e.g. ₹500 / $5 per month).

### 5.5 Volume & Cost Estimate
| Assumption | Value |
| :--- | :--- |
| Daily active users | 10,000 |
| Events per user per day | ~150 |
| Avg stored row size | ~400 B |
| **Raw data per month** | **~18 GB** |

- **Storage:** exceeds the 10 GiB free tier at this scale, but active storage is ~$0.02/GB/month, so ~13 months retained ≈ 230 GB ≈ **~$4–5/month** (less after the 90-day long-term discount).
- **Ingestion:** Storage Write API is free up to 2 TiB/month.
- **Queries:** hourly 3-day rollups scan ~2 GB/run ≈ 1.4 TB/month. **This exceeds the 1 TiB free query tier**; cut it by running rollups **every 3 hours** (≈ 0.5 TB/month) or by narrowing the rebuild window to 2 days. **Decided 2026-12-05: every 3 hours.** Revisit this table once real volumes are known.

---

## 6. Analytics API & Admin Dashboard

### 6.1 `admin-api` Endpoints (Read-Only)
All under `/admin/analytics/*`, protected by `requireAdmin`, using a **read-only service account** (`roles/bigquery.dataViewer` on `analytics` + `roles/bigquery.jobUser`). `admin-api` runs on Cloud Run as that account (moved from Render 2026-12-08), so there is no key to store or rotate.

| Endpoint | Source Table | Powers |
| :--- | :--- | :--- |
| `GET /admin/analytics/overview?days=30` | `daily_active_users`, `daily_user_ids`, `daily_sessions` | DAU/WAU/MAU, stickiness, avg/p50 session length |
| `GET /admin/analytics/heatmap?days=30` | `hourly_activity` | 7×24 IST heatmap |
| `GET /admin/analytics/features?days=30` | `daily_feature_usage` | Feature leaderboard + trend vs previous period |
| `GET /admin/analytics/features/unused?days=30` | `feature_registry` ⟕ `daily_feature_usage` | Cold / unused features |
| `GET /admin/analytics/users?days=30&limit=25` | `daily_user_feature_usage` + Supabase `user_profiles` | Explorer: most active users (audited) |
| `GET /admin/analytics/users/:userId?days=30` | `daily_user_feature_usage` + Supabase `user_profiles` | User Activity Explorer (audited) |
| `GET /admin/analytics/audit?limit=25&before=` | Supabase `admin_audit_log` | Access log |

All endpoints default to `env = 'prod'` and accept `env=staging` for QA.

### 6.2 Example Queries (Against Rollups)

#### A. DAU / WAU / MAU
```sql
-- DAU series
SELECT day_ist, dau, sessions
FROM `analytics.daily_active_users`
WHERE env = 'prod'
  AND day_ist >= DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 30 DAY)
ORDER BY day_ist DESC;

-- MAU (rolling 30 IST days)
SELECT COUNT(DISTINCT actor_id) AS mau
FROM `analytics.daily_user_ids`
WHERE env = 'prod'
  AND day_ist > DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 30 DAY);
```
`actor_id = COALESCE(user_id, anonymous_id)`. Note: a user who logs in mid-day may be counted once under each ID for that day; this is acceptable for trend reporting.

#### B. Peak Usage Heatmap
```sql
SELECT day_of_week, hour_ist, SUM(sessions) AS sessions
FROM `analytics.hourly_activity`
WHERE env = 'prod'
  AND day_ist >= DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 30 DAY)
GROUP BY day_of_week, hour_ist
ORDER BY day_of_week, hour_ist;
```

#### C. Feature Leaderboard
```sql
SELECT feature, SUM(uses) AS total_uses
FROM `analytics.daily_feature_usage`
WHERE env = 'prod'
  AND day_ist >= DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 30 DAY)
GROUP BY feature
ORDER BY total_uses DESC;
```
Unique users over a multi-day range cannot be summed from daily rows; compute them from `daily_user_feature_usage` (`COUNT(DISTINCT user_id)`) when needed.

#### D. Unused Features
```sql
SELECT r.feature, r.display_name, r.category
FROM `analytics.feature_registry` r
LEFT JOIN (
  SELECT DISTINCT feature
  FROM `analytics.daily_feature_usage`
  WHERE env = 'prod'
    AND day_ist >= DATE_SUB(CURRENT_DATE('Asia/Kolkata'), INTERVAL 30 DAY)
    AND uses > 0
) u ON r.feature = u.feature
WHERE r.is_active
  AND u.feature IS NULL
ORDER BY r.category, r.display_name;
```

### 6.3 Admin Dashboard Sections (`/admin/analytics`, "Advanced analytics")
1. **Engagement Overview:** DAU / WAU / MAU cards, stickiness (`DAU / MAU`), avg + median session length.
2. **Peak Usage Heatmap:** 7×24 IST grid.
3. **Feature Adoption Leaderboard:** most-used features, unique users, trend vs previous period.
4. **Unused / Cold Features Panel:** registry features with 0 (or near-zero) usage in the last 7/30 days.
5. **User Activity Explorer:** search by `user_id`; `admin-api` fetches display name/email from Supabase `user_profiles` **at request time** and returns it to the admin UI only. Names are never written to BigQuery. Access to this view is logged (admin id, viewed user id, timestamp) for audit, in the append-only Supabase table `admin_audit_log`, written before any data is returned (Step 9).

---

## 7. Privacy, Compliance & Data Lifecycle

1. **Events only:** no profile/PII fields in BigQuery (see Data Principle at the top). Enforced by the server-side allowlist, not just by convention.
2. **No network identifiers stored:** IP address and `User-Agent` are never persisted.
3. **Personal data status:** `user_id` and `anonymous_id` are pseudonymous identifiers and are still personal data under the **DPDP Act 2023**, so the obligations below apply.
4. **Disclosure:**
   - Update the Privacy Policy to describe in-app usage analytics (what is collected, purpose, retention).
   - Update the **Play Console Data Safety** form under *App activity → App interactions* (and the iOS App Privacy section).
5. **Account deletion:** when a user deletes their account, a purge job removes their analytics rows (implemented in Step 10 part 1: `auth.users` delete trigger → `analytics_deletion_queue` → daily Cloud Run Job `analytics-purge-<env>`, 48 h after deletion; it also removes the same installs' signed-out rows). The original sketch:
   ```sql
   DELETE FROM `analytics.app_events`
   WHERE user_id = @user_id
     AND DATE(timestamp) >= DATE_SUB(CURRENT_DATE(), INTERVAL 400 DAY);

   DELETE FROM `analytics.daily_user_feature_usage` WHERE user_id = @user_id;
   DELETE FROM `analytics.daily_user_ids`           WHERE actor_id = @user_id;
   ```
   Aggregate rollups (`daily_active_users`, `daily_feature_usage`, etc.) contain no identifiers and are kept.
   Batch deletions (e.g. once per day) to limit DML cost.
6. **Retention:** raw events ~13 months (`partition_expiration_days = 395`); per-user rollups 13 months; aggregate rollups indefinitely.
7. **Access:** only `analytics-ingest` can write; only `admin-api` (read-only SA) and the rollup scheduler can read raw data.

---

## 8. Phased Rollout Checklist

### Phase 0: Decisions & Contracts
- [x] Create `analytics/feature_registry.json` (features + property allowlists) and agree on route naming (`RouteSettings(name: ...)`). *(Step 1, 2026-12-05 — see Section 2.5)*
- [ ] Update Privacy Policy and Play / App Store data disclosures.

### Phase 1: GCP & Ingest (`analytics-ingest`)
- [x] Enable BigQuery API, BigQuery Storage API & BigQuery Data Transfer API (BigQuery not set up yet — starts from zero); BigQuery budget alert; create `analytics_staging` dataset (`asia-south1`) now, `analytics` at prod cutover.
- [x] Create `app_events` (partitioned, clustered, `require_partition_filter`) and `feature_registry`.
- [x] Create `analytics-ingest` service account (dataset-scoped `bigquery.dataEditor`, no key file).
- [x] Implement `POST /ingest/events`: app-key check, Supabase JWT verification, validation, allowlist stripping, clock-skew clamp, `received_at`, Storage Write API default stream with a reused writer.
- [ ] Deploy to Cloud Run (internal + LB ingress, min-instances ≥ 1), add Kong `/ingest/*` route + rate limits.
- [ ] Confirm Private Google Access on the egress subnet (no NAT usage for BigQuery).
- [ ] Alerts: 5xx rate, latency, rejected-event ratio, BigQuery budget.

### Phase 2: Flutter (`AppLogger`)
- [x] Implement `AppLogger` with a Hive-backed queue, 20-event / 30s / on-pause flush, backoff, 5,000-event cap.
- [x] Implement the 30-minute inactivity session rule with persisted `session_id` / `last_activity_at`.
- [x] Add `AnalyticsNavigatorObserver` to `navigatorObservers` in `lib/main.dart`; name instrumented routes.
- [ ] Generate Dart feature constants from `feature_registry.json`; instrument key features.
- [x] Attach Supabase JWT on flush; handle 401 → refresh → anonymous fallback.
- [x] Verify `env: "staging"` events end-to-end in `analytics_staging`, including a Razorpay / Digio round-trip staying in **one** session. *(Razorpay ✅ 6a, 2026-12-05; Digio code in 6f, round-trip checked in the final device pass)*
- [ ] Incremental `print()` cleanup per instrumented module (not a release blocker).

### Phase 3: Rollups, API & Dashboard
- [ ] Create rollup tables and Scheduled Queries (every 3 hours, dedupe on `event_id`, IST days, 3-day rebuild window).
- [ ] Create `admin-api` read-only service account; add `/admin/analytics/*` endpoints with `maximumBytesBilled`.
- [x] Build Engagement Overview, Heatmap, Feature Leaderboard, Unused Features, and User Activity Explorer (with access audit log) in Next.js `/admin`. *(Step 9, 2026-12-08, on `/admin/analytics`)*
- [ ] Wire the account-deletion purge job into the existing account-deletion flow. *(Step 10 part 1: code written 2026-12-08; staging setup pending)*
- [ ] After 2–4 weeks of real traffic, revisit the Section 5.5 cost estimate and rollup frequency.
