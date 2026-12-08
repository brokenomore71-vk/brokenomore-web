# admin-api

Backend for the hidden admin dashboard at `brokenomore.in/admin`. Runs on **Google Cloud Run** (service `admin-api`,
`asia-south1`; moved from Render on 2026-12-08); the website stays on Vercel.

It holds the Supabase **service-role key**, which must never be in the website. The browser signs in with Supabase
(email + password, no sign-up). It then sends its access token here, and the API only answers if that user's
`app_metadata.role` is `admin`.

## Endpoints (all need `Authorization: Bearer <supabase access token>`)

| Method | Path | Returns |
|---|---|---|
| GET | `/health` | `{ ok: true }` (no auth; health check) |
| GET | `/admin/me` | the signed-in admin's id and email |
| GET | `/admin/overview` | `{ total, today, last7, last30 }` sign-up counts ("today" is IST) |
| GET | `/admin/users?page=1&limit=20&search=` | newest users first: `full_name`, `email`, `created_at` |
| GET | `/admin/analytics/overview` | DAU series, WAU / MAU, stickiness, session length |
| GET | `/admin/analytics/heatmap` | 7×24 IST grid of sessions and active users |
| GET | `/admin/analytics/features` | feature leaderboard + previous-period trend |
| GET | `/admin/analytics/features/unused?max_uses=0` | active features used at most `max_uses` times |
| GET | `/admin/analytics/users?limit=25` | most active signed-in users in the range + profiles (audited) |
| GET | `/admin/analytics/users/:userId` | one user's feature usage + profile (audited) |
| GET | `/admin/analytics/audit?limit=25&before=` | audit log, newest first, viewed users' names looked up at read time |

Analytics endpoints take `?days=` (1–90, default 30) and `?env=` (`prod` default, or `staging`). They read
BigQuery rollup tables only (refreshed every 3 h), with a 1 GB cap per query and 10 min caching (not for
`/users/:userId`). Without GCP credentials they answer `503`; the prod dataset answers `503` until it exists.
See `ANALYTICS_LOG_PIPELINE.md` (Steps 8–9) in the app repo.

**Audit log:** both `/admin/analytics/users` endpoints first write a row to the Supabase table
`public.admin_audit_log` (create it once with `sql/001_admin_audit_log.sql` in the SQL editor of the project in
`SUPABASE_URL`). If that write fails they answer `503` and return no data. The table is append-only and only
this service (service role) can read it.

## Environment

| Variable | Example |
|---|---|
| `SUPABASE_URL` | `https://qvsfpqivhwdmrxzvkaso.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Project Settings → API → `service_role` |
| `ALLOWED_ORIGINS` | `https://brokenomore.in,https://www.brokenomore.in` |
| `GCP_PROJECT_ID` | `brokenomore-504006` (BigQuery). On Cloud Run the service runs as `admin-api-analytics`, so no key is needed |
| `GCP_SA_KEY` | optional, local dev only: a JSON key (raw or base64). The org policy blocks keys, so normally unset |
| `PORT` | set by Cloud Run automatically |

The website needs `NEXT_PUBLIC_ADMIN_API_URL` (this service's Cloud Run URL) alongside its existing
`NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY`.

## Run locally

```bash
cd admin-api
npm install
cp .env.example .env   # then fill it in
npm run dev            # http://localhost:4000
```

## Deploy on Cloud Run (from Cloud Shell)

Upload the `admin-api` folder (without `node_modules` and **without `.env`**) to Cloud Shell, then:

```bash
bash admin-api/deploy.sh preflight   # SA, roles, dataset access, secret
bash admin-api/deploy.sh secret      # once: prod Supabase service-role key → Secret Manager
bash admin-api/deploy.sh check       # runs every analytics query as you (staging)
bash admin-api/deploy.sh deploy      # build + deploy; prints the URL
bash admin-api/deploy.sh test        # health, 401s, CORS
```

### Auto-deploy on push to `main`

Cloud Build trigger **`admin-api-main`** runs [`cloudbuild.yaml`](cloudbuild.yaml) on every push to `main` that
changes `admin-api/**` (website-only pushes don't trigger it). It builds this folder, pushes the image and
points the Cloud Run service at it, keeping all settings. It runs as `admin-api-deployer` (set up once with
`bash admin-api/deploy.sh ci-setup`). Use `deploy.sh deploy` only to change settings (env vars, scaling, secret).
See build history in Console → Cloud Build → History, and revisions in Cloud Run → `admin-api`.

## Making someone an admin

Admins are never created from the website. In Supabase, create the user (Authentication → Users → Add user,
with "Auto confirm"), then set its role with the service-role key:

```js
await supabase.auth.admin.updateUserById(userId, { app_metadata: { role: 'admin' } });
```

or in the SQL editor:

```sql
update auth.users
set raw_app_meta_data = raw_app_meta_data || '{"role":"admin"}'
where email = 'someone@brokenomore.in';
```
