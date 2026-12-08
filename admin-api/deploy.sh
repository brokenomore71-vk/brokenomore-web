#!/usr/bin/env bash
# ==============================================================================
# admin-api on Cloud Run (run in Cloud Shell), one step at a time:
#   bash admin-api/deploy.sh preflight   # read-only checks
#   bash admin-api/deploy.sh secret      # store the Supabase service-role key in Secret Manager
#   bash admin-api/deploy.sh check       # run every analytics query as YOU (checks the SQL + data)
#   bash admin-api/deploy.sh deploy      # build from source + deploy to Cloud Run
#   bash admin-api/deploy.sh test        # health + auth + CORS checks on the live URL
#   bash admin-api/deploy.sh ci-setup    # once: service account + roles for the push-to-main trigger
#
# After ci-setup + the Console trigger (admin-api-main → admin-api/cloudbuild.yaml), every push to
# `main` that changes admin-api/** redeploys automatically; `deploy` stays for settings changes.
#
# Runs as the admin-api-analytics service account, so BigQuery needs no key (the org policy
# blocks SA keys). Talks to the PROD Supabase project (the admin dashboard's users).
# See ANALYTICS_LOG_PIPELINE.md (Implementation Progress → Step 8) in the app repo.
# ==============================================================================
set -euo pipefail

PROJECT_ID="${PROJECT_ID:-brokenomore-504006}"
REGION="${REGION:-asia-south1}"
SERVICE="${SERVICE:-admin-api}"
RUNTIME_SA="admin-api-analytics@${PROJECT_ID}.iam.gserviceaccount.com"
DEPLOY_SA_NAME="admin-api-deployer"
DEPLOY_SA="${DEPLOY_SA_NAME}@${PROJECT_ID}.iam.gserviceaccount.com"
SECRET="admin-api-supabase-service-role-key"
SUPABASE_URL="${SUPABASE_URL:-https://qvsfpqivhwdmrxzvkaso.supabase.co}"
ALLOWED_ORIGINS="${ALLOWED_ORIGINS:-https://brokenomore.in,https://www.brokenomore.in}"

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
G="--project=${PROJECT_ID}"

step_preflight() {
  echo "== Account / project";          gcloud config get-value account; echo "${PROJECT_ID} → ${SERVICE} (${REGION})"
  echo "== Runtime service account";     gcloud iam service-accounts describe "${RUNTIME_SA}" ${G} --format='value(email)'
  echo "== Project roles of the SA (expect roles/bigquery.jobUser)"
  gcloud projects get-iam-policy "${PROJECT_ID}" --flatten='bindings[].members' \
    --filter="bindings.members:serviceAccount:${RUNTIME_SA}" --format='value(bindings.role)'
  for ds in analytics_staging analytics; do
    echo "== Dataset ${ds} access for the SA (expect READER = Data Viewer)"
    bq --project_id="${PROJECT_ID}" show --format=prettyjson "${PROJECT_ID}:${ds}" 2>/dev/null \
      | grep -B2 -A2 "admin-api-analytics@" || echo "   (no access or dataset missing; analytics needs it only after Step 11)"
  done
  echo "== Secret";                       gcloud secrets describe "${SECRET}" ${G} --format='value(name)' 2>/dev/null || echo "   (missing — run: bash admin-api/deploy.sh secret)"
  echo "== Existing service";             gcloud run services describe "${SERVICE}" --region="${REGION}" ${G} --format='value(status.url)' 2>/dev/null || echo "   (not deployed yet)"
}

step_secret() {
  gcloud services enable secretmanager.googleapis.com ${G}
  echo "Paste the PROD Supabase service_role key (Supabase → Project Settings → API), then Enter."
  echo "(Nothing is shown while you type/paste.)"
  local key; read -rs key; echo
  [[ -n "${key}" ]] || { echo "Empty key, nothing saved." >&2; exit 1; }
  if gcloud secrets describe "${SECRET}" ${G} >/dev/null 2>&1; then
    printf '%s' "${key}" | gcloud secrets versions add "${SECRET}" ${G} --data-file=-
  else
    printf '%s' "${key}" | gcloud secrets create "${SECRET}" ${G} --replication-policy=automatic --data-file=-
  fi
  unset key
  gcloud secrets add-iam-policy-binding "${SECRET}" ${G} \
    --member="serviceAccount:${RUNTIME_SA}" --role=roles/secretmanager.secretAccessor --condition=None >/dev/null
  echo "Saved; ${RUNTIME_SA} can read it."
}

step_check() {
  cd "${DIR}"
  npm ci --omit=dev --no-audit --no-fund >/dev/null
  GCP_PROJECT_ID="${PROJECT_ID}" node scripts/check-analytics.js "${2:-staging}" "${3:-30}" \
    || echo "!! If this is a credentials error, run: gcloud auth application-default login   (then retry)"
}

step_deploy() {
  gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
    secretmanager.googleapis.com bigquery.googleapis.com ${G}

  # Admin-only traffic: public URL (the browser calls it; every /admin route checks the Supabase
  # admin token), scale to zero, max 2 instances as a cost cap.
  gcloud run deploy "${SERVICE}" ${G} --quiet \
    --source="${DIR}" \
    --region="${REGION}" \
    --service-account="${RUNTIME_SA}" \
    --allow-unauthenticated --ingress=all \
    --min-instances=0 --max-instances=2 \
    --concurrency=40 --cpu=1 --memory=512Mi --timeout=60 \
    --set-secrets="SUPABASE_SERVICE_ROLE_KEY=${SECRET}:latest" \
    --set-env-vars="^@^GCP_PROJECT_ID=${PROJECT_ID}@SUPABASE_URL=${SUPABASE_URL}@ALLOWED_ORIGINS=${ALLOWED_ORIGINS}@BIGQUERY_LOCATION=${REGION}"

  echo
  echo "Deployed. URL (put it in Vercel as NEXT_PUBLIC_ADMIN_API_URL):"
  gcloud run services describe "${SERVICE}" --region="${REGION}" ${G} --format='value(status.url)'
}

step_test() {
  local url; url="$(gcloud run services describe "${SERVICE}" --region="${REGION}" ${G} --format='value(status.url)')"
  local origin="${ALLOWED_ORIGINS%%,*}"
  echo "== GET /health (expect {\"ok\":true})";              curl -sS "${url}/health"; echo
  echo "== /admin/me without a token (expect 401)";          curl -sS -o /dev/null -w '  HTTP %{http_code}\n' "${url}/admin/me"
  echo "== /admin/analytics/overview without a token (expect 401)"
  curl -sS -o /dev/null -w '  HTTP %{http_code}\n' "${url}/admin/analytics/overview?env=staging"
  echo "== CORS from ${origin} (expect access-control-allow-origin: ${origin})"
  curl -sS -o /dev/null -D - -X OPTIONS "${url}/admin/me" -H "Origin: ${origin}" \
    -H 'Access-Control-Request-Method: GET' | grep -i '^access-control-allow-origin' || echo "  (missing!)"
  echo "== CORS from an unknown site (expect no allow-origin line)"
  curl -sS -o /dev/null -D - -X OPTIONS "${url}/admin/me" -H 'Origin: https://evil.example' \
    -H 'Access-Control-Request-Method: GET' | grep -i '^access-control-allow-origin' || echo "  (none — good)"
}

# Service account the Cloud Build trigger runs as. Only what a build+deploy needs:
# push images, update Cloud Run, write build logs, and "act as" the runtime SA (on that SA only).
step_ci_setup() {
  gcloud services enable cloudbuild.googleapis.com artifactregistry.googleapis.com run.googleapis.com ${G}
  gcloud iam service-accounts describe "${DEPLOY_SA}" ${G} >/dev/null 2>&1     || gcloud iam service-accounts create "${DEPLOY_SA_NAME}" ${G} --display-name="admin-api Cloud Build deployer"
  for role in roles/run.developer roles/artifactregistry.writer roles/logging.logWriter; do
    gcloud projects add-iam-policy-binding "${PROJECT_ID}" --member="serviceAccount:${DEPLOY_SA}"       --role="${role}" --condition=None >/dev/null
    echo "  granted ${role}"
  done
  gcloud iam service-accounts add-iam-policy-binding "${RUNTIME_SA}" ${G}     --member="serviceAccount:${DEPLOY_SA}" --role=roles/iam.serviceAccountUser --condition=None >/dev/null
  echo "  granted roles/iam.serviceAccountUser on ${RUNTIME_SA}"
  echo
  echo "Done. Now create the trigger in the Console (ANALYTICS_LOG_PIPELINE.md, Step 8 → auto-deploy),"
  echo "with service account: ${DEPLOY_SA}"
}

case "${1:-}" in
  preflight) step_preflight ;;
  secret)    step_secret ;;
  check)     step_check "$@" ;;
  deploy)    step_deploy ;;
  test)      step_test ;;
  ci-setup)  step_ci_setup ;;
  *) echo "Usage: bash admin-api/deploy.sh {preflight|secret|check [env days]|deploy|test|ci-setup}" >&2; exit 1 ;;
esac
